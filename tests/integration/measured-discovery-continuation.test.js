import test from 'node:test';
import assert from 'node:assert/strict';
import {createMusicRomanizeService} from '../../api/music-romanize.js';
import {parseYRC} from '../../api/utils/netease-yrc.js';
import {parseQRC} from '../../api/utils/qq-qrc.js';
import {verifySpotifyBinding,sourceCapsule} from '../../api/utils/song-library/spotify-recording.js';
import {SELECTION_REVISION} from '../../api/music-romanize.js';
import {createMockRes} from '../helpers/mock-http.js';
import {streamResponse,frames} from '../helpers/stream-http.js';

// Catalog metadata from the report, with original invented lyric content.
const apple={artist:'Eric Chou',title:'Unbreakable Love',album:'The Chaos After You',duration:258.264,catalog_id:'1321295664',storefront:'ca'};
const native={...apple,artist:'周興哲',title:'永不失聯的愛',album:'如果雨之後'};
const spotify={version:3,provider:'spotify',item_id:'46fURCnWErjFdNM2yBJ2c8',market:'US',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,title:native.title,artists:[apple.artist],album:native.album,duration_ms:258954}};
const line=()=>({source:'netease',lines:[{text:'第一句測試文字',timestamp:10},{text:'第二句測試文字',timestamp:30}]});
const words=id=>parseYRC('[10000,2000](10000,2000,0)第一句測試文字\n[30000,2000](30000,2000,0)第二句測試文字',{songId:id});
const qrc=id=>parseQRC('<QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="[10000,2000]第一句測試文字(10000,2000)&#10;[30000,2000]第二句測試文字(30000,2000)"/></LyricInfo></QrcInfos>',{songId:id});
const deferred=()=>{let resolve;return {promise:new Promise(r=>resolve=r),resolve:v=>resolve(v)};};
function setup(provider,{localized=true,behavior='words',gate=null,protectedTiming=false}={}) {
 const values=new Map(),pending=[],queries=[],ttls=[];let upgrade=false,hints=0;
 const request=provider==='apple'?apple:{...apple,title:native.title,album:native.album,duration:258.954};
 const song=(id,local=false)=>({...request,...(local?native:{}),id,source:'netease',creditedArtistNames:[local?native.artist:apple.artist]});
 const api={name:'NeteaseAPI',supportsVocalTiming:true,searchSong:async(a,t,c)=>{
  queries.push([a,t]);
  if(provider==='spotify'&&localized)c.onVerifiedArtistCredits?.({names:[native.artist],aliases:[apple.artist]});
  const local=localized&&a===native.artist&&t===native.title;
  if(!local&&!upgrade)return song(1);
  if(gate)await gate.promise;
  if(behavior==='offline')throw new Error('offline');
  if(behavior==='missing')return null;
  return {...song(2,local),...(behavior==='mismatch'?{artist:'Wrong Singer',creditedArtistNames:['Wrong Singer']}:{})};
 },getLyrics:async id=>id===1?line():words(id),getRecording:async()=>{hints++;return {song:song(1),lyrics:line()};}};
 const nativeAPI={name:'QQMusicAPI',supportsVocalTiming:true,searchSong:async(a,t,c)=>{
  if(!localized||a!==native.artist)return null;
  const found=await api.searchSong(a,t,c);return found&&{...found,source:'qq'};
 },getLyrics:async id=>qrc(id)};
 const aliases=async()=>{
  const searches=[apple,...(localized?[native]:[])],aliases=searches.slice(1);
  Object.defineProperty(aliases,'resolution',{value:{version:'catalog-recording-1',method:'same_catalog_id',requested:{catalog_id:apple.catalog_id,storefront:apple.storefront},canonical_recording_id:'apple:'+apple.catalog_id,canonical_context:{artist:apple.artist,title:apple.title},accepted_request:apple,catalog_items:[{catalog_id:apple.catalog_id,storefront:'ca',provenance:'itunes'}],searches}});
  return aliases;
 };
 const deps={redis:{},getCachedFn:async(_,k)=>values.get(k),setCachedFn:async(_,k,v,ttl)=>{values.set(k,structuredClone(v));ttls.push({k,ttl});},waitUntilFn:p=>pending.push(p),
  getAvailableAPIsFn:()=>provider==='spotify'?[api,nativeAPI]:[api],speculativeDiscovery:false,resolveCatalogAliasesFn:aliases,
  lookupReviewedRecordingFn:async()=>null,lookupListeningReviewedRecordingFn:async()=>null,lookupOfficialTranscriptionFn:async()=>null,
  applyTimingCorrectionFn:async c=>protectedTiming?{...c,timingCorrection:{status:'replacement',id:'fixture-review'}}:c,
  logger:{info(){},error(){}}};
 const service=createMusicRomanizeService(deps);
 const body=options=>provider==='apple'?{...apple,options:{lyric_sources_version:2,...options}}:{recording:spotify,options:{lyric_sources_version:2,...options}};
 const call=async(options={},extra={})=>{const res=createMockRes();await service({method:'POST',body:body(options),...extra},res);await Promise.all(pending);return res;};
 return {api,service,body,call,queries,ttls,values,setUpgrade:()=>{upgrade=true;},get hints(){return hints;}};
}

for(const provider of ['apple','spotify'])test(`${provider}: readable line timing continues through verified native names to complete source-owned words`,async()=>{
 const f=setup(provider),res=await f.call();
 assert.equal(res.statusCode,200);assert.equal(res.body.song.id,2);
 assert.equal(res.body.metadata.lyric_timing.source,provider==='apple'?'netease:2:yrc':'qq:2:qrc');
 assert.equal(res.body.lines.filter(l=>l.vocalTiming).length,2);
 assert.ok(f.queries.some(([a,t])=>a===native.artist&&t===native.title));
 if(provider==='spotify')verifySpotifyBinding(res.body.recordingBinding,spotify,sourceCapsule(res.body),SELECTION_REVISION,res.body);
 else assert.equal(res.body.metadata.recording_match.catalog_id,apple.catalog_id);
});

for(const provider of ['apple','spotify'])test(`${provider}: optional native-name failures preserve readable line timing`,async()=>{
 for(const behavior of ['offline','missing','mismatch']) {
  const f=setup(provider,{behavior}),res=await f.call();
  assert.equal(res.statusCode,200,behavior);assert.equal(res.body.song.id,1,behavior);
  assert.equal(res.body.quality.synced,true);assert.equal(res.body.lines.some(l=>l.vocalTiming),false);
 }
});

for(const provider of ['apple','spotify'])test(`${provider}: fresh line-only source hints publish a fallback and continue ordinary measured discovery`,async()=>{
 const f=setup(provider,{localized:false});
 assert.equal((await f.call()).body.song.id,1);f.setUpgrade();
 const candidates=[],res=await f.call({refresh:true},{lyricDelivery:{acquisitionID:'hint-upgrade',deadlineAtMS:Date.now()+5000,signal:new AbortController().signal,publish:r=>candidates.push(r)}});
 assert.equal(f.hints,1);assert.equal(res.body.song.id,2);
 assert.equal(candidates[0].song.id,1);assert.equal(candidates.at(-1).metadata.lyric_timing.source,'netease:2:yrc');
});

for(const provider of ['apple','spotify'])test(`${provider}: discovery failure after a fresh hint keeps its readable response`,async()=>{
 const f=setup(provider,{localized:false,behavior:'offline'});
 await f.call();f.setUpgrade();
 const res=await f.call({refresh:true});assert.equal(f.hints,1);
 assert.equal(res.statusCode,200);assert.equal(res.body.song.id,1);assert.equal(res.body.quality.synced,true);
});

test('Apple reviewed line timing does not trigger localized word discovery',async()=>{
 const f=setup('apple',{protectedTiming:true}),res=await f.call();
 assert.equal(res.body.song.id,1);assert.equal(f.queries.length,1);
});

for(const provider of ['apple','spotify'])test(`${provider}: progressive readable result survives while a localized measured upgrade is pending`,async()=>{
 const gate=deferred(),f=setup(provider,{gate}),res=streamResponse();
 const work=f.service({method:'POST',body:f.body({delivery:'progressive-v1'})},res);
 try {
  const end=Date.now()+2000;
  while(!frames(res).some(v=>v.event==='readable')){assert.ok(Date.now()<end);await new Promise(r=>setImmediate(r));}
  assert.equal(frames(res)[0].response.song.id,1);assert.equal(res.ended,undefined);
  gate.resolve();await work;
  assert.equal(frames(res).at(-1).response.metadata.lyric_timing.source,provider==='apple'?'netease:2:yrc':'qq:2:qrc');
 }finally{gate.resolve();await work;}
});

for(const provider of ['apple','spotify'])test(`${provider}: complete measured sources avoid repeat discovery on refresh`,async()=>{
 const f=setup(provider,{localized:false});f.setUpgrade();
 assert.equal((await f.call()).body.song.id,2);
 // Route the fresh hint to the complete selected sheet, as the real provider does.
 f.api.getRecording=async()=>({song:{...apple,title:provider==='spotify'?native.title:apple.title,album:provider==='spotify'?native.album:apple.album,duration:provider==='spotify'?258.954:apple.duration,id:2,source:'netease',creditedArtistNames:[apple.artist]},lyrics:words(2)});
 const before=f.queries.length;assert.equal((await f.call({refresh:true})).body.song.id,2);
 assert.equal(f.queries.length,before);
});

for(const provider of ['apple','spotify'])test(`${provider}: line-only and sparse measured positives retry sooner than complete word timing`,async()=>{
 for(const kind of ['line','sparse','complete']) {
  const f=setup(provider,{localized:false});
  if(kind!=='line')f.setUpgrade();
  if(kind==='sparse')f.api.getLyrics=async id=>{const result=words(id);delete result.lines[1].vocalTiming;return result;};
  assert.equal((await f.call()).statusCode,200);
  const writes=f.ttls.filter(({k})=>k.startsWith('romanize:')||k.startsWith('spotify:lyrics:'));
  assert.equal(writes.length,1);assert.equal(writes[0].ttl,kind==='complete'?86400:300,kind);
 }
});

for(const provider of ['apple','spotify'])test(`${provider}: cancellation after readable localized fallback cannot publish or cache late words`,async()=>{
 const gate=deferred(),f=setup(provider,{gate}),controller=new AbortController(),readable=deferred(),candidates=[];
 const work=f.call({}, {lyricDelivery:{acquisitionID:'cancel-localization',deadlineAtMS:Date.now()+5000,signal:controller.signal,publish:r=>{candidates.push(r);readable.resolve();}}});
 await readable.promise;controller.abort();gate.resolve();await work;
 assert.deepEqual(candidates.map(c=>c.song.id),[1]);
 assert.equal([...f.values.keys()].some(k=>k.startsWith('romanize:')||k.startsWith('spotify:lyrics:')),false);
});

test('Apple Sunny Day localization completes a whitespace-padded QRC without exhausting later aliases',async()=>{
 const request={artist:'Jay Chou',title:'Sunny Day',album:'Yeh, Hwei-Mei',duration:269.747,catalog_id:'1721464906',storefront:'us'};
 const localized={...request,artist:'周杰倫',title:'晴天',album:'葉惠美'},queries=[];
 // The reported source has Latin sung tokens ending in a provider space.
 // All content here is invented; ranges/times reproduce that source shape.
 const lyrics=parseQRC('<QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="[10000,2000]測試Alpha (10000,500)beta (10600,500)&#10;[30000,2000]測試Gamma (30000,500)delta (30600,500)"/></LyricInfo></QrcInfos>',{songId:97773,duration:269,durationResolution:1});
 const api={name:'QQMusicAPI',supportsVocalTiming:true,searchSong:async(a,t)=>{
  queries.push([a,t]);
  if(a===localized.artist&&t===localized.title)return {...localized,id:97773,duration:269,source:'qq'};
  return null;
 },getLyrics:async()=>lyrics};
 const aliases=Object.assign([localized],{resolution:{version:'catalog-recording-1',method:'same_catalog_id',
  requested:{catalog_id:request.catalog_id,storefront:'us'},canonical_recording_id:'apple:'+request.catalog_id,
  canonical_context:{artist:request.artist,title:request.title},accepted_request:request,
  catalog_items:[{catalog_id:request.catalog_id,storefront:'us',provenance:'itunes'}],searches:[request,localized,{...localized,artist:'Other localized name'}]}});
 const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],speculativeDiscovery:false,
  resolveCatalogAliasesFn:async()=>aliases,lookupReviewedRecordingFn:async()=>null,lookupListeningReviewedRecordingFn:async()=>null,
  lookupOfficialTranscriptionFn:async()=>null,getDefaultRomanizationSystemFn:()=> 'none',logger:{info(){},error(){}}});
 const res=streamResponse();
 await service({method:'POST',body:{...request,options:{lyric_sources_version:2,delivery:'progressive-v1'}}},res);
 const final=frames(res).at(-1);
 assert.equal(final.event,'complete');
 assert.deepEqual(queries,[[request.artist,request.title],[localized.artist,localized.title]]);
 const response=final.response;
 assert.equal(response.metadata.lyric_timing.source,'qq:97773:qrc');
 assert.equal(response.metadata.lyric_timing.recordingID,request.catalog_id);
 assert.equal(response.metadata.lyric_timing.durationResolution,1);
 assert.equal(response.metadata.recording_match.duration,269.747);
 assert.equal(response.metadata.recording_match.artist,request.artist);
 assert.deepEqual(response.lines.map(l=>l.original),['測試Alpha beta','測試Gamma delta']);
 assert.deepEqual(response.lines.map(l=>l.vocalTiming.segments.map(s=>[s.text,s.start,s.end])),[
  [['測試Alpha ',10,10.5],['beta',10.6,11.1]],[['測試Gamma ',30,30.5],['delta',30.6,31.1]]
 ]);
});

test('Zhang Yuan exact-source QRC with literal ampersands reaches the final measured response',async()=>{
 const request={artist:'张远',title:'看着我的眼睛说',album:'看着我的眼睛说 - Single',duration:260.794,catalog_id:'1815583986',storefront:'cn'};
 const song={...request,id:571093214,album:'看着我的眼睛说',duration:260,source:'qq'};
 const lyrics=parseQRC('<QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="[10000,2000]A&B (10000,500)sing (10600,500)&#10;[30000,2000]C&D (30000,500)reply (30600,500)"/></LyricInfo></QrcInfos>',{songId:song.id,duration:song.duration,durationResolution:1});
 const api={name:'QQMusicAPI',supportsVocalTiming:true,searchSong:async()=>song,getLyrics:async()=>lyrics};
 const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],speculativeDiscovery:false,
  resolveCatalogAliasesFn:async()=>[],lookupReviewedRecordingFn:async()=>null,lookupListeningReviewedRecordingFn:async()=>null,
  lookupOfficialTranscriptionFn:async()=>null,getDefaultRomanizationSystemFn:()=> 'none',logger:{info(){},error(){}}});
 const res=createMockRes();
 await service({method:'POST',body:{...request,options:{lyric_sources_version:2}}},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.metadata.lyric_timing.source,'qq:571093214:qrc');
 assert.equal(res.body.metadata.lyric_timing.recordingID,request.catalog_id);
 assert.deepEqual(res.body.lines.map(l=>l.original),['A&B sing','C&D reply']);
 assert.deepEqual(res.body.lines.map(l=>l.vocalTiming.segments.map(s=>[s.text,s.start,s.end])),[
  [['A&B ',10,10.5],['sing',10.6,11.1]],[['C&D ',30,30.5],['reply',30.6,31.1]]
 ]);
});

test('unregistered App Remote requests prefer QQ words, then LRCLIB lines, then readable text',async()=>{
 const recording={...spotify,item_id:'R'.repeat(22),metadata:{...spotify.metadata,artists_complete:false,observation:'app_remote'}};
 const base={title:native.title,artist:apple.artist,album:native.album,duration:258.954,creditedArtistNames:[apple.artist]};
 for(const synced of [false,true])for(const first of ['qq','lrclib'])for(const state of ['valid','cover','offline','wrong clock']) {
  const gate=deferred();
  const make=(source,id)=>({name:source==='qq'?'QQMusicAPI':'LRCAPI',supportsVocalTiming:source==='qq',
    searchSong:async()=>{
      if(first!==source)await gate.promise;
      if(source==='qq'&&state==='offline'){gate.resolve();throw Error('offline');}
      const candidate={...base,source,id};
      if(source==='qq'&&state==='cover')Object.assign(candidate,{artist:'Other',creditedArtistNames:['Other']});
      if(source==='qq'&&state==='wrong clock')candidate.duration+=15;
      if(first===source)setImmediate(gate.resolve);
      return candidate;
    },getLyrics:async()=>source==='qq'?qrc(id):{source,songId:id,lines:line().lines.map(l=>synced?l:{...l,timestamp:null})}});
  const apis=[make('qq',91),make('lrclib',92)];
  if(first==='lrclib')apis.reverse();
  const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>apis,logger:{info(){},error(){}},hedgeDelayMs:0});
  const res=createMockRes();
  await service({method:'POST',body:{recording,options:{lyric_sources_version:3}}},res);
  assert.equal(res.statusCode,200);
  const body=res.body;
  assert.equal(body.recordingBinding.source.provider,state==='valid'?'qq':'lrclib');
  assert.equal(body.recordingBinding.synchronizationEligible,state==='valid'||synced);
  assert.equal(body.lines.filter(l=>l.vocalTiming).length,state==='valid'?2:0);
  if(state==='valid')assert.equal(body.metadata.lyric_timing.source,'qq:91:qrc');
  verifySpotifyBinding(body.recordingBinding,recording,sourceCapsule(body),SELECTION_REVISION,body);
 }
});

test('Spotify checks deferred title variants only after measured and native-credit discovery leave LRCLIB plain',async()=>{
 const {LRCAPI}=await import('../../api/music-apis/lrclib.js');
 const recording={...spotify,item_id:'V'.repeat(22),metadata:{...spotify.metadata,artists_complete:false,
  artist_ids:['G'.repeat(22)],observation:'app_remote'}};
 const plain={id:71,artistName:apple.artist,trackName:native.title,albumName:native.album,duration:259,
  plainLyrics:'第一句測試文字\n第二句測試文字'};
 const timed={...plain,id:72,duration:257,syncedLyrics:'[00:10]第一句測試文字\n[00:30]第二句測試文字'};
 for(const [other,expected,earlierPlain] of [[timed,72],[{...timed,artistName:'Cover'},71],[null,71],[timed,72,true]]) {
  const api=new LRCAPI(),events=[];
  const fetchFn=async url=>{
   const u=new URL(url);
   if(u.pathname==='/api/get')return {ok:true,json:async()=>plain};
   if(u.searchParams.has('artist_name'))return {ok:true,json:async()=>[plain]};
   events.push('variants');
   return other?{ok:true,json:async()=>[other]}:{ok:false,status:404};
  };
  api.searchSong=(a,t,c)=>LRCAPI.prototype.searchSong.call(api,a,t,{...c,fetchFn});
  const noQQ={name:'QQMusicAPI',supportsVocalTiming:true,searchSong:async()=>{events.push('QQ');return null;}};
  const plainProvider={name:'NeteaseAPI',supportsVocalTiming:true,searchSong:async()=>({
    title:native.title,artist:apple.artist,creditedArtistNames:[apple.artist],album:native.album,duration:259,id:73,source:'netease'}),
    getLyrics:async()=>({source:'netease',songId:73,lines:line().lines.map(l=>({...l,timestamp:null}))})};
  const service=createMusicRomanizeService({redis:null,logger:{info(){},error(){}},getAvailableAPIsFn:()=>earlierPlain?[plainProvider,api,noQQ]:[api,noQQ],
   resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>{events.push('localized');return null;}});
  const res=createMockRes();
  await service({method:'POST',body:{recording,options:{lyric_sources_version:3}}},res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.song.id,expected);
  assert.equal(res.body.recordingBinding.synchronizationEligible,expected===72);
  assert.ok(events.includes('localized')&&events.includes('QQ'));
  assert.ok(events.indexOf('variants')>Math.max(events.indexOf('localized'),events.indexOf('QQ')));
  assert.ok(events.filter(e=>e==='variants').length<=2);
 }
});

test('a revalidated plain LRCLIB source hint still allows a later timed title variant',async()=>{
 const {LRCAPI}=await import('../../api/music-apis/lrclib.js');
 const recording={...spotify,item_id:'H'.repeat(22),metadata:{...spotify.metadata,artists_complete:false,
  artist_ids:['G'.repeat(22)],observation:'app_remote'}};
 const plain={id:71,artistName:apple.artist,trackName:native.title,albumName:native.album,duration:259,
  plainLyrics:'第一句測試文字\n第二句測試文字'};
 const timed={...plain,id:72,duration:257,syncedLyrics:'[00:10]第一句測試文字\n[00:30]第二句測試文字'};
 const api=new LRCAPI(),values=new Map(),writes=[];
 let available=false,hints=0;
 const fetchFn=async url=>{
  const u=new URL(url),ok=data=>({ok:true,json:async()=>data});
  if(u.pathname==='/api/get/71'){hints++;return ok(plain);}
  if(u.pathname==='/api/get')return ok(plain);
  return ok(u.searchParams.has('artist_name')||!available?[plain]:[timed]);
 };
 api.searchSong=(a,t,c)=>LRCAPI.prototype.searchSong.call(api,a,t,{...c,fetchFn});
 api.getRecording=(id,c)=>LRCAPI.prototype.getRecording.call(api,id,{...c,fetchFn});
 const call=async()=>{
  const service=createMusicRomanizeService({redis:{},logger:{info(){},error(){}},getAvailableAPIsFn:()=>[api],
   getCachedFn:async(_,k)=>values.get(k),setCachedFn:async(_,k,v)=>{if(v.hints)values.set(k,structuredClone(v));},
   waitUntilFn:p=>writes.push(p),resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null});
  const res=createMockRes();
  await service({method:'POST',body:{recording,options:{lyric_sources_version:3}}},res);
  await Promise.all(writes);
  return res.body;
 };
 assert.equal((await call()).song.id,71);
 available=true;
 const reopened=await call();
 assert.equal(hints,1);
 assert.equal(reopened.song.id,72);
 assert.equal(reopened.recordingBinding.synchronizationEligible,true);
});

test('two plain credit searches share one timed title lookup and recheck both credits',async()=>{
 const {LRCAPI}=await import('../../api/music-apis/lrclib.js');
 const recording={...spotify,item_id:'T'.repeat(22),metadata:{...spotify.metadata,artists_complete:false,
  artist_ids:['G'.repeat(22)],observation:'app_remote'}};
 for(const credit of [native.artist,apple.artist]) {
  const api=new LRCAPI(),queries=[],variants=[];
  const plain={id:71,artistName:apple.artist,trackName:native.title,albumName:native.album,duration:259,
   plainLyrics:'第一句測試文字\n第二句測試文字'};
  const fetchFn=async url=>{
   const u=new URL(url),name=u.searchParams.get('artist_name');
   const entry=name===native.artist?{...plain,artistName:name,id:73}:plain;
   if(u.pathname==='/api/get')return {ok:true,json:async()=>entry};
   if(name){queries.push(name);return {ok:true,json:async()=>[entry]};}
   variants.push(u.searchParams.get('track_name'));
   return {ok:true,json:async()=>[{...plain,artistName:credit,id:72,syncedLyrics:'[00:10]第一句測試文字\n[00:30]第二句測試文字'}]};
  };
  api.searchSong=(a,t,c)=>LRCAPI.prototype.searchSong.call(api,a,t,{...c,fetchFn});
  const localized={name:'NeteaseAPI',supportsVocalTiming:true,searchSong:async(a,t,c)=>{
   c.onVerifiedArtistCredits({names:[native.artist],aliases:[apple.artist]});return null;
  }};
  const service=createMusicRomanizeService({redis:null,logger:{info(){},error(){}},getAvailableAPIsFn:()=>[localized,api],
   resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null});
  const res=createMockRes();
  await service({method:'POST',body:{recording,options:{lyric_sources_version:3}}},res);
  assert.deepEqual(queries,[apple.artist,native.artist]);
  assert.equal(res.body.song.id,72);
  assert.equal(res.body.recordingBinding.synchronizationEligible,true);
  assert.equal(variants.length,new Set(variants).size);
  assert.ok(variants.length>0&&variants.length<=2);
 }
});
