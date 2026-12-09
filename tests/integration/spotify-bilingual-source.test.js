import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {NeteaseAPI} from '../../api/music-apis/netease.js';
import {createSpotifyLyricsService} from '../../api/utils/spotify-lyrics.js';
import {createSongLibraryService,lyricLoader} from '../../api/song-library.js';
import {lyricRequestKey,makeDocument} from '../../api/utils/song-library/document.js';
import {publicDocument} from '../../api/utils/song-library/public-content.js';
import {LibraryError} from '../../api/utils/song-library/store.js';
import {spotifyRequestHash,spotifyMatchEvidence} from '../../api/utils/song-library/spotify-recording.js';
import {LYRIC_SELECTION_REVISION as revision} from '../../api/utils/lyric-annotations.js';
import {BILINGUAL_ARTIST_POLICY} from '../../api/utils/bilingual-artist-policy.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {libraryDB} from '../helpers/library-db.js';
import {streamResponse,frames} from '../helpers/stream-http.js';

const fused='Nicholas Teo張棟樑',native='张栋梁',title='当你孤单你会想起谁';
const album='From Now On 新歌＋精选',providerAlbum='From Now On 新歌+精选',duration=255440;
const sourceID=191660,artistID=6480;
const recording=observation=>({version:3,provider:'spotify',item_id:'558dTfMGywYbzFX0zVU4aC',
 metadata:{origin:'spotify',observation,artists_complete:observation==='web_api',title,album,duration_ms:duration,
  artists:[fused],artist_ids:['2met7Idcy1Ze7hnoUtpPmX']}});

// Mirror the number of rows, segments and meaningful graphemes in the live
// sheet without storing any of its text. All clocks exercise the real decoder.
const rows=Array.from({length:41},(_,i)=>{
 const start=12000+i*5000;
 const segments=Array.from({length:i<7?10:9},(_,j)=>String.fromCodePoint(0x4e00+(i+j)%100)+(i<3&&j===0?'甲':''));
 return {start,text:segments.join(''),yrc:'['+start+',1500]'+segments.map((s,j)=>'('+(start+j*100)+',100,0)'+s).join('')};
});
const primary={id:sourceID,name:title,duration,artists:[{id:artistID,name:native}],album:{id:17001,name:providerAlbum}};
const exact={id:primary.id,name:primary.name,dt:primary.duration,ar:primary.artists,al:primary.album,alia:[]};

function fixture({persisted=new Map(),withWords=true,otherProviders=false,otherPerformer=false}={}) {
 const api=new NeteaseAPI(),state={alias:'Nicholas Teo',withWords,unavailable:false,requests:[],other:[]},pending=[];
 const fetchFn=async address=>{
  const url=new URL(address),path=url.pathname;
  state.requests.push([path,url.searchParams.get('ids')??url.searchParams.get('id')]);
  if(state.unavailable)throw Error('fixture provider offline');
  let data;
  switch(path){
   case '/search': data={code:200,result:{songs:[primary,...(otherPerformer?[{...primary,id:191661,artists:[{id:777,name:native}]}]:[])]}};break;
   case '/song/detail': assert.equal(url.searchParams.get('ids'),String(sourceID));data={code:200,songs:[exact]};break;
   case '/artist/detail':
    if(otherPerformer&&url.searchParams.get('id')==='777'){
     data={code:200,data:{artist:{id:777,name:native,alias:['Another Artist']}}};break;
    }
    assert.equal(url.searchParams.get('id'),String(artistID));
    data={code:200,data:{artist:{id:artistID,name:native,alias:[state.alias],transNames:[]}}};break;
   case '/lyric/new': assert.equal(url.searchParams.get('id'),String(sourceID));
    data=state.withWords?{code:200,yrc:{lyric:rows.map(r=>r.yrc).join('\n')}}:
     {code:200,lrc:{lyric:rows.map(r=>'['+String(Math.floor(r.start/60000))+':'+String(r.start/1000%60).padStart(2,'0')+'.00]'+r.text).join('\n')}};break;
   default: throw Error('unexpected provider path '+path);
  }
  return {ok:true,status:200,json:async()=>structuredClone(data)};
 };
 for(const method of ['searchSong','getRecording','getLyrics']){
  const original=api[method].bind(api);
  api[method]=(...args)=>{const i=args.length-1;args[i]={...args[i],fetchFn};return original(...args);};
 }
 function homonym(name) {
  return {name,supportsVocalTiming:true,async searchSong(artist,sourceTitle,ctx){
   state.other.push({name,artist,search:ctx.artistSearchNames??[],credits:ctx.creditedArtistNames});
   // A homonymous native-label result becomes synchronizable only if another
   // provider's inferred alias is wrongly passed through the continuation.
   return {id:'909',artist:native,title:sourceTitle,album:providerAlbum,duration:duration/1000,
    source:name==='LRCAPI'?'lrclib':'qq',creditedArtistNames:[native]};
  },async getLyrics(){return {lines:[{text:'另一位测试艺人',timestamp:15}],source:name==='LRCAPI'?'lrclib':'qq',songId:'909'};}};
 }
 const others=otherProviders?[homonym('QQMusicAPI'),homonym('LRCAPI')]:[];
 const raw=createSpotifyLyricsService({redis:{},getAvailableAPIsFn:()=>[api,...others],hedgeDelayMs:1,
  resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
  detectLanguageFn:async()=>'zh',getDefaultRomanizationSystemFn:()=>'none',
  getCachedFn:async(_,k)=>structuredClone(persisted.get(k)??null),setCachedFn:async(_,k,v)=>persisted.set(k,structuredClone(v)),
  waitUntilFn:p=>pending.push(p),logger:{info(){},error(){}}});
 async function call(target,{refresh=false,version=3}={}) {
  const res=createMockRes();
  await raw(createMockReq({body:{recording:target,options:{lyric_sources_version:version,refresh}}}),res);
  while(pending.length)await pending.shift();
  return res;
 }
 return {raw,call,state,persisted};
}
function assertNative(response,target){
 assert.equal(String(response.song.id),String(sourceID));assert.equal(response.song.artist.original,native);
 assert.equal(response.song.album,providerAlbum);assert.equal(response.song.duration,duration/1000);
 assert.equal(response.lines.length,41);
 assert.equal(response.lines.reduce((n,l)=>n+l.vocalTiming.segments.length,0),376);
 assert.equal(response.lines.reduce((n,l)=>n+[...l.original].length,0),379);
 assert.equal(response.metadata.lyric_timing.source,'netease:191660:yrc');
 assert.equal(response.metadata.lyric_timing.corroboration,undefined);
 assert.equal(response.recordingBinding.requestHash,spotifyRequestHash(target));
 assert.equal(response.recordingBinding.synchronizationEligible,true);
}

for(const observation of ['app_remote','web_api'])test(observation+' resolves 191660 and rechecks its exact warm metadata and profile',async()=>{
 const h=fixture(),r=recording(observation),cold=await h.call(r);
 assert.equal(cold.statusCode,200,JSON.stringify(cold.body));assertNative(cold.body,r);
 const candidate=spotifyMatchEvidence(cold.body),proof=candidate.artistAliasEvidence;
 assert.equal(proof.policy,BILINGUAL_ARTIST_POLICY);assert.equal(proof.spotifyRequestHash,spotifyRequestHash(r));
 assert.equal(proof.profile.name,native);assert.equal(proof.profile.latin,'Nicholas Teo');
 assert.deepEqual(candidate.creditedArtistNames,[native]);assert.deepEqual(proof.verifiedPerformerIDs,[String(artistID)]);
 assert.match(cold.body.metadata.bilingual_artist_binding,/^[a-f0-9]{64}$/);
 const installed=await fixture().call(r,{version:2});assert.equal(installed.statusCode,200);assertNative(installed.body,r);
 h.state.requests.length=0;
 const warm=await h.call(r,{refresh:true});assert.equal(warm.statusCode,200);assertNative(warm.body,r);
 assert.deepEqual(h.state.requests,[['/song/detail',String(sourceID)],['/artist/detail',String(artistID)],['/lyric/new',String(sourceID)]]);
 h.state.alias='Another Artist';h.state.requests.length=0;
 const changed=await h.call(r,{refresh:true});
 assert.notEqual(changed.statusCode,200,'a prior name memo or hint cannot authorize the lost alias');
 assert.ok(h.state.requests.some(([p])=>p==='/artist/detail'));assert.ok(h.state.requests.some(([p])=>p==='/search'));
});

test('a readable bilingual primary never advertises its native alias to QQ or LRCLIB',async()=>{
 const h=fixture({withWords:false,otherProviders:true}),r=recording('app_remote');
 const res=await h.call(r);assert.equal(res.statusCode,200);assert.equal(String(res.body.song.id),String(sourceID));
 assert.equal(res.body.metadata.lyric_timing,undefined);
 assert.deepEqual(new Set(h.state.other.map(e=>e.name)),new Set(['QQMusicAPI','LRCAPI']));
 for(const call of h.state.other){assert.equal(call.artist,fused);assert.deepEqual(call.credits,[fused]);assert.deepEqual(call.search,[]);}
});

test('raw memory and Redis revalidate the source marker, exact candidate and bilingual proof',async()=>{
 const h=fixture(),r=recording('web_api');assert.equal((await h.call(r)).statusCode,200);
 h.state.requests.length=0;assert.equal((await h.call(r)).headers['X-Lyrics-Cache'],'MEMORY');assert.deepEqual(h.state.requests,[]);
 const original=h.persisted,rawKey=[...original.keys()].find(k=>k.startsWith('spotify:lyrics:'));
 const reopened=fixture({persisted:structuredClone(original)});const restored=await reopened.call(r);
 assert.equal(restored.headers['X-Lyrics-Cache'],'REDIS');assertNative(restored.body,r);assert.deepEqual(reopened.state.requests,[]);
 for(const mutate of [e=>{delete e.candidate;},e=>{delete e.candidate.artistAliasEvidence;},
  e=>{e.candidate.artistAliasEvidence.profile.latin='Unrelated Name';},e=>{e.candidate.id='191661';},
  e=>{e.candidate.artistAliasEvidence.spotifyRequestHash=spotifyRequestHash(recording('app_remote'));},
  e=>{e.response.lines[0].original='不同内容';},e=>{delete e.response.metadata.bilingual_artist_binding;}]){
  const prior=structuredClone(original);mutate(prior.get(rawKey));
  const h2=fixture({persisted:prior});const repaired=await h2.call(r);
  assert.equal(repaired.statusCode,200);assert.notEqual(repaired.headers['X-Lyrics-Cache'],'REDIS');assertNative(repaired.body,r);
  assert.ok(h2.state.requests.some(([p])=>p==='/artist/detail'));
 }
});

test('durable save and reopen validate the recovered artist before publishing or falling back to a stale head',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'verified-bilingual-'));let {db,store}=await libraryDB(dir);
 t.after(async()=>{await db.close();await rm(dir,{recursive:true,force:true});});
 const r=recording('app_remote'),key=lyricRequestKey(r,3);
 const h=fixture(),raw=await h.call(r);assert.equal(raw.statusCode,200);
 const value=makeDocument(r,raw.body,revision);assert.equal(value.requestEvidence.candidate.artistAliasEvidence.policy,BILINGUAL_ARTIST_POLICY);
 const bad=structuredClone(value);delete bad.requestEvidence.candidate.artistAliasEvidence;
 const rejected=await store.claimLookup(key,revision);
 try {await assert.rejects(store.saveDocument(bad,{lookupOwner:rejected,spotifySourceVersion:3}),{code:'recording_mismatch'});}
 finally {await store.releaseLookup(key,revision,rejected);}
 let outage=false,loads=0;
 function app(){
  const fresh=fixture(),load=lyricLoader(fresh.raw);
  const service=createSongLibraryService({store,logger:{error(){}},loadLyrics:async(target,options)=>{
   loads++;if(outage)throw new LibraryError('provider_unavailable',503);
   return load(target,options);
  }});
  return async(options={})=>{const res=streamResponse();await service({method:'POST',lyricaUser:{id:'reader-a'},
   body:{action:'lyrics',recording:r,lyric_sources_version:3,...options}},res);return res;};
 }
 let call=app();const created=await call();assert.equal(created.statusCode,200,JSON.stringify(created.body));const savedID=created.body.document.id;
 await db.close();({db,store}=await libraryDB(dir));call=app();
 const saved=await store.documentForRequest(key,revision),marker=saved.response.metadata.bilingual_artist_binding;
 assert.ok(marker);assert.equal(saved.requestEvidence.bilingualArtistBinding,marker);
 assert.equal(publicDocument(saved,r).id,savedID);
 const fromDB=await call();assert.equal(fromDB.body.document.id,savedID);assert.equal(loads,1);
 const fromStream=frames(await call({delivery:'progressive-v1'}));
 assert.deepEqual(fromStream.map(e=>e.event),['readable','complete']);assertNative(fromStream[0].response,r);
 assert.equal(fromStream[1].document.id,savedID);assert.equal(loads,1);
 for(const path of ['{candidate,artistAliasEvidence}','{candidate}','{bilingualArtistBinding}']){
  await db.query('UPDATE lyric_requests SET request_evidence=request_evidence #- $2::text[] WHERE request_key=$1',[key,path]);
  const damaged=await store.documentForRequest(key,revision);assert.throws(()=>publicDocument(damaged,r),{code:'recording_mismatch'});
  outage=true;
  for(const options of [{},{delivery:'progressive-v1'}]){
   const denied=await call(options);assert.equal(denied.statusCode,503,JSON.stringify(denied.body));
   assert.equal(denied.body.code,'provider_unavailable');assert.equal(denied.body.document,undefined);assert.deepEqual(frames(denied),[]);
  }
  outage=false;const before=loads,repaired=await call();
  assert.equal(repaired.statusCode,200,JSON.stringify(repaired.body));assert.equal(repaired.body.document.id,savedID);assert.equal(loads,before+1);
  assert.equal((await store.documentForRequest(key,revision)).requestEvidence.bilingualArtistBinding,marker);
 }
});


test('capability pointers keep independent refreshed artist proofs on identical document content',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const r=recording('web_api');
 const values=[];
 for(const [version,otherPerformer] of [[2,false],[3,true],[2,true]]) {
  const raw=await fixture({otherPerformer}).call(r,{version});
  assert.equal(raw.statusCode,200);
  const value=makeDocument(r,raw.body,revision),key=lyricRequestKey(r,version);
  const old=await store.documentForRequest(key,revision),owner=await store.claimLookup(key,revision);
  try {await store.saveDocument(value,{lookupOwner:owner,spotifySourceVersion:version,replaceID:old?.id});}
  finally {await store.releaseLookup(key,revision,owner);}
  values.push(value);
  const reopened=await store.documentForRequest(key,revision);
  assert.equal(publicDocument(reopened,r).id,value.id);
  assert.equal(reopened.response.metadata.bilingual_artist_binding,value.requestEvidence.bilingualArtistBinding);
 }
 assert.equal(values[0].id,values[1].id);
 assert.notEqual(values[0].requestEvidence.bilingualArtistBinding,values[1].requestEvidence.bilingualArtistBinding);
});
