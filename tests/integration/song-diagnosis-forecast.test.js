// diagnose-song's "The app gets" runs production's song-library service over
// the read-only library with its writes captured (scripts/lib/song-diagnosis.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryDB} from '../helpers/library-db.js';
import {createSongLibraryService,lyricLoader} from '../../api/song-library.js';
import {lyricRequestKey} from '../../api/utils/song-library/document.js';
import {harness,recording as spotify} from '../helpers/spotify-corroboration.js';
import {forecastServing,readLibraryState} from '../../scripts/lib/song-diagnosis.mjs';
import {rememberCorroborationPrimary} from '../../api/utils/spotify-corroboration-cache.js';

const recording={catalog_id:'123',artist:'Test artist',title:'Original song',duration:15};
const response={song:{id:'source-1',title:{original:'Original song'},artist:{original:'Test artist'},language:'zh',romanization_system:'pinyin'},
 lines:[{original:'一起唱',romanized:'yī qǐ chàng',timestamp:0}],metadata:{source:'test',selection_revision:'test'},quality:{synced:true,partial:false,instrumental:false}};
const later={...response,song:{...response.song,id:'source-2'},lines:[{original:'一起唱歌',romanized:'yī qǐ chàng gē',timestamp:0}]};
const failed={error:{code:'provider_timeout',status:504}};

async function library(t) {
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const rows=async()=>JSON.stringify((await store.db.query(`SELECT r.request_key,r.document_id,r.checked_at,(SELECT count(*) FROM lyric_documents) AS documents,
  (SELECT count(*) FROM lyric_lookups) AS lookups FROM lyric_requests r ORDER BY r.request_key`)).rows);
 const save=async({request=recording,value=response}={})=>{
  const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  await createSongLibraryService({store,selectionRevision:'test',loadLyrics:async()=>structuredClone(value),waitUntilFn:()=>{},logger:{error(){}}})
   ({method:'POST',lyricaUser:{id:'reader'},headers:{},body:{action:'lyrics',recording:request}},res);
  return res.body.document;
 };
 const forecast=async(stored,fresh,serviceOptions={},request=recording)=>{
  const before=await rows();
  const result=await forecastServing(request,{db:store.db,library:{read:true,document:stored?{id:stored.id}:null},fresh,selectionRevision:'test',serviceOptions});
  assert.equal(await rows(),before,'the forecast writes nothing');
  return result;
 };
 return {store,save,forecast};
}

test('an unread library is unknown, not "nothing stored"',async()=>{
 const result=await forecastServing(recording,{db:null,library:{read:false,reason:'--no-cache'},fresh:{response}});
 assert.equal(result.serves,'unknown');assert.match(result.reason,/--no-cache/);
});

test('nothing stored: production saves the fresh acquisition, and the database is untouched',async t=>{
 const {forecast}=await library(t);
 const result=await forecast(null,{response});
 assert.equal(result.serves,'fresh');assert.ok(result.simulatedWrites.includes('save document'));
 assert.equal((await forecast(null,failed)).serves,'error');
});

test('a valid young document is served without a lookup',async t=>{
 const {save,forecast}=await library(t);const stored=await save();
 assert.deepEqual(await forecast(stored,{response:later}).then(r=>[r.serves,r.documentID]),['stored',stored.id]);
});

test('the library row describes a stored Apple document as production would serve it',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await createSongLibraryService({store,loadLyrics:async()=>structuredClone(response),waitUntilFn:()=>{},logger:{error(){}}})
  ({method:'POST',lyricaUser:{id:'reader'},headers:{},body:{action:'lyrics',recording}},res);
 const row=(await readLibraryState(recording,{db,stored:[]})).document;
 assert.deepEqual([row.id,row.appRefuses,row.fresh,row.rows,row.songID],[res.body.document.id,undefined,true,1,"source-1"]);
});

test('the library row shows the lifetime its freshness uses, judged against the playback duration',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 // Rows end at 25 s. Against the provider's 40 s the sheet is complete (24 h);
 // against the 200 s recording it may be an excerpt, so the library keeps it 5 min.
 const long={...recording,duration:200};
 const sheet=structuredClone(response);sheet.song.duration=40;
 sheet.lines=['春风吹过我的窗前带来远方的消息','夜里的风吹散了你留下的名字','我们一起唱这首歌直到天亮','明天还会再见面在老地方等你','山上的花开了又谢一年又一年','回到最初的地方找回那时的我们'].map((original,i)=>({original,romanized:original,timestamp:i*5}));
 const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await createSongLibraryService({store,loadLyrics:async()=>structuredClone(sheet),waitUntilFn:()=>{},logger:{error(){}}})
  ({method:'POST',lyricaUser:{id:'reader'},headers:{},body:{action:'lyrics',recording:long}},res);
 assert.equal(res.code,200,JSON.stringify(res.body));
 await db.query(`UPDATE lyric_requests SET checked_at=now()-interval '10 minutes'`);
 const row=(await readLibraryState(long,{db,stored:[]})).document;
 assert.deepEqual([row.id,row.lifetimeHours,row.fresh],[res.body.document.id,0.1,false]);
});

test('a rejected stored sheet whose lookup fails is an error, as production answers 504',async t=>{
 const {save,forecast}=await library(t);const stored=await save();
 const rejected={lyricSourceNeedsRefreshFn:value=>value.song.id==='source-1'};
 const outage=await forecast(stored,failed,rejected);
 assert.deepEqual([outage.serves,outage.status],['error',504]);
 const replaced=await forecast(stored,{response:later},rejected);
 assert.equal(replaced.serves,'fresh');assert.notEqual(replaced.documentID,stored.id);
});

test('an expired valid document survives a failed lookup',async t=>{
 const {store,save,forecast}=await library(t);const stored=await save();
 await store.db.query(`UPDATE lyric_requests SET checked_at=now()-interval '400 days'`);
 const result=await forecast(stored,failed);
 assert.deepEqual([result.serves,result.documentID],['stored',stored.id]);assert.match(result.reason,/provider_timeout/);
});

test('a refused response falls back to its corroboration primary, as production\'s candidate does',async t=>{
 const {store,save,forecast}=await library(t);const stored=await save();
 await store.db.query(`UPDATE lyric_requests SET checked_at=now()-interval '400 days'`);
 // The response itself is refused (partial); production builds the candidate
 // from its primary, an untimed sheet, and keeps the timed stored document.
 const partial=structuredClone(response);partial.quality.partial=true;
 const primary=structuredClone(later);primary.quality.synced=false;primary.lines=primary.lines.map(line=>({...line,timestamp:null}));
 rememberCorroborationPrimary(partial,primary);
 const result=await forecast(stored,{response:partial});
 assert.deepEqual([result.serves,result.documentID],['stored',stored.id],result.reason);
 assert.match(result.reason,/retention rule/);
});

test('another storefront\'s verified recording head is bound, as production binds it, without writing the binding',async t=>{
 const {save,forecast}=await library(t);
 const us={...recording,storefront:'us'},ca={...recording,storefront:'ca'};
 const english=structuredClone(response);english.song.language='en';english.lines=[{original:'We sing together.',romanized:'We sing together.',timestamp:0}];
 english.metadata.catalog_resolution={version:'catalog-recording-1',method:'same_catalog_id',requested:{catalog_id:'123',storefront:'us'},
  canonical_recording_id:'apple:123',canonical_context:{title:recording.title,artist:recording.artist},
  accepted_request:{catalog_id:'123',artist:recording.artist,title:recording.title,album:null,duration:recording.duration},
  catalog_items:['us','ca'].map(storefront=>({catalog_id:'123',storefront,provenance:'apple_music'}))};
 const head=await save({request:us,value:english});
 const result=await forecast(null,failed,{},ca);
 assert.deepEqual([result.serves,result.documentID],['stored',head.id]);assert.match(result.reason,/recording head/);
 assert.ok(result.simulatedWrites.some(write=>/^INSERT INTO lyric_requests/i.test(write)));
});

test('an expired timed recording head is kept over an untimed fallback, and the forecast says so',async t=>{
 const {store,save,forecast}=await library(t);
 const us={...recording,storefront:'us'},ca={...recording,storefront:'ca'};
 const english=structuredClone(response);english.song.language='en';english.lines=[{original:'We sing together.',romanized:'We sing together.',timestamp:0}];
 english.metadata.catalog_resolution={version:'catalog-recording-1',method:'same_catalog_id',requested:{catalog_id:'123',storefront:'us'},
  canonical_recording_id:'apple:123',canonical_context:{title:recording.title,artist:recording.artist},
  accepted_request:{catalog_id:'123',artist:recording.artist,title:recording.title,album:null,duration:recording.duration},
  catalog_items:['us','ca'].map(storefront=>({catalog_id:'123',storefront,provenance:'apple_music'}))};
 const head=await save({request:us,value:english});
 await store.db.query(`UPDATE recording_lyric_heads SET checked_at=now()-interval '400 days'`);
 const untimed=structuredClone(english);untimed.song.id='source-3';untimed.quality.synced=false;
 untimed.lines=[{original:'We sing together, now.',romanized:'We sing together, now.',timestamp:null}];
 const result=await forecast(null,{response:untimed},{},ca);
 assert.deepEqual([result.serves,result.status,result.documentID],['stored',200,head.id],result.reason);
 assert.match(result.reason,/recording head/);assert.match(result.reason,/retention/);
 // Production's own service answers the same.
 assert.equal((await save({request:ca,value:untimed})).id,head.id);
});

// Spotify corroborated timing (tests/integration/spotify-corroborated-library.test.js):
// a supplement document over the plain one, verified by its durable binding.
test('a corroborated Spotify document is summarized as the app verifies it, and its outage fallback is named',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const control={unavailable:false};
 const loadLyrics=lyricLoader(async(req,res)=>{
  if(control.unavailable)return res.status(503).json({code:'provider_unavailable'});
  const raw=harness();raw.state.mode='supplement';const result=await raw.call(req.body.options.lyric_sources_version,req.body.options.refresh??false);
  return res.status(result.statusCode).json(result.body);
 });
 const call=async(version,options={})=>{
  const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  await createSongLibraryService({store,loadLyrics,waitUntilFn:()=>{},logger:{error(){}}})({method:'POST',lyricaUser:{id:'reader'},headers:{},
   body:{action:'lyrics',recording:spotify,lyric_sources_version:version,...options}},res);
  return res.body.document;
 };
 const plain=await call(2),supplement=await call(3,{refresh:true});
 assert.notEqual(plain.id,supplement.id);
 const failed={error:{code:'provider_unavailable',status:503}};
 const served=await forecastServing(spotify,{db:store.db,library:{read:true,document:{id:supplement.id}},fresh:failed,sourceVersion:3});
 assert.deepEqual([served.serves,served.documentID],['stored',supplement.id],served.reason);
 assert.equal(served.served.recordingVerified,true);
 assert.ok(served.served.measuredWords.complete&&served.served.measuredWords.covered>0,JSON.stringify(served.served.measuredWords));
 // The library row describes the stored document the same way.
 const row=(await readLibraryState(spotify,{db:store.db,stored:[],sourceVersion:3})).document;
 assert.deepEqual([row.id,row.recordingVerified,row.appRefuses,row.measuredWords.complete],[supplement.id,true,undefined,true]);
 // Expired corroboration during an outage: production serves the plain document.
 await db.query("UPDATE lyric_requests SET request_evidence=jsonb_set(request_evidence,'{corroborationVerifiedAtMS}',to_jsonb($2::bigint)) WHERE request_key=$1",
  [lyricRequestKey(spotify,3),Date.now()-86_401_000]);
 const fallback=await forecastServing(spotify,{db:store.db,library:{read:true,document:{id:supplement.id}},fresh:failed,sourceVersion:3});
 assert.deepEqual([fallback.serves,fallback.documentID],['stored',plain.id],fallback.reason);
 assert.match(fallback.reason,/plain \(uncorroborated\) document/);
 // The library row now names a document production would not serve.
 const refused=(await readLibraryState(spotify,{db:store.db,stored:[],sourceVersion:3})).document;
 // Production's invalid() makes it stale at any age, so every open runs a lookup.
 assert.deepEqual([refused.id,refused.recordingVerified,refused.appRefuses,refused.fresh],[supplement.id,false,true,false]);
});
