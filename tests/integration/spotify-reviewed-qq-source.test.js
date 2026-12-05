import test from 'node:test';
import assert from 'node:assert/strict';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {createMusicRomanizeService} from '../../api/music-romanize.js';
import {spotifyMatchEvidence} from '../../api/utils/song-library/spotify-recording.js';
import {SPOTIFY_REVIEWED_SOURCE_CAPABILITY} from '../../api/utils/spotify-reviewed-source.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {lyricLoader,createSongLibraryHandler} from '../../api/song-library.js';
import {libraryDB} from '../helpers/library-db.js';
import {verifySpotifyBinding,sourceCapsule} from '../../api/utils/song-library/spotify-recording.js';
import {SELECTION_REVISION} from '../../api/music-romanize.js';

// Song 2 of the seven reported: Spotify 1pzWTdNiR4m93WR3YaGhnB in Default
// mode (App Remote, which observes only the first credited artist), with and
// without the observed artist ID, and in Custom mode (the complete credit).
// The Spotify and QQ metadata are observed; the sheet's rows are synthetic.
const recording={version:3,provider:'spotify',item_id:'1pzWTdNiR4m93WR3YaGhnB',metadata:{origin:'spotify',observation:'app_remote',artists_complete:false,
 title:'Beautiful Myth (美麗的神話)',artists:['孫楠'],artist_ids:['0CxNT2689kPeISWh2eLMZO'],album:'Myth (神話)',duration_ms:292000}};
const {artist_ids:_omitted,...withoutIDMetadata}=recording.metadata,withoutID={...recording,metadata:withoutIDMetadata};
const custom={...recording,metadata:{...recording.metadata,observation:'web_api',artists_complete:true,artists:['孫楠','韓紅'],artist_ids:['0CxNT2689kPeISWh2eLMZO','1kLqxXjyc7OwDJopftAH86']}};
const detail={id:97162,mid:'001I6gzS3LufWy',name:'美丽的神话',title:'美丽的神话',subtitle:'《神话》电影主题曲',interval:292,
 album:{id:8170,mid:'000IIrQW0fOJN7',name:'忘不了你',title:'忘不了你'},
 singer:[{id:138,mid:'0019iLuN2glWFi',name:'孙楠',title:'孙楠'},{id:4419,mid:'003WlPvN2EvRaj',name:'韩红',title:'韩红'}]};
// `[ti:美丽的神话]`, `[ar:孙楠/韩红]`, QQ's heading
// `美丽的神话 (《神话》电影主题曲) - 孙楠 (Sun nan)/韩红`, then `First` and `Second`.
const mythQRC='0c8d67dd3e549974b64ed2680459f13881aa15d10db4cc8324b86311d0d741bd6af5d8724f2b7571b2b2bf976be395e49ce543e87bf085b0d05bc5f45ffab18497794dba433cdf05275ea59d80582e190c6d40b80bf669a892399d81dc18be298647a132bcaecf33870ecb2f4bdb1b2575de5705a33d36bc9c6442a812cd243c1d2c21b270e109ebf867857379679834231c439d5afe7d31b38dcfe9d5f2a0a4ffe26a6c84d2499440bd66c0baf50ef90c3d1b2a5cab8c68fe52ce1c809ed1aa1b1758046fd21ced180dfcada60e1798d5c4290b0e9d284280b41b0eea52004681caa9e3d7fedd90dc3f8ef18bcb9cc524c383907fb646da09929c0a60f414098fe2d3587fd13b50df32f557b09b905d';
const reply=body=>({ok:true,status:200,headers:new Map(),json:async()=>body});
function qq(changes={}) {
 const searches=[],api=new QQMusicAPI();
 const fetchFn=async(url,init={})=>{
  const payload=init.body?JSON.parse(init.body):null;
  if(!payload){searches.push(new URL(url).pathname);return reply({code:0,data:{song:{count:0,itemlist:[],list:[]}}});}
  const body={code:0};
  for(const [key,entry] of Object.entries(payload))if(key!=='comm')body[key]=entry.method==='get_song_detail_yqq'
   ?{code:0,data:{track_info:{...structuredClone(detail),...changes}}}
   :{code:0,data:{songID:entry.param.songId,songName:'',singerName:'',qrc:entry.param.qrc,crypt:1,lyric:mythQRC}};
  return reply(body);
 };
 for(const name of ['searchSong','getRecording','getLyrics']) {
  const original=api[name].bind(api),at=name==='searchSong'?2:1;
  api[name]=(...args)=>{args[at]={...args[at],fetchFn};return original(...args);};
 }
 return {api,searches};
}
const service=(api,options={})=>createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
 logger:{info(){},error(){}},getContextFn:async()=>null,setContextFn:async()=>{},waitUntilFn:()=>{},...options});
async function call(api,value,options={refresh:true,lyric_sources_version:2},serviceOptions) {
 const res=createMockRes();await service(api,serviceOptions)(createMockReq({body:{recording:value,options}}),res);return res;
}

test('reported Spotify song 2 answers with its reviewed QQ source in both App Remote arms and in Custom mode',async()=>{
 for(const value of [recording,withoutID,custom]) {
  const {api,searches}=qq(),res=await call(api,value);
  assert.equal(res.statusCode,200,JSON.stringify(res.body));
  assert.equal(String(res.body.song.id),'97162');assert.equal(res.body.quality.synced,true);
  assert.deepEqual(res.body.lines.map(line=>line.original),['First','Second']);
  assert.equal(spotifyMatchEvidence(res.body).artistAliasEvidence.policy,SPOTIFY_REVIEWED_SOURCE_CAPABILITY);
  assert.deepEqual(searches,[],'the reviewed source is read by ID');
 }
 // Another credit for the same item is not reviewed: QQ searches as usual.
 const {api,searches}=qq(),other=await call(api,{...custom,metadata:{...custom.metadata,artists:['孫楠','Other'],artist_ids:['0CxNT2689kPeISWh2eLMZO','0123456789ABCDEFGHIJKL']}});
 assert.notEqual(other.statusCode,200);assert.ok(searches.length>0);
});
test('reported Spotify song 2 gets no QQ answer once its source no longer matches the review',async()=>{
 for(const changes of [{album:{...detail.album,id:8171}},{interval:299},{singer:detail.singer.slice(0,1)},{name:'美丽的神话 (Live)',title:'美丽的神话 (Live)'},
  {subtitle:'《另一部》电视剧主题曲'},{subtitle:''},{title:''},{title:undefined}]) {
  const {api,searches}=qq(changes),res=await call(api,recording);
  assert.notEqual(res.statusCode,200,JSON.stringify(changes));assert.deepEqual(searches,[],JSON.stringify(changes));
 }
});
test('reported Spotify song 2 saves and reopens with its reviewed QQ source',async t=>{
 for(const value of [recording,custom]) {
  const {api}=qq(),{db,store}=await libraryDB();t.after(()=>db.close());
  const handler=createSongLibraryHandler({store,loadLyrics:lyricLoader(service(api)),
   authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
  const post=async body=>{const res=createMockRes();await handler(createMockReq({body,headers:{authorization:'Bearer lyrica_s_fixture'}}),res);return res;};
  const first=await post({action:'lyrics',recording:value,refresh:true});
  assert.equal(first.statusCode,200,JSON.stringify(first.body));
  const doc=first.body.document,response=doc.response;assert.equal(String(response.song.id),'97162');
  const reopened=await post({action:'lyrics',recording:value});
  assert.equal(reopened.statusCode,200);assert.equal(reopened.body.document.id,doc.id);
  verifySpotifyBinding(reopened.body.document.recordingBinding,value,sourceCapsule(response),SELECTION_REVISION,response,{durable:true});
 }
});
test('reported Spotify song 2 survives a cold cache, and a refresh reads the reviewed source by ID',async()=>{
 for(const value of [recording,custom]) {
  // Responses and verified contexts share one store, so the refresh can use
  // a saved hint.
  const values=new Map(),pending=[],get=async(_,key)=>values.get(key),set=async(_,key,v)=>values.set(key,structuredClone(v));
  const cached={redis:{},getCachedFn:get,setCachedFn:set,getContextFn:get,setContextFn:set,waitUntilFn:p=>pending.push(p)};
  const first=qq(),initial=await call(first.api,value,undefined,cached);assert.equal(initial.statusCode,200);await Promise.all(pending);
  // Default mode's reviewed answer saves no QQ hint; Custom mode saves 97162.
  const context=[...values.values()].find(v=>v?.kind==='spotify'&&Array.isArray(v.hints));
  assert.deepEqual(context.hints.map(hint=>[hint.provider,hint.id]),value===custom?[['QQMusicAPI','97162']]:[]);
  const saved=[...values.values()].find(v=>v.response&&v.candidate);
  assert.equal(saved.candidate.providerAlbumID,'8170');assert.equal(saved.candidate.artistAliasEvidence.policy,SPOTIFY_REVIEWED_SOURCE_CAPABILITY);
  const cold=qq(),hit=await call(cold.api,value,{lyric_sources_version:2},cached);
  assert.equal(hit.statusCode,200);assert.equal(hit.headers['X-Lyrics-Cache'],'REDIS');
  const again=qq(),fresh=await call(again.api,value,undefined,cached);
  assert.equal(fresh.statusCode,200);assert.deepEqual(again.searches,[]);
  assert.equal(fresh.body.recordingBinding.sourceHash,initial.body.recordingBinding.sourceHash);
  await Promise.all(pending);
 }
});
test('reported Spotify song 2 is not served when Custom mode\'s request names one artist, or names both without their IDs',async()=>{
 // Sol's round-6 probes: the App Remote entry needs App Remote's incomplete
 // credit, and the complete-credit entry needs its artist IDs.
 const {artist_ids:_ids,...noIDs}=custom.metadata;
 for(const value of [{...custom,metadata:{...custom.metadata,artists:['孫楠'],artist_ids:['0CxNT2689kPeISWh2eLMZO']}},{...custom,metadata:{...noIDs}}]) {
  const {api,searches}=qq(),res=await call(api,value);
  assert.notEqual(res.statusCode,200,JSON.stringify(value.metadata));assert.ok(searches.length>0,'not the reviewed path');
 }
});
test('a Custom refresh through the saved QQ hint fails once the subtitle or display title changes',async()=>{
 // Sol's round-6 probe: a hinted refresh re-reads 97162 and must bind afresh.
 // Sol's round-7 probe: a blank or missing display title does not bind either.
 for(const changes of [{subtitle:'《另一部》电视剧主题曲'},{title:''},{title:undefined}]) {
  const values=new Map(),pending=[],get=async(_,key)=>values.get(key),set=async(_,key,v)=>values.set(key,structuredClone(v));
  const cached={redis:{},getCachedFn:get,setCachedFn:set,getContextFn:get,setContextFn:set,waitUntilFn:p=>pending.push(p)};
  const first=qq(),initial=await call(first.api,custom,undefined,cached);assert.equal(initial.statusCode,200);await Promise.all(pending);
  assert.ok([...values.values()].some(v=>v?.hints?.some(hint=>hint.provider==='QQMusicAPI'&&hint.id==='97162')),'Custom saves a QQ hint');
  const changed=qq(changes),res=await call(changed.api,custom,undefined,cached);await Promise.all(pending);
  assert.notEqual(res.statusCode,200,JSON.stringify(changes));assert.deepEqual(changed.searches,[],JSON.stringify(changes));
 }
});
