import test from 'node:test';
import assert from 'node:assert/strict';
import {LibraryError} from '../../api/utils/song-library/store.js';
import {digest} from '../../api/utils/song-library/store.js';
import {libraryDB} from '../helpers/library-db.js';
import {createSongLibraryService as createSongLibraryHandler} from '../../api/song-library.js';
import {lyricsFingerprint} from '../../api/utils/rejected-lyrics.js';
import {lyricSourceNeedsRefresh} from '../../api/utils/timing-corrections.js';
import {lyricRequestKey,makeDocument,requestKey} from '../../api/utils/song-library/document.js';
import {sourceCapsule,spotifyBinding} from '../../api/utils/song-library/spotify-recording.js';
import {completenessTarget,completenessCandidate,fullerCandidate} from '../helpers/lyric-completeness-fixture.js';
const recording={catalog_id:'123',artist:'Test artist',title:'Original song',duration:15};
const response={song:{id:'source-1',title:{original:'Original song'},artist:{original:'Test artist'},language:'zh',romanization_system:'pinyin'},
  lines:[{original:'一起唱',romanized:'yī qǐ chàng',timestamp:0}],metadata:{source:'test',selection_revision:'test'},quality:{synced:true,partial:false,instrumental:false}};
const fakeGeneration=async()=>({content:{lines:[{sourceID:'L0001',lyricText:'Sing together.',text:'Sing together.',speakerID:null,startsTurn:false}],sourceNotes:[],rejectedNotes:[]},actualMicros:1000,response:{id:'test-response'}});
test('durable verified recording head binds another storefront and rejects unvalidated metadata',async t=>{
 let calls=0;
 const {call}=await setup(t,{loadLyrics:async request=>{
  calls++;if(request.artist!==recording.artist)throw new LibraryError('recording_mismatch');
  const value=structuredClone(response);
  value.song.language='en';
  value.lines=[{original:'We sing together.',romanized:'We sing together.',timestamp:0}];
  value.metadata.catalog_resolution={version:'catalog-recording-1',method:'same_catalog_id',requested:{catalog_id:'123',storefront:request.storefront},
   canonical_recording_id:'apple:123',canonical_context:{title:recording.title,artist:recording.artist},
   accepted_request:{catalog_id:'123',artist:request.artist,title:request.title,album:request.album??null,duration:request.duration},
   catalog_items:['us','ca'].map(storefront=>({catalog_id:'123',storefront,provenance:'apple_music'}))};
  return value;
 }});
 const first=await call({action:'lyrics',recording:{...recording,storefront:'us'}});
 const canadian=await call({action:'lyrics',recording:{...recording,storefront:'ca'}});
 assert.equal(first.code,200);assert.equal(canadian.code,200);assert.equal(calls,1);
 assert.equal(canadian.body.document.id,first.body.document.id);
 assert.equal(canadian.body.document.recordingKey,digest({catalogID:'123',storefront:'ca'}));
 assert.equal(canadian.body.document.response.metadata.catalog_resolution.requested.storefront,'ca');
 assert.equal((await call({action:'lyrics',recording:{...recording,artist:'Cover Artist',storefront:'ca'}})).code,409);
 assert.equal(calls,2);
});
test('v1 storefront aliases coalesce generation and status returns the requested document metadata',async t=>{
 let release;const barrier=new Promise(resolve=>release=resolve);let calls=0;
 const {call,pending,store}=await setup(t,{generateFn:async()=>{calls++;await barrier;return fakeGeneration();}});
 const a=(await call({action:'lyrics',recording})).body.document;
 const b=(await call({action:'lyrics',recording:{...recording,storefront:'ca'}})).body.document;
 assert.notEqual(a.id,b.id);
 const first=await call({action:'translate',documentID:a.id,sourceHash:a.sourceHash});
 const joined=await call({action:'translate',documentID:b.id,sourceHash:b.sourceHash},'token-b');
 assert.equal(first.code,202);assert.equal(joined.code,202);assert.equal(joined.body.job.documentID,b.id);
 release();await Promise.all(pending);
 const status=await call({action:'status',jobID:joined.body.job.id},'token-b');
 assert.equal(status.body.version,1);assert.equal(status.body.state,'ready');assert.equal(status.body.job.id,joined.body.job.id);
 assert.equal(status.body.translation.documentID,b.id);assert.equal(status.body.translation.sourceHash,b.sourceHash);
 assert.equal((await call({action:'translate',documentID:b.id,sourceHash:b.sourceHash})).body.translation.id,status.body.translation.id);
 assert.equal(calls,1);assert.equal(Number((await store.usage()).jobs),1);
});
async function setup(t,overrides={}) {
  const {db,store}=await libraryDB();t.after(()=>db.close());const pending=[];
  const options={store,selectionRevision:'test',loadLyrics:async()=>response,generateFn:fakeGeneration,
    apiKey:'test',waitUntilFn:task=>pending.push(task),logger:{error(){}},...overrides};
  const handler=createSongLibraryHandler(options);
  const caller=target=>async(body,token='token-a')=> {
    const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await target({method:'POST',lyricaUser:await store.authenticate(token),headers:{authorization:`Bearer ${token}`},body},res);return res;
  };
  return {db,store,handler,call:caller(handler),pending,instance:changes=>caller(createSongLibraryHandler({...options,...changes}))};
}
test('lost translation admission can be discovered and resumed without a second reservation',async t=>{
 let release;const barrier=new Promise(resolve=>release=resolve);let generations=0;
 const {call,pending,store}=await setup(t,{generateFn:async()=>{generations++;await barrier;return fakeGeneration();}});
 const doc=(await call({action:'lyrics',recording})).body.document;
 const request={action:'translate',documentID:doc.id,sourceHash:doc.sourceHash};
 assert.equal((await call({...request,resumeOnly:true})).body.state,'missing');
 assert.equal(Number((await store.usage()).jobs),0);
 const started=await call({...request,allowGeneration:true});
 const found=await call({...request,action:'current'});
 assert.equal(found.body.job.id,started.body.job.id);assert.ok(['queued','running'].includes(found.body.state));
 const resumed=await call({...request,resumeOnly:true});assert.equal(resumed.body.job.id,started.body.job.id);
 assert.equal(Number((await store.usage()).jobs),1);
 release();await Promise.all(pending);
 assert.equal((await call({...request,resumeOnly:true})).body.state,'ready');assert.equal(generations,1);
});
test('resume-only rejects generation permission and malformed flags before provider work',async t=>{
 const {call,store}=await setup(t);
 const doc=(await call({action:'lyrics',recording})).body.document;
 for(const patch of [{resumeOnly:false},{resumeOnly:'false'},{resumeOnly:true,allowGeneration:true}]) {
  assert.equal((await call({action:'translate',documentID:doc.id,sourceHash:doc.sourceHash,...patch})).code,400);
 }
 assert.equal(Number((await store.usage()).jobs),0);
});
test('fetch, translate, poll and reuse across users calls each provider only once',async t=> {
  let lyrics=0,generations=0;
  const {call,pending,store}=await setup(t,{loadLyrics:async()=>{lyrics++;return response;},generateFn:async()=>{generations++;return fakeGeneration();}});
  const first=await call({action:'lyrics',recording});assert.equal(first.code,200);
  const doc=first.body.document;
  const started=await call({action:'translate',documentID:doc.id,sourceHash:doc.sourceHash});assert.equal(started.code,202);
  await Promise.all(pending);
  const completed=await call({action:'status',jobID:started.body.job.id});assert.equal(completed.body.state,'ready');
  const reused=await call({action:'lyrics',recording},'token-b');assert.equal(reused.body.document.id,doc.id);
  const translation=await call({action:'translate',documentID:doc.id,sourceHash:doc.sourceHash},'token-b');
  assert.equal(translation.code,200);assert.equal(translation.body.translation.lines[0].text,'Sing together.');
  assert.equal(lyrics,1);assert.equal(generations,1);assert.equal(Number((await store.usage()).accounted_micros),1000);
});
test('invalid credentials cannot fetch lyrics, reserve money or call OpenAI',async t=> {
  let calls=0;const {call,store}=await setup(t,{loadLyrics:async()=>{calls++;return response;}});
  const result=await call({action:'lyrics',recording},'invented-token');assert.equal(result.code,401);
  assert.equal(calls,0);assert.equal(Number((await store.usage()).accounted_micros),0);
});
test('client cannot choose user, source contents, model or target language',async t=> {
  const {call}=await setup(t);
  for(const extra of [{userID:'reader-b'},{lyrics:'untrusted'},{model:'gpt-6-astra'},{target:'fr'}]) {
    assert.equal((await call({action:'lyrics',recording,...extra})).code,400);
  }
});
test('budget refusal performs no provider work and keeps stored lyrics readable',async t=> {
  let calls=0;const {call,store}=await setup(t,{generateFn:async()=>{calls++;return fakeGeneration();}});
  const {body:{document:doc}}=await call({action:'lyrics',recording});
  await store.configure({enabled:true,dailyMicros:1,monthlyMicros:1});
  const result=await call({action:'translate',documentID:doc.id,sourceHash:doc.sourceHash});
  assert.equal(result.code,429);assert.equal(result.body.code,'budget_exhausted');assert.equal(calls,0);
  assert.equal((await call({action:'lyrics',recording})).code,200);
});
test('source hash mismatch is rejected before generation',async t=> {
  let calls=0;const {call}=await setup(t,{generateFn:async()=>{calls++;return fakeGeneration();}});
  const {body:{document:doc}}=await call({action:'lyrics',recording});
  assert.equal((await call({action:'translate',documentID:doc.id,sourceHash:'wrong'})).code,409);assert.equal(calls,0);
});
test('concurrent cold lyric requests coalesce across handler instances',async t=> {
  let release,started;const barrier=new Promise(r=>release=r),entered=new Promise(r=>started=r);let calls=0;
  const {call,instance}=await setup(t,{loadLyrics:async()=>{calls++;started();await barrier;return response;}});
  const first=call({action:'lyrics',recording});await entered;
  const second=await instance({})({action:'lyrics',recording},'token-b');assert.equal(second.code,202);assert.equal(second.body.state,'loading_lyrics');
  release();assert.equal((await first).code,200);assert.equal(calls,1);
});
test('unchanged source can be translated after validation under new selection rules',async t=> {
  const {call,instance,pending}=await setup(t);
  const {body:{document:old}}=await call({action:'lyrics',recording});
  const updated=instance({selectionRevision:'new-policy'});
  assert.equal((await updated({action:'translate',documentID:old.id,sourceHash:old.sourceHash})).body.code,'source_revision_superseded');
  const {body:{document:current}}=await updated({action:'lyrics',recording});
  assert.equal(current.id,old.id);
  assert.equal((await updated({action:'translate',documentID:current.id,sourceHash:current.sourceHash})).code,202);
  await Promise.all(pending);
});
test('malformed job and report identifiers are client errors',async t=> {
  const {call}=await setup(t);
  assert.equal((await call({action:'status',jobID:'a'.repeat(36)})).code,400);
  assert.equal((await call({action:'report',documentID:{},sourceID:'L0001',category:'lyrics',detail:'Check.'})).code,400);
});
test('database failure fails closed without leaking details or starting paid work',async t=> {
  let calls=0;const {call}=await setup(t,{store:{authenticate:async()=>{throw new Error('postgres://secret');}},generateFn:async()=>{calls++;}});
  const result=await call({action:'lyrics',recording});assert.equal(result.code,503);assert.equal(result.body.code,'store_unavailable');
  assert.ok(!JSON.stringify(result.body).includes('secret'));assert.equal(calls,0);
});
test('report submission is linked to exact source and never invokes generation',async t=> {
  let calls=0;const {call}=await setup(t,{generateFn:async()=>{calls++;return fakeGeneration();}});
  const {body:{document:doc}}=await call({action:'lyrics',recording});
  const result=await call({action:'report',documentID:doc.id,sourceID:'L0001',category:'lyrics',detail:'Please check the words.'});
  assert.equal(result.code,200);assert.equal(result.body.report.status,'pending');assert.equal(calls,0);
});

test('current revision check is free on misses, unchanged content, updates, and disabled generation',async t=> {
  let calls=0;
  const {call,store,pending,instance}=await setup(t,{generateFn:async()=>{calls++;return fakeGeneration();}});
  const {body:{document:doc}}=await call({action:'lyrics',recording});
  const check={action:'current',documentID:doc.id,sourceHash:doc.sourceHash};
  assert.equal((await call(check)).body.state,'missing');assert.equal(calls,0);
  await call({action:'translate',documentID:doc.id,sourceHash:doc.sourceHash});await Promise.all(pending);
  const saved=await store.translation(doc.id,'en');
  assert.equal((await call({...check,revisionID:saved.id})).body.state,'unchanged');
  const updated=await store.publishRevision({expectedRevisionID:saved.id,sourceHash:doc.sourceHash,publicationKey:'handler-fixture',
    actor:'test',reason:'Check refresh.',candidate:{translations:{L0001:'Let us sing together.'},sourceNotes:[]}});
  await store.configure({enabled:false,dailyMicros:0,monthlyMicros:0});
  const changed=await instance({apiKey:undefined})({...check,revisionID:saved.id});
  assert.equal(changed.body.state,'ready');assert.equal(changed.body.translation.id,updated.id);
  assert.equal(changed.body.translation.rejectedNotes,undefined);
  assert.equal((await call({...check,sourceHash:'changed'})).body.code,'source_changed');
  assert.equal((await call({...check,revisionID:'invalid'})).code,400);
  assert.equal(calls,1);
});

test('v1 duplicate report receipt stays compatible without resetting its assessment',async t=> {
  const {call,db}=await setup(t);
  const {body:{document:doc}}=await call({action:'lyrics',recording});
  const input={action:'report',documentID:doc.id,sourceID:'L0001',category:'lyrics',detail:'Same report.'};
  const original=await call(input);
  await db.query("UPDATE correction_reports SET status='accepted' WHERE id=$1",[original.body.report.id]);
  assert.deepEqual((await call(input)).body,original.body);
  assert.equal((await db.query('SELECT status FROM correction_reports')).rows[0].status,'accepted');
  for(const action of ['publish','rollback','reserveReview','configureReviews']) assert.equal((await call({action})).code,400);
});

test('pronunciation annotations persist independently, reject stale sources and never reserve translation spend',async t=>{
  const {annotationFor}=await import('../../api/utils/pronunciation-aids.js');
  let generated=0;
  const japanese=structuredClone(response);japanese.song.language='ja';japanese.lines=[{original:'君が好き',romanized:'old placeholder',timestamp:0}];
  const {call,db,instance}=await setup(t,{loadLyrics:async()=>japanese,pronunciationFn:async(...args)=>{generated++;return annotationFor(...args);}});
  const {body:{document:doc}}=await call({action:'lyrics',recording});
  const query={action:'pronunciation',documentID:doc.id,sourceHash:doc.sourceHash,profileID:'ja-hepburn'};
  assert.equal((await call({...query,sourceHash:'wrong'})).body.code,'source_changed');
  assert.equal((await call({...query,profileID:'ko-revised'})).body.code,'unsupported_pronunciation_direction');
  assert.equal((await call({...query,profileID:'ja-mandarin-hints'})).code,422);
  assert.equal(generated,0);
  const first=await call(query);assert.equal(first.code,200);assert.equal(first.body.pronunciation.lines[0].text,'kimi ga suki');
  assert.deepEqual((await call(query,'token-b')).body,first.body);assert.equal(generated,1);
  const kana=await call({...query,profileID:'ja-kana'});assert.equal(kana.body.pronunciation.lines[0].text,'きみがすき');
  assert.notEqual(kana.body.pronunciation.id,first.body.pronunciation.id);
  assert.deepEqual((await call({action:'lyrics',recording})).body.document,doc);
  assert.equal(Number((await db.query('SELECT count(*) AS n FROM translation_jobs')).rows[0].n),0);
  assert.equal((await instance({pronunciationProfiles:()=>[]})(query)).code,422);
});

test('stale plain documents upgrade with an immutable revision and fence old generation',async t=>{
  let calls=0;
  const plain={...response,lines:response.lines.map(l=>({...l,timestamp:null})),quality:{...response.quality,synced:false}};
  const {call,db,store}=await setup(t,{loadLyrics:async(_,options)=>{assert.equal(options.refresh,calls>0);return ++calls===1?plain:response;}});
  const old=(await call({action:'lyrics',recording})).body.document;
  await db.query("UPDATE lyric_requests SET checked_at=now()-interval '6 minutes'");
  const current=(await call({action:'lyrics',recording})).body.document;
  assert.notEqual(current.id,old.id);assert.equal(current.response.quality.synced,true);
  assert.equal((await store.document(old.id)).response.quality.synced,false);
  assert.equal((await call({action:'translate',documentID:old.id,sourceHash:old.sourceHash})).body.code,'source_revision_superseded');
  assert.equal(calls,2);
});
for(const platform of ['apple','spotify'])for(const measured of [false,true])test(`${platform}: corroborated fuller library text replaces a ${measured?'word':'line'}-timed excerpt without rewriting its source`,async t=>{
 const request=platform==='apple'?{catalog_id:'123',...completenessTarget,account_storefront:'hk'}:{version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',
  metadata:{origin:'spotify',observation:'web_api',artists_complete:true,title:completenessTarget.title,artists:[completenessTarget.artist],album:completenessTarget.album,duration_ms:240000}};
 const edition=(candidate,words=false)=>{
  const value={song:{...candidate.song,title:{original:candidate.song.title},artist:{original:candidate.song.artist},language:'en',romanization_system:'identity'},
   lines:candidate.lyrics.lines.map(line=>({original:line.text,romanized:line.text,timestamp:line.timestamp,...(words?{vocalTiming:{end:line.timestamp+1,
    segments:[{utf16Start:0,utf16Length:line.text.length,text:line.text,start:line.timestamp,end:line.timestamp+1}]}}:{})})),
   quality:{synced:candidate.lyrics.lines.some(line=>line.timestamp!==null),partial:false,instrumental:false},metadata:{source:'QQMusicAPI',selection_revision:'test',
    ...(words?{lyric_timing:{version:1,provider:platform==='apple'?'appleMusic':'spotify',recordingID:request.catalog_id??request.item_id,
     source:`qq:${candidate.song.id}:qrc`,revision:'a'.repeat(64)}}:{})}};
  if(platform==='spotify')value.recordingBinding=spotifyBinding(request,sourceCapsule(value),'test',value);
  return value;
 };
 const excerpt=edition(completenessCandidate({id:'42'}),measured),full=edition({...fullerCandidate(),song:{...fullerCandidate().song,id:'43'}});
 let fresh=excerpt;const refreshes=[];
 const {call,db,store}=await setup(t,{loadLyrics:async(_,options)=>{refreshes.push(options.refresh);return fresh;}});
 const first=await call({action:'lyrics',recording:request});assert.equal(first.code,200,JSON.stringify(first.body));const old=first.body.document;
 assert.equal((await store.documentForRequest(lyricRequestKey(request),'test')).id,old.id);
 const job=await store.reserve({userID:'reader-a',documentID:old.id,target:'en',recipe:'test',reservedMicros:1000});
 fresh=full;
 const refreshed=await call({action:'lyrics',recording:request,refresh:true});assert.equal(refreshed.code,200,JSON.stringify(refreshed.body));
 const current=refreshed.body.document;
 assert.deepEqual(current.response.lines.map(line=>line.original),full.lines.map(line=>line.original));
 assert.equal(current.response.quality.synced,false);assert.notEqual(current.id,old.id);assert.notEqual(current.sourceHash,old.sourceHash);
 const preserved=await store.document(old.id);assert.equal(preserved.sourceHash,old.sourceHash);assert.deepEqual(preserved.response.lines,old.response.lines);
 assert.equal((await store.existingTranslationJob(preserved,'en')).id,job.job.id);
 fresh=excerpt;await db.query("UPDATE lyric_requests SET checked_at=now()-interval '6 minutes'");
 assert.equal((await call({action:'lyrics',recording:request})).body.document.id,current.id);
 assert.deepEqual(refreshes,[false,true,true]);
});
for(const platform of ['apple','spotify'])for(const omitDuration of [false,true])test(`${platform}: early-cutoff library positives ${omitDuration?'without source duration ':''}recheck in five minutes and remain readable during outages`,async t=>{
 const request=platform==='apple'?{catalog_id:'123',...completenessTarget}:{version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',
  metadata:{origin:'spotify',observation:'web_api',artists_complete:true,title:completenessTarget.title,artists:[completenessTarget.artist],duration_ms:240000}};
 const candidate=completenessCandidate(),value={song:{...candidate.song,title:{original:candidate.song.title},artist:{original:candidate.song.artist},language:'en',romanization_system:'identity'},
  lines:candidate.lyrics.lines.map(line=>({original:line.text,romanized:line.text,timestamp:line.timestamp})),quality:{synced:true,partial:false,instrumental:false},metadata:{source:'LRCAPI',selection_revision:'test'}};
 if(omitDuration)delete value.song.duration;
 if(platform==='spotify')value.recordingBinding=spotifyBinding(request,sourceCapsule(value),'test',value);
 const refreshes=[];
 const {call,db}=await setup(t,{loadLyrics:async(_,options)=>{refreshes.push(options.refresh);if(refreshes.length===3)throw new LibraryError('provider_timeout',504);return value;}});
 const old=(await call({action:'lyrics',recording:request})).body.document;
 assert.equal((await call({action:'lyrics',recording:request})).body.document.id,old.id);assert.deepEqual(refreshes,[false]);
 await db.query("UPDATE lyric_requests SET checked_at=now()-interval '6 minutes'");
 assert.equal((await call({action:'lyrics',recording:request})).body.document.id,old.id);assert.deepEqual(refreshes,[false,true]);
 await db.query("UPDATE lyric_requests SET checked_at=now()-interval '6 minutes'");
 const fallback=await call({action:'lyrics',recording:request});assert.equal(fallback.code,200);assert.equal(fallback.body.document.id,old.id);
 assert.equal(fallback.body.refreshError,'provider_timeout');assert.deepEqual(refreshes,[false,true,true]);
});
test('first library acquisition reuses verified provider caches; stale and explicit loads refresh',async t=>{
  const refreshes=[];
  const {call,db}=await setup(t,{loadLyrics:async(_,options)=>{refreshes.push(options.refresh);return response;}});
  const first=await call({action:'lyrics',recording});
  assert.equal(first.code,200);
  assert.match(first.headers['Server-Timing'],/lyrics_lookup;dur=/);
  assert.equal((await call({action:'lyrics',recording})).headers['X-Lyrics-Cache'],'LIBRARY');
  await call({action:'lyrics',recording,refresh:true});
  await db.query("UPDATE lyric_requests SET checked_at=now()-interval '25 hours'");
  await call({action:'lyrics',recording});
  assert.deepEqual(refreshes,[false,true,true]);
});
test('explicit reload bypasses fresh head and failed refresh preserves the stored source',async t=>{
  let calls=0;
  const {call,instance,store}=await setup(t,{loadLyrics:async()=>{calls++;return response;}});
  const first=(await call({action:'lyrics',recording})).body.document;
  const reload=await call({action:'lyrics',recording,refresh:'true'});
  assert.equal(reload.body.document.id,first.id);assert.equal(calls,2);
  const failed=await instance({loadLyrics:async()=>{throw new LibraryError('provider_timeout',504);}})({action:'lyrics',recording,refresh:true});
  assert.equal(failed.body.code,'provider_timeout');
  assert.equal((await store.documentForRequest(first.requestKey??lyricRequestKey(recording),'test')).id,first.id);
});

test('credits and provider translation persist outside lyric document source arrays',async t=>{
  const {cleanLyrics}=await import('../../api/utils/lyric-quality.js');
  const normalized=cleanLyrics({source:'fixture',lines:[{text:'键盘：Test musician',timestamp:0},
    {text:'春天来了^Spring arrives',timestamp:2},{text:'一起唱歌^Sing together',timestamp:3},
    {text:'等待明天^Await tomorrow',timestamp:4},{text:'天空很蓝^The sky is blue',timestamp:5}]});
  const fresh={...response,lines:normalized.lines.map(l=>({original:l.text,romanized:'reading',timestamp:l.timestamp})),
    metadata:{...response.metadata,lyric_structure:normalized.lyricStructure},
    song_details:{catalog_id:'123',source_id:'source-1',source:'fixture',credits:normalized.credits},provider_translation:normalized.providerTranslation};
  const {call,db}=await setup(t,{loadLyrics:async()=>fresh});
  const doc=(await call({action:'lyrics',recording})).body.document;
  assert.equal(doc.response.song_details.credits[0].role,'键盘');assert.equal(doc.response.provider_translation.lines.length,4);
  const stored=(await db.query('SELECT response,structure FROM lyric_documents')).rows[0];
  assert.ok(!JSON.stringify(stored).includes('Test musician'));assert.ok(!JSON.stringify(stored).includes('Spring arrives'));
  assert.equal((await db.query('SELECT song_details FROM lyric_document_extras')).rows[0].song_details.credits.length,1);
});

test('fresh cached note placeholders refresh without an explicit reload',async t=>{
 let calls=0;
 const old={...response,lines:[{original:'♪',romanized:'♪',timestamp:0},...response.lines.map(l=>({...l,timestamp:4}))]};
 const {call,store}=await setup(t,{loadLyrics:async()=>++calls===1?old:response});
 const first=(await call({action:'lyrics',recording})).body.document;
 const second=(await call({action:'lyrics',recording})).body.document;
 assert.notEqual(second.id,first.id);assert.equal(calls,2);
 assert.deepEqual(second.response.lines,response.lines);
 assert.equal((await store.document(first.id)).response.lines[0].original,'♪');
});
for(const [creditFamily,creditRows] of [
 ['provider-notice',['银河计划X星斗推','【未经著作权人许可不得翻唱 翻录 或使用】',
   '【本作品声明，著作权权利保留。未经著作权人书面许可，不得以任何方式（包括翻唱、翻录等）使用。本作品禁止生成式人工智能训练使用。】']],
 ['performer',['男声：单色凌','戏腔：单色凌','和声：曾婕']],
 ['design-engineering',['和声：冯旖旎','混音/母带处理：潘君明','封面设计：米一嗷','联合出品：Practice company']],
 ['ownership',['词版权管理方：Practice publisher','曲版权管理方：Practice publisher',
   '录音作品及MV版权：Practice company','联合出品：Practice company']],
 ['vocal-production',['制作助理：Practice assistant','和声编谱：Practice arranger',
   '友情大合唱：张三/李四/Tiger']],
 ['recording-code',['TWB819754502']]
]) {
test(`fresh saved ${creditFamily} credits acquire a clean immutable document without mutating the old source`,async t=>{
 let calls=0;
 const old={...response,lines:creditRows.map((original,i)=>({original,romanized:'credit',timestamp:i+1})).concat(
   response.lines.map(l=>({...l,timestamp:12})))};
 const fresh={...response,lines:old.lines.slice(creditRows.length)};
 const {call,store}=await setup(t,{loadLyrics:async()=>++calls===1?old:fresh});
 const first=(await call({action:'lyrics',recording})).body.document;
 const second=(await call({action:'lyrics',recording})).body.document;
 assert.notEqual(second.id,first.id);assert.notEqual(second.sourceHash,first.sourceHash);assert.equal(calls,2);
 assert.deepEqual(second.response.lines,fresh.lines);assert.equal(second.structure.occurrences[0].sourceID,'L0001');
 assert.deepEqual((await store.document(first.id)).response.lines,old.lines);
 assert.equal((await call({action:'lyrics',recording})).body.document.id,second.id);assert.equal(calls,2);
});
test(`legacy embedded ${creditFamily} credits require source refresh before new translation or original Study spend`,async t=>{
 const old={...response,lines:creditRows.map((original,i)=>({original,romanized:'credit',timestamp:i+1})).concat(response.lines)};
 const {call,store,pending}=await setup(t,{loadLyrics:async()=>old,
   generateFn:()=>assert.fail('credit-contaminated source must not start translation'),
   explainFn:()=>assert.fail('credit-contaminated source must not start Study')});
 const doc=(await call({action:'lyrics',recording})).body.document;
 const ref={documentID:doc.id,sourceHash:doc.sourceHash};
 assert.equal((await call({action:'current',...ref})).body.state,'missing');
 assert.equal((await call({action:'translate',...ref,resumeOnly:true})).body.state,'missing');
 const translated=await call({action:'translate',...ref,allowGeneration:true});
 assert.equal(translated.code,409);assert.equal(translated.body.code,'source_revision_superseded');
 const explained=await call({action:'explain',...ref,contractVersion:2,explanationLanguage:'en',allowGeneration:true,
   studyText:{layer:'original',revisionID:doc.id,occurrenceID:`L${String(creditRows.length+1).padStart(4,'0')}`},
   selection:{offsetUnit:'grapheme',ranges:[{lower:0,upper:3}],textHash:digest('一起唱')}});
 assert.equal(explained.code,409);assert.equal(explained.body.code,'source_revision_superseded');
 assert.equal(Number((await store.usage()).jobs),0);assert.equal(pending.length,0);
 assert.deepEqual((await store.document(doc.id)).response.lines,old.lines);
});
}
test('known bad cached timing yields to readable fallback and cannot masquerade as valid on an outage',async t=>{
 const plain={...response,lines:response.lines.map(l=>({...l,timestamp:null})),quality:{...response.quality,synced:false}};
 const {call,instance,store}=await setup(t);
 const first=(await call({action:'lyrics',recording})).body.document;
 const invalid=value=>value.quality.synced;
 const failed=await instance({lyricSourceNeedsRefreshFn:invalid,loadLyrics:async()=>{throw new LibraryError('provider_timeout',504);}})({action:'lyrics',recording});
 assert.equal(failed.code,504);assert.equal((await store.document(first.id)).response.quality.synced,true);
 const fallback=await instance({lyricSourceNeedsRefreshFn:invalid,loadLyrics:async()=>plain})({action:'lyrics',recording});
 assert.equal(fallback.code,200);assert.equal(fallback.body.document.response.quality.synced,false);
 assert.deepEqual(fallback.body.document.response.lines,plain.lines);
 assert.notEqual(fallback.body.document.id,first.id);
});
test('wrong-version cached words refresh immediately and never survive as an outage fallback',async t=>{
 const reviews=[{catalogIDs:[recording.catalog_id],lyricsSha256:lyricsFingerprint(response.lines.map(l=>({text:l.original})))}];
 const needsRefresh=(value,request)=>lyricSourceNeedsRefresh(value,request,{recordingRejections:reviews});
 const {call,instance,store}=await setup(t,{lyricSourceNeedsRefreshFn:()=>false});
 const old=(await call({action:'lyrics',recording})).body.document;
 const failed=await instance({lyricSourceNeedsRefreshFn:needsRefresh,loadLyrics:async()=>{throw new LibraryError('provider_timeout',504);}})({action:'lyrics',recording});
 assert.equal(failed.code,504);
 const corrected={...response,lines:[{original:'更正的测试文字',romanized:'corrected fixture',timestamp:null}],quality:{...response.quality,synced:false}};
 const current=await instance({lyricSourceNeedsRefreshFn:needsRefresh,loadLyrics:async()=>corrected})({action:'lyrics',recording});
 assert.equal(current.code,200);assert.notEqual(current.body.document.id,old.id);
 assert.deepEqual(current.body.document.response.lines,corrected.lines);
 assert.equal((await store.documentForRequest(lyricRequestKey(recording),'test')).id,current.body.document.id);
 // Immutable historical evidence survives; it is no longer the served head.
 assert.deepEqual((await store.document(old.id)).response.lines,response.lines);
});

test('Han lyric requests isolate account storefronts and retain a saved translation after a language flip',async t=>{
 const request={...recording,storefront:'us'};
 const a={...request,account_storefront:'hk'};
 const b={...request,account_storefront:'ca'};
 let updated=false,fetches=0;
 const {call,db,pending,store}=await setup(t,{loadLyrics:async r=>{
  fetches++;
  const result=structuredClone(response);
  if(updated&&r.account_storefront==='hk') {
   result.song.language='yue';
   result.song.romanization_system='jyutping';
   result.lines[0].romanized='jat1 hei2 coeng3';
  }
  return result;
 }});
 const initial=(await call({action:'lyrics',recording:a})).body.document;
 assert.equal((await call({action:'lyrics',recording:b})).body.document.id,initial.id);
 assert.equal((await call({action:'lyrics',recording:request})).body.document.id,initial.id);
 assert.equal(fetches,3);
 const old={action:'current',documentID:initial.id,sourceHash:initial.sourceHash};
 assert.equal((await call({...old,action:'translate',allowGeneration:true})).code,202);
 await Promise.all(pending);
 const previous=await call(old);
 assert.equal(previous.body.state,'ready');
 const jobs=Number((await store.usage()).jobs);
 updated=true;
 await db.query("UPDATE lyric_requests SET checked_at=now()-interval '25 hours' WHERE request_key=$1",[lyricRequestKey(a)]);
 const fresh=(await call({action:'lyrics',recording:a})).body.document;
 assert.notEqual(fresh.id,initial.id);
 assert.equal(fresh.response.song.language,'yue');
 assert.equal(fresh.response.lines[0].romanized,'jat1 hei2 coeng3');
 assert.equal((await call({action:'lyrics',recording:b})).body.document.id,initial.id);
 assert.equal((await call({action:'lyrics',recording:request})).body.document.id,initial.id);
 assert.equal((await call(old)).body.translation.id,previous.body.translation.id);
 assert.equal((await call({...old,documentID:fresh.id,sourceHash:fresh.sourceHash})).body.state,'missing');
 assert.equal(Number((await store.usage()).jobs),jobs);
});

test('concurrent Apple storefront refreshes only replace their leased lookup rows',async t=>{
 const a={...recording,storefront:'us',account_storefront:'us'},b={...a,account_storefront:'hk'};
 const english=text=>({...response,song:{...response.song,language:'en',romanization_system:'identity'},
  lines:[{...response.lines[0],original:text,romanized:text}]});
 let ready,release;
 const held=new Promise(resolve=>ready=resolve),gate=new Promise(resolve=>release=resolve);
 const {call,store}=await setup(t,{loadLyrics:async(request,{refresh})=>{
  if(!refresh)return english('Our first chorus.');
  if(request.account_storefront===a.account_storefront)return english('We sing a new chorus.');
  ready();await gate;return response;
 }});
 const read=recording=>call({action:'lyrics',recording});
 const refresh=recording=>call({action:'lyrics',recording,refresh:true});
 const original=(await read(a)).body.document;
 assert.equal((await read(b)).body.document.id,original.id);
 const fetchingHan=refresh(b);
 try {
  await held;
  const refreshed=await refresh(a);
  assert.equal(refreshed.code,200);
  assert.notEqual(refreshed.body.document.id,original.id);
  assert.equal((await store.documentForRequest(lyricRequestKey(b),'test')).id,original.id);
 } finally {release();await fetchingHan;}
 const han=await fetchingHan;
 assert.equal(han.code,200);
 assert.equal(han.body.document.response.song.language,'zh');
 assert.equal((await read(b)).body.document.id,han.body.document.id);
 assert.equal((await read(a)).body.document.response.song.language,'en');
});

test('a refreshed Apple request retires the replaced legacy pointer from paid admission',async t=>{
 const request={...recording,storefront:'us',account_storefront:'hk'};
 const legacy=makeDocument(request,response,'test');
 const {call,db,store,pending}=await setup(t,{languagePolicy:{translation:['*:en','*:fr'],explanation:['*:en']},loadLyrics:async()=>({
  ...response,song:{...response.song,language:'yue',romanization_system:'jyutping'},
  lines:[{...response.lines[0],romanized:'jat1 hei2 coeng3'}],
 })});
 await store.saveDocument(legacy);
 assert.equal((await call({action:'lyrics',recording:request})).body.document.id,legacy.id);
 const old={documentID:legacy.id,sourceHash:legacy.sourceHash};
 assert.equal((await call({action:'translate',...old,allowGeneration:true})).code,202);
 await Promise.all(pending);
 const saved=(await call({action:'current',...old})).body.translation;
 assert.ok(saved?.id);
 await db.query("UPDATE lyric_requests SET checked_at=now()-interval '25 hours' WHERE request_key=$1",[requestKey(request)]);
 const refreshed=await call({action:'lyrics',recording:request});
 assert.equal(refreshed.code,200);
 assert.notEqual(refreshed.body.document.id,legacy.id);
 assert.equal((await call({action:'current',...old})).body.translation.id,saved.id);
 const generation=await call({action:'translate',...old,target:'fr',allowGeneration:true});
 assert.equal(generation.code,409);
 assert.equal(generation.body.code,'source_revision_superseded');
 assert.equal(Number((await store.usage()).jobs),1);
});

test('legacy Han documents remain readable but do not bind a shared head for a missing exact request',async t=>{
 const request={...recording,storefront:'us',account_storefront:'hk'};
 const {call,db,store}=await setup(t,{loadLyrics:async()=>{
  fetches++;
  return {...response,song:{...response.song,language:'yue',romanization_system:'jyutping'},
   lines:[{...response.lines[0],romanized:'jat1 hei2 coeng3'}]};
 }});
 let fetches=0;
 const value=structuredClone(response);
 value.metadata.catalog_resolution={version:'catalog-recording-1',method:'same_catalog_id',requested:{catalog_id:'123',storefront:'us'},
  accepted_request:{...recording,album:null},canonical_recording_id:'apple:123',
  catalog_items:[{catalog_id:'123',storefront:'us',provenance:'apple_music'}]};
 const legacy=makeDocument(request,value,'test');
 await store.saveDocument(legacy);
 assert.equal((await call({action:'lyrics',recording:request})).body.document.id,legacy.id);
 assert.equal(fetches,0);
 await db.query('DELETE FROM lyric_requests WHERE request_key=$1',[requestKey(request)]);
 const fresh=await call({action:'lyrics',recording:request});
 assert.equal(fresh.code,200);
 assert.equal(fresh.body.document.response.song.language,'yue');
 assert.equal(fetches,1);
 assert.notEqual(fresh.body.document.id,legacy.id);
 assert.equal((await store.document(legacy.id)).sourceHash,legacy.sourceHash);
 assert.equal((await store.documentForRequest(lyricRequestKey(request),'test')).id,fresh.body.document.id);
});
