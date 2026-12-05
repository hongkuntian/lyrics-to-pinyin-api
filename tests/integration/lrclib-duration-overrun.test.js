import test from 'node:test';
import assert from 'node:assert/strict';
import {LRCAPI} from '../../api/music-apis/lrclib.js';
import {createMusicRomanizeService,SELECTION_REVISION} from '../../api/music-romanize.js';
import {createSongLibraryService,lyricLoader} from '../../api/song-library.js';
import {resolveCatalogAliases} from '../../api/utils/catalog-aliases.js';
import {lyricRequestKey,makeDocument} from '../../api/utils/song-library/document.js';
import {sourceCapsule,spotifyBinding,verifySpotifyBinding} from '../../api/utils/song-library/spotify-recording.js';
import {libraryDB} from '../helpers/library-db.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {frames,streamResponse} from '../helpers/stream-http.js';

const apple={catalog_id:'1723398483',storefront:'ca',artist:'Laskovy May',title:'Седая ночь',album:'Седая ночь - Single',duration:333.3};
const artist='Ласковый Май',album=apple.title;
const spotify={version:3,provider:'spotify',item_id:'5gYdQ3w6gpLGeHmvNsMH5A',
 metadata:{origin:'spotify',observation:'app_remote',artists_complete:false,title:apple.title,artists:[artist],album,duration_ms:333299}};
const texts=Array.from({length:30},(_,i)=>`Выдуманная строка номер ${i+1}`);
const goodTimes=texts.map((_,i)=>50+i*8.5);
const badTimes=[...goodTimes.slice(0,27),337.86,345.87,354.12];
const badID=11830647,goodID=2112702295;
const ok=data=>({ok:true,json:async()=>data});
const anchor={kind:'song',trackId:Number(apple.catalog_id),trackName:apple.title,artistName:apple.artist,
 collectionName:apple.album,trackTimeMillis:333300};
const catalog=async url=>ok({results:[new URL(url).searchParams.get('lang')==='zh_cn'?{...anchor,artistName:artist}:anchor]});
const responseBody=(request,options={})=>({...('item_id' in request?{recording:request}:request),options:{lyric_sources_version:2,...options}});
const call=async (service,body,session={})=>{
 const response=createMockRes();
 await service({...createMockReq({body}),...session},response);
 return response;
};

function fixture({times=badTimes,good=true,available=true,waitForGood=Promise.resolve(),cached=null,values=new Map()}={}) {
 const calls=[],pending=[];
 const lrc=new LRCAPI(),search=lrc.searchSong.bind(lrc),getRecording=lrc.getRecording.bind(lrc);
 const record={id:badID,trackName:apple.title,artistName:artist,albumName:album,duration:334,
  syncedLyrics:times.map((time,i)=>`[${Math.floor(time/60)}:${(time%60).toFixed(2).padStart(5,'0')}]${texts[i]}`).join('\n')};
 const fetchFn=async url=>{
  const {pathname,searchParams}=new URL(url);
  if(pathname.endsWith('/'+badID)){calls.push('hint');return ok(record);}
  const matches=available&&searchParams.get('artist_name')===artist;
  if(pathname.endsWith('/search'))return ok(matches?[record]:[]);
  return matches?ok(record):{ok:false,status:404};
 };
 lrc.searchSong=(name,title,context)=>search(name,title,{...context,fetchFn});
 lrc.getRecording=(id,context)=>getRecording(id,{...context,fetchFn});
 const netease={name:'NeteaseAPI',supportsVocalTiming:true,async searchSong(name){
  if(!good||name!==artist)return null;
  return {id:goodID,artist,title:apple.title,album,duration:333.299,source:'netease'};
 },async getLyrics(){
  await waitForGood;
  return {source:'netease',songId:goodID,lines:texts.map((text,i)=>({text,timestamp:goodTimes[i]}))};
 }};
 const service=createMusicRomanizeService({redis:{},getCachedFn:async(_,key)=>values.get(key)??(!key.startsWith('lyrics:verified-context:')?cached:null),
  setCachedFn:async(_,key,value)=>values.set(key,structuredClone(value)),waitUntilFn:promise=>pending.push(promise),
  getAvailableAPIsFn:()=>[lrc,netease],speculativeDiscovery:false,hedgeDelayMs:5,wordTimingGraceMs:1000,
  resolveCatalogAliasesFn:(target,context)=>resolveCatalogAliases(target,{...context,appleCatalog:null,fetchFn:catalog}),
  lookupReviewedRecordingFn:async()=>null,lookupListeningReviewedRecordingFn:async()=>null,lookupOfficialTranscriptionFn:async()=>null,
  logger:{info(){},error(){}}});
 return {service,lyrics:lrc.lyricsFromRecord(record),calls,values,flush:()=>Promise.all(pending)};
}

// Recreate the previous implementation's response under the same cache key,
// with its real binding and provider evidence. Only the public times that
// cleaning removed and their canonical raw counterparts are different.
async function staleSource(request){
 const {service}=fixture({times:goodTimes,good:false});
 const result=await call(service,responseBody(request));
 assert.equal(result.statusCode,200,JSON.stringify(result.body?.code));
 assert.equal(String(result.body.song.id),String(badID));
 const response=result.body;
 response.metadata.lyric_structure=fixture().lyrics.lyricStructure;
 response.metadata.timing_quality={usable:true,coverage:.9,alignment:'provider'};
 response.lines.slice(27).forEach(line=>{line.timestamp=null;});
 if(request===spotify)response.recordingBinding=spotifyBinding(spotify,sourceCapsule(response),SELECTION_REVISION,response);
 return response;
}

for(const [platform,request] of [['Apple',apple],['Spotify',spotify]]){
 test(`${platform}: a first-arriving LRCLIB error stays readable while admitted NetEase timing wins`,async()=>{
  const gate=Promise.withResolvers();
  const {service}=fixture({waitForGood:gate.promise});
  const response=streamResponse(),write=response.write.bind(response);
  response.write=chunk=>{
   const frame=JSON.parse(chunk);
   if(frame.event==='readable'&&String(frame.response.song.id)===String(badID))gate.resolve();
   return write(chunk);
  };
  await service(createMockReq({body:responseBody(request,{delivery:'progressive-v1'})}),response);
  const events=frames(response),first=events[0],final=events.at(-1);
  assert.equal(first.event,'readable');
  assert.equal(String(first.response.song.id),String(badID));
  assert.deepEqual(first.response.lines.map(line=>line.original),texts);
  assert.ok(events.filter(frame=>String(frame.response?.song.id)===String(badID))
   .every(frame=>frame.response.lines.every(line=>line.timestamp===null&&!line.vocalTiming)));
  assert.equal(first.response.metadata.timing_correction.reason,'source_duration_overrun');
  assert.equal(final.event,'complete');
  assert.equal(String(final.response.song.id),String(goodID));
  assert.deepEqual(final.response.lines.map(line=>line.timestamp),goodTimes);
  if(request===spotify){
   assert.equal(final.response.recordingBinding.synchronizationEligible,true);
   verifySpotifyBinding(final.response.recordingBinding,spotify,sourceCapsule(final.response),SELECTION_REVISION,final.response);
  }else assert.equal(final.response.metadata.recording_match.method,'catalog_alias');
 });

 test(`${platform}: a still-fresh cached short recording with overruns is rechecked`,async()=>{
  const response=await staleSource(request);
  const cached=request===spotify?{response,candidate:{id:String(badID),artist,title:apple.title,album,duration:334}}:response;
  const {service}=fixture({cached});
  const result=await call(service,responseBody(request));
  assert.equal(result.statusCode,200);
  assert.equal(String(result.body.song.id),String(goodID));
 });
}

test('Spotify: a freshly revalidated LRCLIB hint with overruns cannot stop timed recovery',async()=>{
 const seed=fixture({times:goodTimes,good:false});
 const valid=await call(seed.service,responseBody(spotify));
 assert.equal(valid.body.recordingBinding.synchronizationEligible,true);
 await seed.flush();
 for(const key of seed.values.keys())if(!key.startsWith('lyrics:verified-context:'))seed.values.delete(key);
 const next=fixture({values:seed.values});
 const result=await call(next.service,responseBody(spotify));
 assert.ok(next.calls.includes('hint'));
 assert.equal(result.statusCode,200);
 assert.equal(String(result.body.song.id),String(goodID));
 assert.equal(result.body.recordingBinding.synchronizationEligible,true);
});

async function save(store,document,options={}){
 const lookupOwner=await store.claimLookup(document.requestKey,SELECTION_REVISION);
 try{return await store.saveDocument(document,{lookupOwner,...options});}
 finally{await store.releaseLookup(document.requestKey,SELECTION_REVISION,lookupOwner);}
}

async function bind(store,key){
 const lookupOwner=await store.claimLookup(key,SELECTION_REVISION);
 try{return await store.bindRecordingHead(apple,key,SELECTION_REVISION,lookupOwner);}
 finally{await store.releaseLookup(key,SELECTION_REVISION,lookupOwner);}
}

test('Apple: an untimed fallback advances the rejected canonical head and can be rebound',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const old=makeDocument(apple,await staleSource(apple),SELECTION_REVISION);
 const otherHead=await save(store,old),original=await store.document(old.id);
 assert.equal(otherHead.canonicalRecordingID,'apple:'+apple.catalog_id);
 const backend=fixture({good:false}),service=createSongLibraryService({store,loadLyrics:lyricLoader(backend.service)});
 const session={lyricaUser:await store.authenticate('token-a')};
 const result=await call(service,{action:'lyrics',recording:apple},session);
 assert.equal(result.statusCode,200,JSON.stringify(result.body?.code));
 const current=result.body.document;
 assert.equal(current.response.quality.synced,false);
 assert.notEqual(current.id,old.id);
 assert.deepEqual((await store.document(old.id)).response,original.response);
 const rebound=await bind(store,'second-reader');
 assert.equal(rebound.id,current.id);
});

test('Apple: a stale repair cannot move a canonical head installed by a different lookup',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const old=makeDocument(apple,await staleSource(apple),SELECTION_REVISION);
 await save(store,old);
 const repair=fixture({good:false}),goodBackend=fixture();
 const healthy=makeDocument(apple,(await call(goodBackend.service,responseBody(apple))).body,SELECTION_REVISION);
 const service=createSongLibraryService({store,loadLyrics:async(...args)=>{
  // The handler has already read the old request. Another request's write
  // reaches the canonical head before this lookup publishes its fallback.
  await save(store,{...healthy,requestKey:'concurrent-healthy-reader'});
  return lyricLoader(repair.service)(...args);
 }});
 const result=await call(service,{action:'lyrics',recording:apple},{lyricaUser:await store.authenticate('token-a')});
 assert.equal(result.statusCode,200);
 assert.equal(result.body.document.response.quality.synced,false);
 const rebound=await bind(store,'later-reader');
 assert.equal(rebound.id,healthy.id);
});

test('Spotify: the stale durable head never emits its old playable cues and reopens synced',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const old=makeDocument(spotify,await staleSource(spotify),SELECTION_REVISION);
 await save(store,old);
 const session={lyricaUser:await store.authenticate('token-a')};
 const backend=fixture(),service=createSongLibraryService({store,loadLyrics:lyricLoader(backend.service)});
 const response=streamResponse();
 await service({...createMockReq({body:{action:'lyrics',recording:spotify,delivery:'progressive-v1'}}),...session},response);
 const events=frames(response);
 assert.ok(events.length>=2);
 assert.ok(events.filter(frame=>String(frame.response?.song.id)===String(badID))
  .every(frame=>frame.response.lines.every(line=>line.timestamp===null&&!line.vocalTiming)));
 assert.ok(!events.some(frame=>frame.event==='readable'&&frame.cache==='LIBRARY'));
 const {document}=events.at(-1);
 assert.equal(document.recordingBinding.synchronizationEligible,true);
 assert.equal(String(document.response.song.id),String(goodID));
 const reopened=await call(service,{action:'lyrics',recording:spotify},session);
 assert.equal(reopened.body.document.id,document.id);
 assert.equal((await store.documentForRequest(lyricRequestKey(spotify),SELECTION_REVISION)).id,document.id);
 assert.ok(await store.document(old.id));
});

test('a total provider outage withholds a rejected automatic document',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const old=makeDocument(apple,await staleSource(apple),SELECTION_REVISION);
 await save(store,old);
 const backend=fixture({good:false,available:false}),service=createSongLibraryService({store,loadLyrics:lyricLoader(backend.service)});
 const response=streamResponse();
 await service({...createMockReq({body:{action:'lyrics',recording:apple,delivery:'progressive-v1'}}),
  lyricaUser:await store.authenticate('token-a')},response);
 assert.notEqual(response.statusCode,200);
 assert.deepEqual(frames(response),[]);
 assert.ok(await store.document(old.id));
});

test('Apple: a concurrent ordinary request cannot bind a stale head during a leased refresh',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const old=makeDocument(apple,await staleSource(apple),SELECTION_REVISION);
 await save(store,{...old,requestKey:'canonical-seed'});
 const session={lyricaUser:await store.authenticate('token-a')};
 const entered=Promise.withResolvers(),resume=Promise.withResolvers();
 const backend=fixture(),load=lyricLoader(backend.service);
 const service=createSongLibraryService({store,loadLyrics:async(...args)=>{
  entered.resolve();
  await resume.promise;
  return load(...args);
 }});
 const response=streamResponse();
 const work=service({...createMockReq({body:{action:'lyrics',recording:apple,refresh:true,delivery:'progressive-v1'}}),...session},response);
 let ordinary,bound;
 try {
  await Promise.race([entered.promise,work]);
  ordinary=await call(service,{action:'lyrics',recording:apple},session);
  bound=await store.documentForRequest(lyricRequestKey(apple),SELECTION_REVISION);
 } finally {
  resume.resolve();
  await work;
 }
 assert.equal(ordinary.statusCode,202);
 assert.equal(bound?.id,undefined);
 const complete=frames(response).at(-1);
 assert.equal(complete.event,'complete');
 assert.equal(String(complete.document.response.song.id),String(goodID));
 assert.equal(complete.document.response.quality.synced,true);
});
