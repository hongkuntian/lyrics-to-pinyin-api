// diagnose-song forecasts what the app gets next with production's own
// song-library service: a first lookup is answered by an acquisition that does
// not refresh (so the response cache applies as in production), and saves run
// production's store code in a scratch database seeded from the library
// (scripts/lib/song-diagnosis.mjs forecastServing, cachedAnswer).
import test from 'node:test';
import assert from 'node:assert/strict';
import {installProviderHooks} from '../../scripts/lib/provider-hooks.mjs';
// Before any api/ module loads: provider requests go through the run's traffic.
installProviderHooks();
const songs=await import('../../scripts/lib/reported-songs.mjs');
// Backend modules read MusicKit credentials when they load; set the replay stand-in first.
songs.ensureAppleCatalogForReplay();
const traffic=await import('../../scripts/lib/provider-traffic.mjs');
traffic.routeProviderTraffic({offline:true});
const {acquire,readOnlyCache,cachedAnswer,forecastServing,SELECTION_REVISION}=await import('../../scripts/lib/song-diagnosis.mjs');
const {trackContentDigests}=await import('../../scripts/lib/content-digests.mjs');
const {RESPONSE_VERSION}=await import('../../api/music-romanize.js');
const {createSongLibraryService}=await import('../../api/song-library.js');
const {libraryDB}=await import('../helpers/library-db.js');

const refused=traffic.refusedTraffic;
const cacheOf=(key,value)=>readOnlyCache(async name=>name===key?structuredClone(value):null);
const quiet={error(){},warn(){},info(){}};
const count=async(db,table)=>Number((await db.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);

// First in this file: provider modules keep in-process caches, so the replay
// runs before any other lookup. Production's store binds an Apple document's
// word-timing proof to its request when it reads the saved row back; a forecast
// that does not read it back refuses the save that production serves.
test('an Apple word-timed save is forecast as production serves it (愛如潮水)',async t=>{
 const row=(await songs.loadCorpus()).cases.find(c=>c.caseID==='apple-893291710-ca');
 const cassette=await songs.readCassette(row.cassette);
 trackContentDigests(cassette.contentDigests??null);t.after(()=>trackContentDigests(null));
 const recording=songs.recordingOf(row.request),player=new traffic.CassettePlayer(cassette,{latency:'instant'});
 const fresh=await acquire(recording,{traffic:player,refresh:true});
 assert.deepEqual(player.misses,[]);
 assert.equal(fresh.response?.metadata?.lyric_timing?.source,'netease:28819834:yrc',JSON.stringify(fresh.error));
 assert.ok(fresh.response.lines.some(line=>line.vocalTiming));
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const forecast=await forecastServing(recording,{db:store.db,library:{read:true,document:null},fresh});
 assert.deepEqual([forecast.serves,forecast.status],['fresh',200],forecast.reason);
 assert.equal(await count(store.db,'lyric_documents'),0,'the forecast writes nothing');
 // Production's service over a real library serves the same document.
 const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await createSongLibraryService({store,selectionRevision:SELECTION_REVISION,waitUntilFn:()=>{},logger:quiet,loadLyrics:async()=>fresh.response})(
  {method:'POST',lyricaUser:{id:'test'},headers:{},body:{action:'lyrics',recording}},res);
 assert.deepEqual([res.code,res.body.document?.id],[200,forecast.documentID]);
 // Once stale, a lookup that finds the same document again re-saves it: the
 // scratch save starts from copies of the stored rows.
 await store.db.query("UPDATE lyric_requests SET checked_at=now()-interval '400 days'");
 const again=await forecastServing(recording,{db:store.db,library:{read:true,document:{id:forecast.documentID}},fresh});
 assert.deepEqual([again.serves,again.status,again.documentID],['stored',200,forecast.documentID],again.reason);
 assert.match(again.reason,/returns the stored document again/);
 assert.equal(Number((await store.db.query("SELECT count(*) AS n FROM lyric_requests WHERE checked_at>now()-interval '1 day'")).rows[0].n),0,'the library keeps its rows');
});

test('only a cached response production accepts is the first lookup\'s answer',async()=>{
 const recording={catalog_id:'123',storefront:'us',artist:'Test artist',title:'Original song',album:'Album',duration:15};
 const cached=(metadata={})=>({song:{id:'source-1',title:{original:'Original song'},artist:{original:'Test artist'},language:'zh',duration:15},
  lines:[{original:'一起唱',romanized:'yī qǐ chàng',timestamp:0}],quality:{synced:true,partial:false,instrumental:false},
  metadata:{source:'lrclib',version:RESPONSE_VERSION,selection_revision:SELECTION_REVISION,timestamp:new Date().toISOString(),...metadata}});
 const {trace}=await acquire(recording,{traffic:refused,redis:readOnlyCache(async()=>null),refresh:false});
 assert.ok(trace.responseKey);
 const reused=async value=>(await cachedAnswer(recording,{redis:cacheOf(trace.responseKey,value),cached:value})).reused;
 assert.equal(await reused(cached()),true);
 assert.equal(await reused(cached({version:'0.0.0'})),false,'another response version');
 assert.equal(await reused(cached({timestamp:new Date(Date.now()-3*86400000).toISOString()})),false,'no lifetime left');
 assert.equal(await reused(cached({timing_correction:{status:'untimed_fallback'}})),false,'an untimed fallback');
});

// A bilingual Spotify response is saved only with the match evidence its
// service attached to that response object (api/utils/song-library/document.js).
// The case mirrors tests/integration/spotify-bilingual-source.test.js.
const {NeteaseAPI}=await import('../../api/music-apis/netease.js');
const {spotifyMatchEvidence}=await import('../../api/utils/song-library/spotify-recording.js');
const fused='Nicholas Teo張棟樑',native='张栋梁',title='当你孤单你会想起谁',providerAlbum='From Now On 新歌+精选',duration=255440,sourceID=191660,artistID=6480;
const spotify={version:3,provider:'spotify',item_id:'558dTfMGywYbzFX0zVU4aC',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
 title,album:'From Now On 新歌＋精选',duration_ms:duration,artists:[fused],artist_ids:['2met7Idcy1Ze7hnoUtpPmX']}};
const yrc=Array.from({length:41},(_,i)=>{const start=12000+i*5000;
 return `[${start},1500]`+Array.from({length:9},(_,j)=>`(${start+j*100},100,0)${String.fromCodePoint(0x4e00+(i+j)%100)}`).join('');}).join('\n');
function providers(answers) {
 const primary={id:sourceID,name:title,duration,artists:[{id:artistID,name:native}],album:{id:17001,name:providerAlbum}};
 const data={'/search':{code:200,result:{songs:[primary]}},'/song/detail':{code:200,songs:[{id:sourceID,name:title,dt:duration,ar:primary.artists,al:primary.album,alia:[]}]},
  '/artist/detail':{code:200,data:{artist:{id:artistID,name:native,alias:['Nicholas Teo'],transNames:[]}}},'/lyric/new':{code:200,yrc:{lyric:yrc}}};
 const fetchFn=async address=>{if(!answers)throw new Error('provider request refused');return {ok:true,status:200,json:async()=>structuredClone(data[new URL(address).pathname])};};
 const api=new NeteaseAPI();
 for(const method of ['searchSong','getRecording','getLyrics']){const original=api[method].bind(api);api[method]=(...args)=>{const i=args.length-1;args[i]={...args[i],fetchFn};return original(...args);};}
 return {getAvailableAPIsFn:()=>[api],hedgeDelayMs:1,resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
  detectLanguageFn:async()=>'zh',getDefaultRomanizationSystemFn:()=>'none'};
}

test('a first lookup is forecast with the acquisition production runs for it, fresh or from the cache',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const forecast=options=>forecastServing(spotify,{db:store.db,library:{read:true,document:null},...options});
 const fresh=await acquire(spotify,{traffic:refused,refresh:true,serviceOptions:providers(true)});
 assert.equal(String(fresh.response?.song?.id),String(sourceID),JSON.stringify(fresh.error));
 assert.match(fresh.response.metadata.bilingual_artist_binding,/^[a-f0-9]{64}$/);
 const failed={error:{code:'provider_timeout',status:504}};
 // Nothing is stored, so the library's lookup does not refresh: the ordinary
 // acquisition answers it, not this diagnosis's refresh.
 const first=await forecast({fresh:failed,ordinary:()=>acquire(spotify,{traffic:refused,refresh:false,serviceOptions:providers(true)})});
 assert.deepEqual([first.serves,first.status],['fresh',200],first.reason);
 // The report names what the app receives (source, timing, rows), not its text,
 // even though this diagnosis's own refresh failed.
 assert.deepEqual([first.served?.songID,first.served?.wordCues>0],[String(sourceID),true]);
 const {renderDiagnosis}=await import('../../scripts/lib/diagnosis-render.mjs');
 const text=renderDiagnosis({recording:spotify,identity:{},backend:{},mode:'live',cache:{library:{read:true,document:null},responseCache:{read:false}},serving:first,
  acquisition:{providerCalls:[],candidates:[],rejections:[],failures:[],selections:[],traffic:[],elapsedMS:0,error:failed.error}});
 assert.match(text,new RegExp(`The app gets\\n {2}FRESH [^\\n]*\\n {4}\\S+ ${sourceID} `));
 assert.ok(!fresh.response.lines.some(line=>text.includes(line.original)),'no lyric row in the report');
 // Production's Redis entry keeps the candidate beside the response, and the
 // ordinary acquisition answers from it with the evidence the save needs.
 const entry={response:structuredClone(fresh.response),candidate:spotifyMatchEvidence(fresh.response)};
 const fromEntry=value=>()=>acquire(spotify,{traffic:refused,redis:cacheOf(fresh.trace.responseKey,value),refresh:false,serviceOptions:providers(false)});
 const cached=await forecast({fresh:failed,ordinary:fromEntry(entry)});
 assert.deepEqual([cached.serves,cached.status,cached.documentID],['cached',200,first.documentID],cached.reason);
 // An entry production rejects is not reused; with providers refused the lookup fails.
 const rejected=await forecast({fresh:failed,ordinary:fromEntry({response:entry.response})});
 assert.equal(rejected.serves,'error',rejected.reason);
 // The report's reuse line agrees.
 assert.equal((await cachedAnswer(spotify,{redis:cacheOf(fresh.trace.responseKey,entry),cached:entry.response,serviceOptions:providers(false)})).reused,true);
 const refusedEntry=await cachedAnswer(spotify,{redis:cacheOf(fresh.trace.responseKey,{response:entry.response}),cached:entry.response,serviceOptions:providers(false)});
 assert.deepEqual([refusedEntry.reused,refusedEntry.response],[false,null]);
 assert.equal(await count(store.db,'lyric_documents'),0,'the forecast writes nothing');
});

test('Spotify 落砂 keeps lines without native-name discovery, then upgrades to QQ once and reopens with all word cues',async t=>{
 const row=(await songs.loadCorpus()).cases.find(c=>c.caseID==='spotify-luosha-app-remote');
 const recording=songs.recordingOf(row.request),cassette=await songs.readCassette(row.cassette);
 trackContentDigests(cassette.contentDigests??null);t.after(()=>trackContentDigests(null));
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const requests=[];
 const loadLyrics=async(request,{refresh,sourceVersion})=>{
  requests.push(refresh);
  const player=new traffic.CassettePlayer(cassette,{latency:'instant'});
  // Unavailable native-name discovery must not admit the differently credited QQ row.
  const serviceOptions=requests.length===1?{resolveArtistDiscoveryFn:async()=>null,resolveCatalogArtistFn:async()=>[]}:{};
  const result=await acquire(request,{traffic:player,refresh,sourceVersion,serviceOptions});
  assert.deepEqual(player.misses,[]);
  assert.ok(result.response,JSON.stringify(result.error));
  return result.response;
 };
 const open=async()=>{
  const res={code:200,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
  await createSongLibraryService({store,loadLyrics,logger:quiet,waitUntilFn:()=>{}})(
   {method:'POST',lyricaUser:{id:'test'},headers:{},body:{action:'lyrics',recording,lyric_sources_version:3}},res);
  assert.equal(res.code,200,res.body?.code);
  assert.ok(res.body.document.recordingBinding);
  return res.body.document;
 };
 const lines=await open();
 assert.equal(String(lines.response.song.id),'12446774');
 assert.equal(lines.response.lines.length,32);
 assert.ok(lines.response.lines.every(l=>Number.isFinite(l.timestamp)&&!l.vocalTiming));
 await store.db.query("UPDATE lyric_requests SET checked_at=now()-interval '6 minutes'");
 const upgraded=await open(),reopened=await open();
 assert.notEqual(upgraded.id,lines.id);
 assert.equal(reopened.id,upgraded.id);
 for(const {response} of [upgraded,reopened]){
  assert.equal(response.metadata.lyric_timing.source,'qq:304267447:qrc');
  assert.equal(response.lines.length,39);
  assert.equal(response.lines.flatMap(l=>l.vocalTiming.segments).length,208);
 }
 assert.deepEqual(requests,[false,true]);
});

for(const caseID of ['spotify-hebe-little-happiness-app-remote','spotify-hebe-little-happiness-app-remote-265522-artist'])
test(caseID+' delivers the reviewed QQ starts and ends on the recorded QRC',async t=>{
 const row=(await songs.loadCorpus()).cases.find(c=>c.caseID===caseID);
 const cassette=await songs.readCassette(row.cassette);
 trackContentDigests(cassette.contentDigests);t.after(()=>trackContentDigests(null));
 const player=new traffic.CassettePlayer(cassette,{latency:'instant'});
 const recording=songs.recordingOf(row.request);
 const {response,error}=await acquire(recording,{traffic:player,refresh:true});
 assert.deepEqual(player.misses,[]);
 assert.equal(response?.metadata?.timing_correction?.offset_ms,2800,JSON.stringify(error));
 assert.equal(response.lines.flatMap(l=>l.vocalTiming.segments).length,417);
 // First line, both choruses, and the end of the last vocal.
 assert.deepEqual([0,12,30,40].map(i=>{
  const line=response.lines[i];
  return [line.timestamp,line.vocalTiming.segments[0].start,line.vocalTiming.end];
 }),[[15.587,15.587,20.097],[86.223,86.223,91.055],[195.516,195.516,200.431],[242.213,242.213,250.940]]);
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const {createMockReq,createMockRes}=await import('../helpers/mock-http.js');
 const timeline=lines=>lines.map(l=>[l.timestamp,l.vocalTiming]);
 const expected=structuredClone(timeline(response.lines));
 let lookups=0;
 const service=createSongLibraryService({store,logger:quiet,loadLyrics:async()=>{lookups++;return response;}});
 for(const refresh of [true,false]){
  const req=createMockReq({body:{action:'lyrics',recording,lyric_sources_version:3,...(refresh?{refresh}:{})}});
  req.lyricaUser={id:'test'};
  const res=createMockRes();await service(req,res);
  assert.equal(res.statusCode,200,res.body?.code);
  assert.deepEqual(timeline(res.body.document.response.lines),expected);
 }
 assert.equal(lookups,1,'reopening serves the stored cue sheet');
});
