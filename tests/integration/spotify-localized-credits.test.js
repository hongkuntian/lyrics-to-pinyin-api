import test from 'node:test';
import assert from 'node:assert/strict';
import {NeteaseAPI} from '../../api/music-apis/netease.js';
import {LRCAPI} from '../../api/music-apis/lrclib.js';
import {createMusicRomanizeService,SELECTION_REVISION} from '../../api/music-romanize.js';
import {lyricLoader,createSongLibraryHandler} from '../../api/song-library.js';
import {libraryDB} from '../helpers/library-db.js';
import {makeDocument} from '../../api/utils/song-library/document.js';
import {publicDocument} from '../../api/utils/song-library/public-content.js';
import {spotifySearchRequest,verifySpotifyBinding,sourceCapsule} from '../../api/utils/song-library/spotify-recording.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {createArtistIdentityResolver} from '../../api/utils/artist-identities.js';
import {identityCatalog} from '../helpers/artist-identities.js';
import {recoveredArtistNames} from '../../api/utils/artist-alias-recovery.js';
import {withDeadline} from '../../api/utils/fetch-json.js';
const resolverFor=(recording,song,profiles)=>createArtistIdentityResolver({fetchFn:identityCatalog(recording,song,profiles).fetchFn});
const identityTarget=(recording,resolve)=>({...spotifySearchRequest(recording),resolveArtistIdentities:({signal}={})=>resolve(recording.metadata.artist_ids,{signal})});

// Request ID is synthetic. Provider IDs/names/aliases were observed live;
// performed words are original test fixtures.
const recording={version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',market:'US',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
  title:'因為愛情',artists:['Eason Chan','Faye Wong'],album:'Stranger Under My Skin',duration_ms:216893}};
const raw={id:64317,name:'因为爱情',artists:[{id:2116,name:'陈奕迅'},{id:9621,name:'王菲'}],
  album:{name:'Stranger Under My Skin'},duration:218277};
const profiles={2116:{id:2116,name:'陈奕迅',alias:['Eason Chan']},9621:{id:9621,name:'王菲',alias:['Faye Wong','Shirley Wong']}};
function fixture({song=raw,songs=[song],songsFor=()=>songs,unavailableProfiles=[],performerProfiles=profiles,changeProfile=p=>p,lyricPayload=null,lyricForID=()=> '[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}={}) {
  const calls=[];
  const fetchFn=async url=>{
    const u=new URL(url);calls.push(u);
    if(u.pathname==='/artist/detail'&&unavailableProfiles.includes(u.searchParams.get('id')))return new Response('unavailable',{status:503});
    if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:changeProfile(structuredClone(performerProfiles[u.searchParams.get('id')]))}}));
    if(u.pathname==='/lyric/new'&&lyricPayload)return new Response(JSON.stringify(typeof lyricPayload==='function'?lyricPayload(u.searchParams.get('id')):lyricPayload));
    if(u.pathname==='/song/detail')return new Response(JSON.stringify({code:200,songs:[{id:song.id,name:song.name,ar:song.artists,al:song.album,dt:song.duration}]}));
    if(u.pathname==='/lyric')return new Response(JSON.stringify({code:200,lrc:{lyric:lyricForID(u.searchParams.get('id'))}}));
    return new Response(JSON.stringify({code:200,result:{songs:songsFor(u)}}));
  };
  const api=new NeteaseAPI(),search=api.searchSong.bind(api),lyrics=api.getLyrics.bind(api),getRecording=api.getRecording.bind(api);
  api.searchSong=(a,t,c)=>search(a,t,{...c,fetchFn});
  api.getLyrics=(id,c)=>lyrics(id,{...c,fetchFn});
  api.getRecording=(id,c)=>getRecording(id,{...c,fetchFn});
  return {api,calls,fetchFn};
}

test('Spotify English contributor names resolve only through each independent provider artist ID',async()=>{
  const {api,calls}=fixture(),target=spotifySearchRequest(recording),{artist,title,...context}=target;
  const song=await api.searchSong(artist,title,context);
  assert.equal(song.id,raw.id);
  assert.equal(song.artist,'陈奕迅 & 王菲');
  assert.deepEqual(song.creditedArtistNames,recording.metadata.artists);
  assert.equal(calls.filter(u=>u.pathname==='/artist/detail').length,2);
  await api.searchSong(artist,title,context);
  assert.equal(calls.filter(u=>u.pathname==='/artist/detail').length,2);
});

test('incomplete native credits uniquely resolve one observed name and retain independently structured duet contributors',async()=>{
  const target={...spotifySearchRequest(recording),creditedArtistNames:['Eason Chan'],artist:'Eason Chan',creditedArtistsComplete:false};
  const {api,calls}=fixture();
  const song=await api.searchSong(target.artist,target.title,target);
  assert.deepEqual(song.creditedArtistNames,['Eason Chan','王菲']);
  assert.deepEqual(song.creditedArtistIDs,['2116','9621']);
  assert.equal(song.artist,'陈奕迅 & 王菲');
  assert.equal(calls.filter(u=>u.pathname==='/artist/detail').length,2);
  const {api:fresh,fetchFn}=fixture();
  assert.deepEqual((await fresh.getRecording(raw.id,{...target,fetchFn})).song.creditedArtistNames,song.creditedArtistNames);
  for(const options of [
    {changeProfile:p=>({...p,id:999})},
    {changeProfile:p=>({...p,alias:['Unknown']})},
    {changeProfile:p=>({...p,alias:['Eason Chan']})},
    {song:{...raw,name:raw.name+' (Live)'}},
    {song:{...raw,duration:240000}}
  ]) {
    const {api:rejected}=fixture(options);
    await assert.rejects(()=>rejected.searchSong(target.artist,target.title,target),{code:'recording_mismatch'});
  }
  const {api:complete}=fixture();
  await assert.rejects(()=>complete.searchSong(target.artist,target.title,{...target,creditedArtistsComplete:true}),{code:'recording_mismatch'});
  const {api:guest}=fixture();
  await assert.rejects(()=>guest.searchSong(target.artist,target.title+' (feat. Missing Guest)',{...target,title:target.title+' (feat. Missing Guest)'}),{code:'recording_mismatch'});
});

// Metadata observed from Spotify and NetEase on 2026-10-26. Only the lyrics
// below are invented; the two-second catalog duration discrepancy is real.
const qianLiRecording={version:3,provider:'spotify',item_id:'3Pjp7lBM20zYzTlRurI6B7',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
  title:'千里之外',artists:['Jay Chou','Fei Yu-ching'],artist_ids:['2elBjNSdBE2Y3f0j1mjrql','6aSJ9LaNaHOKiPchLDYGYl'],album:'依然范特西',duration_ms:256372}};
const qianLiSong={id:185880,name:'千里之外',artists:[{id:6452,name:'周杰伦'},{id:2747,name:'费玉清'}],
  album:{name:'依然范特西'},duration:254373};
const qianLiProfiles={6452:{id:6452,name:'周杰伦',alias:['Jay Chou','周董']},
  2747:{id:2747,name:'费玉清',alias:['Yu-Ching Fei','张彦亭','小哥']}};
const qianLiLyrics={code:200,lrc:{lyric:'[00:12]一起听\n[00:18]慢慢唱'},
  yrc:{lyric:'[12000,2000](12000,1000,0)一起(13000,1000,0)听\n[18000,2000](18000,1000,0)慢慢(19000,1000,0)唱'}};
const qianLiFixture=options=>fixture({song:qianLiSong,performerProfiles:qianLiProfiles,lyricPayload:qianLiLyrics,...options});

// Exact Spotify/NetEase metadata observed 2026-11-17. The source timelines
// below are original fixtures; the unrelated album must not win by response order.
const kevinRecording={version:3,provider:'spotify',item_id:'6h9km3YJWVABKCV6SVF9LS',metadata:{
  origin:'spotify',observation:'web_api',artists_complete:true,title:'你那麼愛她',artists:['Kevin Lin','Sam Lee'],
  artist_ids:['69P1UFKEnZf2kt5F07Kp1a','7ya3wFqG9X35S7L7XSrE2i'],
  album:"Men's Talk About Love新歌+1992~2005精選",duration_ms:261880}};
const kevinSong={id:116513,name:'你那么爱她',artists:[{id:3716,name:'林隆璇'},{id:3705,name:'李圣杰'}],
  album:{name:"Men's Talk About Love"},duration:261880};
const kevinProfiles={3716:{id:3716,name:'林隆璇',alias:['Kevin Lin']},3705:{id:3705,name:'李圣杰',alias:['Sam Lee','李杰']}};

for(const native of [false,true])test(`reported duet selects its album and retains request/source identity through library reopen (${native?'native':'catalog'})`,async t=>{
  const request=structuredClone(kevinRecording);
  if(native)Object.assign(request.metadata,{observation:'app_remote',artists_complete:false,artists:['Kevin Lin']});
  if(native)delete request.metadata.artist_ids;
  const {db,store}=await libraryDB();t.after(()=>db.close());
  const other={...kevinSong,id:114604,artists:[...kevinSong.artists].reverse(),album:{name:'关于你的歌'}};
  const {api}=fixture({song:kevinSong,songs:[other,kevinSong],performerProfiles:kevinProfiles,lyricPayload:qianLiLyrics});
  const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],logger:{info(){},error(){}},
    resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
    resolveCatalogAliasesFn:()=>assert.fail('Spotify must not use Apple aliases')});
  const handler=createSongLibraryHandler({store,loadLyrics:lyricLoader(service),
    authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
  const call=async refresh=>{
    const res=createMockRes();await handler(createMockReq({body:{action:'lyrics',recording:request,...(refresh?{refresh:true}:{})},
      headers:{authorization:'Bearer lyrica_s_fixture'}}),res);return res;
  };
  const first=await call(true);assert.equal(first.statusCode,200);
  const doc=first.body.document,response=doc.response;
  assert.equal(response.song.id,116513);
  assert.equal(response.song.album,kevinSong.album.name);
  assert.equal(response.song.artist.original,'林隆璇 & 李圣杰');
  assert.deepEqual(response.lines.map(l=>l.timestamp),[12,18]);
  assert.ok(response.lines.every(l=>l.vocalTiming?.segments.length===2));
  const reopened=await call(false);assert.equal(reopened.statusCode,200);
  assert.equal(reopened.body.document.id,doc.id);
  assert.deepEqual(reopened.body.document.response.lines,response.lines);
  verifySpotifyBinding(reopened.body.document.recordingBinding,request,sourceCapsule(response),SELECTION_REVISION,response,{durable:true});
  assert.equal(Number((await store.usage()).jobs),0);
});

test('automatic artist identity admits the exact duet through search and fresh source-ID lookup without a registry',async()=>{
  const {api,calls}=qianLiFixture(),target=identityTarget(qianLiRecording,resolverFor(qianLiRecording,qianLiSong,qianLiProfiles));
  const song=await api.searchSong(target.artist,target.title,target);
  assert.equal(song.id,185880);
  assert.deepEqual(recoveredArtistNames(song,target),['Jay Chou','Fei Yu-ching']);
  assert.equal(song.artist,'周杰伦 & 费玉清');
  const {api:fresh,fetchFn}=qianLiFixture(),source=await fresh.getRecording(185880,{...target,fetchFn});
  assert.deepEqual(recoveredArtistNames(source.song,target),['Jay Chou','Fei Yu-ching']);
  assert.ok(source.lyrics.lines.every(line=>line.vocalTiming));
  assert.equal(calls.filter(u=>u.pathname==='/artist/detail').length,2);
});

test('automatic artist aliases require fresh profile corroboration without weakening recording checks',async()=>{
  const target=identityTarget(qianLiRecording,resolverFor(qianLiRecording,qianLiSong,qianLiProfiles));
  for(const options of [
    {changeProfile:p=>p.id===2747?{...p,id:999}:p},
    {changeProfile:p=>p.id===2747?{...p,name:'Other Singer'}:p},
    {changeProfile:p=>p.id===2747?{...p,alias:['Other Singer']}:p},
    {song:{...qianLiSong,artists:[qianLiSong.artists[0],{id:999,name:'费玉清'}]},
      performerProfiles:{...qianLiProfiles,999:qianLiProfiles[2747]}},
    {song:{...qianLiSong,name:'千里之外 (Live)'}},
    {song:{...qianLiSong,duration:260000}},
    {song:{...qianLiSong,artists:[qianLiSong.artists[0]]}}
  ]) {
    const {api}=qianLiFixture(options);
    await assert.rejects(()=>api.searchSong(target.artist,target.title,target),{code:'recording_mismatch'});
  }
  const {api}=qianLiFixture();
  await assert.rejects(()=>api.searchSong(target.artist,target.title,{...target,creditedArtistNames:['Chou Jay','Fei Yu-ching']}),
    {code:'recording_mismatch'});
});

test('the reported Spotify duet keeps NetEase measured timing through acquisition, save and reopen',async t=>{
  const {db,store}=await libraryDB();t.after(()=>db.close());
  const {api}=qianLiFixture();
  const service=createMusicRomanizeService({resolveArtistDiscoveryFn:async()=>null,redis:null,getAvailableAPIsFn:()=>[api],logger:{info(){},error(){}},
    resolveArtistIdentitiesFn:resolverFor(qianLiRecording,qianLiSong,qianLiProfiles),
    resolveCatalogAliasesFn:()=>assert.fail('Spotify must not use Apple aliases')});
  const handler=createSongLibraryHandler({store,loadLyrics:lyricLoader(service),
    authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
  const call=async body=>{
    const res=createMockRes();await handler(createMockReq({body,headers:{authorization:'Bearer lyrica_s_fixture'}}),res);return res;
  };
  const first=await call({action:'lyrics',recording:qianLiRecording,refresh:true});
  assert.equal(first.statusCode,200);
  const doc=first.body.document,response=doc.response;
  assert.equal(response.song.id,185880);
  assert.equal(response.quality.synced,true);
  assert.deepEqual(response.lines.map(l=>l.timestamp),[12,18]);
  assert.ok(response.lines.every(l=>l.vocalTiming?.segments.length===2));
  assert.equal(doc.recordingBinding.source.provider,'netease');
  const reopened=await call({action:'lyrics',recording:qianLiRecording});
  assert.equal(reopened.statusCode,200);
  assert.equal(reopened.body.document.id,doc.id);
  assert.deepEqual(reopened.body.document.response.lines,response.lines);
  verifySpotifyBinding(reopened.body.document.recordingBinding,qianLiRecording,sourceCapsule(response),SELECTION_REVISION,response,{durable:true});
  assert.equal(Number((await store.usage()).jobs),0);
});

test('provider localization cannot drop or invent a contributor or accept wrong metadata',async()=>{
  for(const options of [
    {changeProfile:p=>({...p,id:999})},
    {changeProfile:p=>({...p,alias:['Other Artist']})},
    {changeProfile:p=>({...p,alias:['Eason Chan','Faye Wong']})},
    {song:{...raw,artists:[raw.artists[0]]}},
    {song:{...raw,artists:[...raw.artists,{id:999,name:'Guest'}]}},
    {song:{...raw,duration:240000}},
    {song:{...raw,name:raw.name+' (Live)'}},
    {song:{...raw,album:{name:'Stranger Under My Skin (Live)'}}}
  ]) {
    const {api}=fixture(options),{artist,title,...context}=spotifySearchRequest(recording);
    await assert.rejects(()=>api.searchSong(artist,title,context),{code:'recording_mismatch'});
  }
  for(const artists of [['Eason Chan'],['Eason Chan','Faye Wong','Guest'],['Eason Chan','Eason Chan']]) {
    const {api}=fixture(),{artist,title,...context}=spotifySearchRequest({...recording,metadata:{...recording.metadata,artists}});
    await assert.rejects(()=>api.searchSong(artist,title,context),{code:'recording_mismatch'});
  }
});

test('a provider-ID-bound Latin artist alias permits its unaccented catalog spelling only',async()=>{
 const target={...spotifySearchRequest(recording),artist:'Rene Liu',creditedArtistNames:['Rene Liu'],title:'後來',album:'我等你',duration:341.4};
 const song={id:254574,name:'后来',artists:[{id:8326,name:'刘若英'}],album:{name:'我等你'},duration:341400};
 for(const [alias,accepted] of [['René Liu',true],['Other Singer',false],['Ренé Liu',false]]) {
  const {api}=fixture({song,changeProfile:()=>({id:8326,name:'刘若英',alias:[alias]})});
  if(accepted)assert.equal((await api.searchSong(target.artist,target.title,target)).id,song.id);
  else await assert.rejects(()=>api.searchSong(target.artist,target.title,target),{code:'recording_mismatch'});
 }
 const {api}=fixture({song:{...song,name:'Café'},changeProfile:()=>({id:8326,name:'刘若英',alias:['René Liu']})});
 await assert.rejects(()=>api.searchSong(target.artist,'Cafe',{...target,title:'Cafe'}),{code:'recording_mismatch'});
});

test('localized Spotify acquisition remains independent through fallback, durable document and wire binding',async()=>{
  const {api}=fixture();
  const service=createMusicRomanizeService({resolveArtistDiscoveryFn:async()=>null,redis:null,getAvailableAPIsFn:()=>[api],logger:{info(){},error(){}},
    resolveCatalogAliasesFn:()=>assert.fail('No Apple catalog lookup'),lookupReviewedRecordingFn:()=>assert.fail('No Apple reviewed recording')});
  const res=createMockRes();await service(createMockReq({body:{recording}}),res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.quality.synced,true);
  assert.equal(res.body.song.artist.original,'陈奕迅 & 王菲');
  assert.equal(res.body.metadata.catalog_resolution,undefined);
  assert.equal(res.body.metadata.recording_match,undefined);
  assert.equal(res.body.recordingBinding.match.spotifyCatalogVerified,false);
  const response=await lyricLoader(service)(recording),doc=makeDocument(recording,response,SELECTION_REVISION);
  const wire=publicDocument(doc,recording);
  assert.equal(wire.recordingBinding.documentID,doc.id);
  assert.equal(wire.sourceCapsule,undefined);
  assert.equal(doc.modelContext.artist,'陈奕迅 & 王菲');
  assert.deepEqual(doc.requestEvidence.candidate.creditedArtistNames,recording.metadata.artists);
  verifySpotifyBinding(wire.recordingBinding,recording,sourceCapsule(wire.response),SELECTION_REVISION,wire.response,{durable:true});
});

test('ambiguous NetEase timing can discover native artist names but only LRCLIB supplies the accepted text and timing',async()=>{
  const {api:netease}=fixture({songs:[raw,{...raw,id:2716607408}],
    lyricForID:id=>`[00:${id==='64317'?'12':'14'}]一起听这首歌\n[00:18]慢慢唱给你听`});
  const lrcRecord={id:35270900,trackName:'因为爱情',artistName:'陈奕迅、王菲',albumName:raw.album.name,duration:217,
    syncedLyrics:'[00:15]这是另一个来源\n[00:24]保留自己的时间'};
  const lrc=new LRCAPI(),search=lrc.searchSong.bind(lrc),queries=[];
  lrc.searchSong=(artist,title,context)=>{
    assert.equal(context.onVerifiedArtistCredits,undefined);
    queries.push(context.creditedArtistNames);
    return search(artist,title,{...context,fetchFn:async url=>new Response(JSON.stringify(
      new URL(url).pathname==='/api/get'?lrcRecord:[lrcRecord]))});
  };
  const service=createMusicRomanizeService({resolveArtistDiscoveryFn:async()=>null,redis:null,getAvailableAPIsFn:()=>[netease,lrc],hedgeDelayMs:0,logger:{info(){},error(){}},
    resolveCatalogAliasesFn:()=>assert.fail('No Apple catalog lookup')});
  const res=createMockRes();await service(createMockReq({body:{recording}}),res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.metadata.source,'LRCAPI');
  assert.equal(res.body.song.id,35270900);
  assert.equal(res.body.song.artist.original,lrcRecord.artistName);
  assert.deepEqual(res.body.lines.map(l=>[l.original,l.timestamp]),[['这是另一个来源',15],['保留自己的时间',24]]);
  assert.deepEqual(queries,[['Eason Chan','Faye Wong'],['陈奕迅','王菲']]);
  const doc=makeDocument(recording,res.body,SELECTION_REVISION);
  assert.equal(doc.modelContext.artist,lrcRecord.artistName);
  assert.equal(doc.sourceCapsule.provider,'lrclib');
  assert.deepEqual(doc.requestEvidence.candidate.creditedArtistNames,recording.metadata.artists);
  const hit=createMockRes();await service(createMockReq({body:{recording}}),hit);
  assert.equal(hit.statusCode,200);assert.equal(queries.length,2);
});

test('authenticated library route stores and reopens localized Spotify lyrics under the original request',async t=>{
  const {db,store}=await libraryDB();t.after(()=>db.close());
  const {api}=fixture();
  const acquisition=createMusicRomanizeService({resolveArtistDiscoveryFn:async()=>null,redis:null,getAvailableAPIsFn:()=>[api],logger:{info(){},error(){}}});
  const handler=createSongLibraryHandler({store,loadLyrics:lyricLoader(acquisition),
    authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
  const call=async(body)=>{
    const res=createMockRes();await handler(createMockReq({body,headers:{authorization:'Bearer lyrica_s_fixture'}}),res);return res;
  };
  const first=await call({action:'lyrics',recording,refresh:true});
  assert.equal(first.statusCode,200);assert.equal(first.body.state,'ready');
  assert.equal(first.body.document.response.quality.synced,true);
  assert.equal(first.body.document.response.song.artist.original,'陈奕迅 & 王菲');
  const reopened=await call({action:'lyrics',recording});
  assert.equal(reopened.statusCode,200);assert.equal(reopened.body.document.id,first.body.document.id);
  assert.equal(reopened.body.document.recordingBinding.documentID,first.body.document.id);
  assert.equal(reopened.body.document.recordingBinding.requestHash,first.body.document.recordingBinding.requestHash);
  const wrong=await call({action:'lyrics',recording:{...recording,metadata:{...recording.metadata,artists:['Eason Chan','Guest']}}});
  assert.equal(wrong.statusCode,409);assert.equal(wrong.body.code,'recording_mismatch');
  assert.equal(Number((await store.usage()).jobs),0);
});

// Fresh catalog metadata matches the original Spotify album and millisecond
// duration. NetEase lists Tom Chang but omits Spotify's Zhang Yu Sheng label.
const zhangRecording={version:3,provider:'spotify',item_id:'1123456789ABCDEFGHIJKL',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
 title:'天天想你',artists:['Zhang Yu Sheng'],artist_ids:['3LefT7hR0PJgShJNQoPns5'],album:'天天想你',duration_ms:252866}};
const zhangSong={id:188177,name:'天天想你',artists:[{id:6459,name:'张雨生'}],album:{name:'天天想你'},duration:252866};
const zhangProfile={6459:{id:6459,name:'张雨生',alias:['Tom Chang','小宝']}};

test('NetEase verifies artist identity while its mismatched-credit profile is loading',async()=>{
 const {api}=fixture({song:zhangSong,performerProfiles:zhangProfile,lyricPayload:qianLiLyrics});
 let releaseProfile,identityStarted=false;
 const profile=api.namesForArtist.bind(api),gate=new Promise(resolve=>{releaseProfile=resolve;});
 api.namesForArtist=async(...args)=>{await gate;assert.equal(identityStarted,true);return profile(...args);};
 const resolve=resolverFor(zhangRecording,zhangSong,zhangProfile);
 const target=identityTarget(zhangRecording,async(...args)=>{identityStarted=true;releaseProfile();return resolve(...args);});
 const {artist,title,...context}=target;
 const song=await api.searchSong(artist,title,context);
 assert.equal(song.id,zhangSong.id);assert.ok(song.artistAliasEvidence);
});

const ameiRecording={version:3,provider:'spotify',item_id:'2123456789ABCDEFGHIJKL',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
 title:'聽海',artists:['A-Mei Chang'],artist_ids:['6noxsCszBEEK04kCehugOp'],album:'BAD BOY',duration_ms:318333}};
const ameiSong={id:327584,name:'听海',artists:[{id:10559,name:'张惠妹'}],album:{name:'BAD BOY'},duration:318626};
const ameiProfile={10559:{id:10559,name:'张惠妹',alias:['aMEI','阿妹','阿密特']}};
// Default-mode App Remote reports the one observed credit and its artist ID.
const appRemoteRecording=r=>({...r,metadata:{...r.metadata,observation:'app_remote',artists_complete:false}});
for(const [label,recording,song,profiles] of [
 ['Zhang Yu Sheng',zhangRecording,zhangSong,zhangProfile],
 ['A-Mei Chang',ameiRecording,ameiSong,ameiProfile],
 ['Zhang Yu Sheng (App Remote)',appRemoteRecording(zhangRecording),zhangSong,zhangProfile],
 // Spotify 5WD10VSuBAm2YxnaiqQ3eA: NetEase's profile lists aMEI, not the
 // observed A-Mei Chang, so only the identity admits its measured sheet.
 ['A-Mei Chang (App Remote)',appRemoteRecording(ameiRecording),ameiSong,ameiProfile],
]) {
 const identityFixture=options=>fixture({song,performerProfiles:profiles,lyricPayload:qianLiLyrics,...options});
 test(`${label}: automatic identity admits the exact album through search and fresh source-ID lookup`,async()=>{
  const target=identityTarget(recording,resolverFor(recording,song,profiles)),f=identityFixture();
  const found=await f.api.searchSong(target.artist,target.title,target);
  assert.equal(found.id,song.id);assert.equal(found.artist,song.artists[0].name);assert.deepEqual(recoveredArtistNames(found,target),recording.metadata.artists);
  const fresh=identityFixture(),read=fresh.api.getRecording(song.id,{...target,fetchFn:fresh.fetchFn});
  // An exact-ID read cannot show that no ordinary row exists, so an App
  // Remote credit's identity admits a row only after searching.
  if(!recording.metadata.artists_complete)return await assert.rejects(read,{code:'recording_mismatch'});
  const result=await read;
  assert.deepEqual(recoveredArtistNames(result.song,target),recording.metadata.artists);assert.ok(result.lyrics.lines.every(l=>l.vocalTiming));
 });
 test(`${label}: changed profile anchors, provider IDs and recording versions remain refused`,async()=>{
  const target=identityTarget(recording,resolverFor(recording,song,profiles)),profile=profiles[song.artists[0].id];
  for(const options of [
   {changeProfile:p=>({...p,id:999})},{changeProfile:p=>({...p,name:'Another Singer'})},
   {changeProfile:p=>({...p,alias:['Another Alias']})},
   {song:{...song,name:song.name+' (Live)'}},{song:{...song,duration:song.duration+10000}},
   {song:{...song,artists:[{id:999,name:song.artists[0].name}]},performerProfiles:{999:profile}},
  ]) {
   const f=identityFixture(options);await assert.rejects(()=>f.api.searchSong(target.artist,target.title,target),{code:'recording_mismatch'});
  }
 });
 test(`${label}: measured cues survive actual library acquisition and reopen`,async t=>{
  const {db,store}=await libraryDB();t.after(()=>db.close());const {api}=identityFixture();
  const acquisition=createMusicRomanizeService({resolveArtistDiscoveryFn:async()=>null,redis:null,getAvailableAPIsFn:()=>[api],resolveArtistIdentitiesFn:resolverFor(recording,song,profiles),logger:{info(){},error(){}}});
  const handler=createSongLibraryHandler({store,loadLyrics:lyricLoader(acquisition),
   authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
  const call=async body=>{const req=createMockReq({body,headers:{authorization:'Bearer lyrica_s_fixture'}}),res=createMockRes();await handler(req,res);return res;};
  const first=await call({action:'lyrics',recording,refresh:true});assert.equal(first.statusCode,200);const doc=first.body.document;
  assert.equal(doc.recordingBinding.source.provider,'netease');assert.equal(doc.recordingBinding.source.itemID,String(song.id));
  assert.ok(doc.response.lines.every(l=>l.vocalTiming?.segments.length===2));
  const reopened=await call({action:'lyrics',recording});assert.equal(reopened.statusCode,200);assert.equal(reopened.body.document.id,doc.id);
  assert.deepEqual(reopened.body.document.response.lines,doc.response.lines);
  verifySpotifyBinding(reopened.body.document.recordingBinding,recording,sourceCapsule(doc.response),SELECTION_REVISION,doc.response,{durable:true});
  assert.equal(Number((await store.usage()).jobs),0);
 });
}

test('cached external aliases cannot authorize another catalog artist ID or a names-only request',async()=>{
 const {api}=fixture({song:zhangSong,performerProfiles:zhangProfile,lyricPayload:qianLiLyrics});
 let lookups=0;const resolve=resolverFor(zhangRecording,zhangSong,zhangProfile);
 const fallback=new LRCAPI();fallback.searchSong=async(artist,title,c)=>({id:900,artist,title,album:c.album,duration:c.duration,source:'lrclib',creditedArtistNames:c.creditedArtistNames});
 fallback.getLyrics=async()=>({source:'lrclib',songId:900,lines:[{text:'一起听',timestamp:12},{text:'慢慢唱',timestamp:18}]});
 const service=createMusicRomanizeService({resolveArtistDiscoveryFn:async()=>null,redis:null,getAvailableAPIsFn:()=>[api,fallback],resolveArtistIdentitiesFn:async(...args)=>{lookups++;return resolve(...args);},logger:{info(){},error(){}}});
 const call=async recording=>{const res=createMockRes();await service(createMockReq({body:{recording,options:{lyric_sources_version:2}}}),res);assert.equal(res.statusCode,200);return res.body;};
 const first=await call(zhangRecording);assert.ok(first.lines.every(l=>l.vocalTiming));assert.ok(lookups>0);
 const different={...zhangRecording,metadata:{...zhangRecording.metadata,artist_ids:['6noxsCszBEEK04kCehugOp']}};
 const wrong=await call(different);assert.equal(wrong.metadata.source,'LRCAPI');assert.ok(wrong.lines.every(l=>!l.vocalTiming));
 assert.notEqual(wrong.recordingBinding.requestHash,first.recordingBinding.requestHash);
 const calls=lookups,{artist_ids,...metadata}=zhangRecording.metadata;
 const missing=await call({...zhangRecording,metadata});assert.equal(missing.metadata.source,'LRCAPI');assert.equal(lookups,calls);
 assert.ok((await call(zhangRecording)).lines.every(l=>l.vocalTiming),'correct identity remains cached independently');
});
test('an unavailable identity resolver preserves readable fallback and cannot downgrade an existing measured library document',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());let available=true;
 const {api}=fixture({song:zhangSong,performerProfiles:zhangProfile,lyricPayload:qianLiLyrics}),resolve=resolverFor(zhangRecording,zhangSong,zhangProfile);
 const fallback=new LRCAPI();fallback.searchSong=async(artist,title,c)=>({id:900,artist,title,album:c.album,duration:c.duration,source:'lrclib',creditedArtistNames:c.creditedArtistNames});
 fallback.getLyrics=async()=>({source:'lrclib',songId:900,lines:[{text:'一起听',timestamp:12},{text:'慢慢唱',timestamp:18}]});
 const acquisition=createMusicRomanizeService({resolveArtistDiscoveryFn:async()=>null,redis:null,getAvailableAPIsFn:()=>[api,fallback],resolveArtistIdentitiesFn:async(...args)=>available?resolve(...args):[],logger:{info(){},error(){}}});
 const handler=createSongLibraryHandler({store,loadLyrics:lyricLoader(acquisition),authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
 const call=async()=>{const res=createMockRes();await handler(createMockReq({body:{action:'lyrics',recording:zhangRecording,refresh:true},headers:{authorization:'Bearer lyrica_s_fixture'}}),res);assert.equal(res.statusCode,200);return res.body.document;};
 const first=await call();assert.ok(first.response.lines.every(l=>l.vocalTiming));available=false;
 const retained=await call();assert.equal(retained.id,first.id);assert.deepEqual(retained.response.lines,first.response.lines);
});

test('an App Remote artist ID admits a sole NetEase performer only through its verified identity',async()=>{
  const solo={...raw,artists:[raw.artists[0]]},easonID='2QcZxAgcs2I1q7CtCkl6MI';
  const appRemote=ids=>spotifySearchRequest({...recording,metadata:{...recording.metadata,observation:'app_remote',artists_complete:false,artists:['Eason Chan'],...(ids?{artist_ids:ids}:{})}});
  const identityRecording={...recording,metadata:{...recording.metadata,artists:['Eason Chan'],artist_ids:[easonID]}};
  const resolve=resolverFor(identityRecording,solo,{2116:{...profiles[2116],alias:['Eason Chan','小陈']}});
  const run=async(target,options={},identities=resolve)=>{
    const {api}=fixture({song:solo,...options});let reads=0;
    try {
      const song=await api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:async({signal}={})=>{reads++;return identities(target.creditedArtistIDs,{signal});}});
      return {result:song.id,evidence:song.artistAliasEvidence?.policy??null,names:recoveredArtistNames(song,target)??song.creditedArtistNames,reads};
    }catch(error){return {result:error.code,reads};}
  };
  // A profile alias still decides, without reading the identity.
  assert.deepEqual(await run(appRemote([easonID])),{result:raw.id,evidence:null,names:['Eason Chan'],reads:0});
  assert.deepEqual(await run(appRemote(null)),{result:raw.id,evidence:null,names:['Eason Chan'],reads:0});
  // Without a profile alias, the observed ID's corroborated identity admits it.
  const unaliased={changeProfile:p=>({...p,alias:['小陈']})};
  assert.deepEqual(await run(appRemote([easonID]),unaliased),{result:raw.id,evidence:'artist-id-alias-recovery-1',names:['Eason Chan'],reads:1});
  assert.equal((await run(appRemote(null),unaliased)).result,'recording_mismatch');
  for(const [options,identities] of [
    [unaliased,async()=>[]],
    // A sole homonym (the canonical name alone) does not corroborate.
    [{changeProfile:p=>({...p,alias:[]})},resolve],
    // Another album, a live version and a duration outside the bound stay refused.
    [{...unaliased,song:{...solo,album:{name:'Another Album'}}},resolve],
    [{...unaliased,song:{...solo,name:solo.name+' (Live)'}},resolve],
    [{...unaliased,song:{...solo,duration:solo.duration+10000}},resolve],
  ]) assert.equal((await run(appRemote([easonID]),options,identities)).result,'recording_mismatch');
  // NetEase identity evidence keeps the equal count: a duet is not assigned.
  assert.deepEqual(await run(appRemote([easonID]),{song:raw,changeProfile:p=>({...p,alias:p.id===2116?['小陈']:p.alias})}),{result:'recording_mismatch',reads:0});
  // The identity is a last resort: a row admitted the ordinary way on the
  // deeper page wins over a first-page identity contender, and an ordinary
  // row on the same page never waits for a stalled identity read.
  const credited={...raw,id:99,artists:[{id:3000,name:'Eason Chan'},raw.artists[1]]},direct={...solo,id:98,artists:[{id:3000,name:'Eason Chan'}]};
  const stalled=()=>new Promise(()=>{}),within=work=>Promise.race([work,new Promise(resolve=>setTimeout(resolve,2000,'stalled'))]);
  assert.deepEqual(await within(run(appRemote([easonID]),{...unaliased,songsFor:u=>u.searchParams.get('limit')==='30'?[solo]:[solo,credited]},stalled)),
    {result:99,evidence:null,names:['Eason Chan','王菲'],reads:1});
  assert.equal((await within(run(appRemote([easonID]),{...unaliased,songs:[solo,direct]},stalled))).result,98);
  assert.deepEqual(await run(appRemote([easonID]),{...unaliased,songsFor:u=>u.searchParams.get('limit')==='30'?[solo]:[solo,credited]}),
    {result:99,evidence:null,names:['Eason Chan','王菲'],reads:1});
  // Ordinary selection's vetoes stand: a tie it withheld, or a plausible row
  // whose performer profile the three-profile budget left unread.
  const twin=id=>({...solo,id,artists:[{id:3000,name:'Eason Chan'}]});
  const conflicting={...unaliased,songs:[solo,twin(97),twin(96)],lyricForID:id=>id==='64317'?'[00:12]一起听':`[00:12]第${id}版\n[00:18]另一句`};
  const {api:tied}=fixture(conflicting),tieTarget=appRemote([easonID]);
  const tieError=await tied.searchSong(tieTarget.artist,tieTarget.title,{...tieTarget,resolveArtistIdentities:({signal}={})=>resolve(tieTarget.creditedArtistIDs,{signal})}).catch(error=>error);
  assert.equal(tieError.reason,'duplicate_candidates');
  // Rows the ordinary rule admits but cannot tell apart on other albums also
  // leave the contender unused (withheld as duplicate_candidates; the
  // admitted-row veto covers the same rows).
  const elsewhere=id=>({...twin(id),album:{name:'Another Album '+id}});
  assert.equal((await run(appRemote([easonID]),{...unaliased,songs:[solo,elsewhere(97),elsewhere(98)],lyricForID:id=>id==='64317'?'[00:12]一起听':`[00:12]第${id}版\n[00:18]另一句`})).result,'recording_mismatch');
  // Tied contenders fail.
  assert.equal((await run(appRemote([easonID]),{...unaliased,songs:[solo,{...solo,id:64318}]})).result,'recording_mismatch');
  const others=[4001,4002,4003].map(id=>({...solo,id,artists:[{id,name:'Singer '+id}]}));
  const otherProfiles=Object.fromEntries(others.map(row=>[row.artists[0].id,{id:row.artists[0].id,name:row.artists[0].name,alias:[]}]));
  assert.equal((await run(appRemote([easonID]),{...unaliased,songs:[solo,...others],performerProfiles:{...profiles,...otherProfiles}})).result,'recording_mismatch');
  // A competing performer's failed profile read is no answer: the deeper
  // page's duet keeps the identity unused while its profile is unavailable.
  const duet={...raw,id:64318},duetProfiles={...profiles,2116:{...profiles[2116],alias:['小陈']},9621:{...profiles[9621],alias:['Eason Chan']}};
  const pages=u=>u.searchParams.get('limit')==='30'?[solo]:[solo,duet];
  assert.equal((await run(appRemote([easonID]),{performerProfiles:duetProfiles,songsFor:pages})).result,64318);
  const {api:outage}=fixture({song:solo,performerProfiles:duetProfiles,songsFor:pages,unavailableProfiles:['9621']}),outageTarget=appRemote([easonID]);
  const outageResult=await outage.searchSong(outageTarget.artist,outageTarget.title,{...outageTarget,resolveArtistIdentities:({signal}={})=>resolve(outageTarget.creditedArtistIDs,{signal})}).catch(error=>error);
  assert.equal(outageResult.code,'recording_mismatch');
  // A row with more than three performers takes no profile read in ordinary
  // selection, so it vetoes nothing.
  const quartet={...solo,id:94,artists:[6001,6002,6003,6004].map(id=>({id,name:'Member '+id}))};
  assert.deepEqual(await run(appRemote([easonID]),{...unaliased,songs:[solo,quartet]}),{result:raw.id,evidence:'artist-id-alias-recovery-1',names:['Eason Chan'],reads:1});
  // The veto compares performers with the structured credit, not its split
  // display name: an unread `Harbor` row still vetoes a `Harbor & Glass` request.
  const harborRecording={...recording,metadata:{...recording.metadata,observation:'app_remote',artists_complete:false,artists:['Harbor & Glass'],artist_ids:[easonID]}};
  const harborTarget=spotifySearchRequest(harborRecording);
  const harborResolve=resolverFor({...harborRecording,metadata:{...harborRecording.metadata}},solo,{2116:{...profiles[2116],alias:['Harbor & Glass','小陈']}});
  const fillers=[4101,4102].map(id=>({...solo,id,artists:[{id,name:'Singer '+id}]})),harbor={...solo,id:93,artists:[{id:5001,name:'Harbor'}]};
  const harborProfiles={...profiles,...Object.fromEntries([...fillers.map(row=>row.artists[0]),{id:5001,name:'Harbor'}].map(p=>[p.id,{id:p.id,name:p.name,alias:p.id===5001?['Harbor & Glass']:[]}]))};
  const {api:harborAPI}=fixture({song:solo,...unaliased,performerProfiles:harborProfiles,songsFor:u=>u.searchParams.get('limit')==='30'?[solo,...fillers]:[solo,...fillers,harbor]});
  const harborResult=await harborAPI.searchSong(harborTarget.artist,harborTarget.title,{...harborTarget,resolveArtistIdentities:({signal}={})=>harborResolve(harborTarget.creditedArtistIDs,{signal})}).catch(error=>error);
  assert.equal(harborResult.code,'recording_mismatch');
  // A row the identity cannot admit (another album, or a request without
  // one) starts no identity read.
  assert.deepEqual(await run(appRemote([easonID]),{...unaliased,song:{...solo,album:{name:'Another Album'}}}),{result:'recording_mismatch',reads:0});
  const {album:_,...unalbumed}=recording.metadata;
  const noAlbum=spotifySearchRequest({...recording,metadata:{...unalbumed,observation:'app_remote',artists_complete:false,artists:['Eason Chan'],artist_ids:[easonID]}});
  assert.deepEqual(await run(noAlbum,unaliased),{result:'recording_mismatch',reads:0});
  // Every admitted edition reaches the measured-edition check: a line-timed
  // closest row recovers a same-performer duplicate's measured sheet.
  const closest={...solo,duration:recording.metadata.duration_ms},measured={...closest,id:95,duration:closest.duration+300};
  const {api:editions}=fixture({song:closest,songs:[closest,measured],...unaliased,
    lyricPayload:id=>id==='95'?qianLiLyrics:{code:200,lrc:qianLiLyrics.lrc}}),editionTarget=appRemote([easonID]);
  const edition=await editions.searchSong(editionTarget.artist,editionTarget.title,{...editionTarget,resolveArtistIdentities:({signal}={})=>resolve(editionTarget.creditedArtistIDs,{signal})});
  assert.equal(edition.id,measured.id);assert.ok(edition.lyricsData.timingSource);assert.ok(edition.artistAliasEvidence);
  // A stalled identity read ends before the provider deadline as a mismatch.
  const {api}=fixture({song:solo,...unaliased}),target=appRemote([easonID]),started=Date.now();
  await assert.rejects(api.searchSong(target.artist,target.title,{...target,providerDeadlineAtMS:Date.now()+600,resolveArtistIdentities:stalled}),{code:'recording_mismatch'});
  assert.ok(Date.now()-started<600);
  // Identity admission reports no verified credits, which would otherwise
  // replace the native-name discovery continuation with a NetEase-less retry.
  const reported=[],{api:quiet}=fixture({song:solo,...unaliased});
  const admitted=await quiet.searchSong(target.artist,target.title,{...target,onVerifiedArtistCredits:value=>reported.push(value),resolveArtistIdentities:({signal}={})=>resolve(target.creditedArtistIDs,{signal})});
  assert.equal(admitted.artistAliasEvidence.policy,'artist-id-alias-recovery-1');assert.deepEqual(reported,[]);
  // An empty first page reaches NetEase's second query; the ID must not drop
  // the artist from it (a non-Han title, so only an ID could widen it).
  const latin=ids=>spotifySearchRequest({...recording,metadata:{...recording.metadata,title:'Invented Love Song',observation:'app_remote',artists_complete:false,artists:['Eason Chan'],...(ids?{artist_ids:ids}:{})}});
  const searches=async target=>{
    const {api,calls}=fixture({songs:[]});
    const result=await api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:async()=>[]}).catch(error=>error.code);
    return {result,queries:calls.filter(u=>u.pathname==='/search').map(u=>u.searchParams.get('keywords'))};
  };
  const withID=await searches(latin(['2QcZxAgcs2I1q7CtCkl6MI'])),withoutID=await searches(latin(null));
  assert.deepEqual(withID,withoutID);assert.equal(withID.queries.length,2);assert.ok(withID.queries.every(query=>query.includes('Eason Chan')));
});

test('a shallow row matching only through a Spotify description does not withhold NetEase\'s title-only page',async()=>{
  // Sol's round-6 probe: the first page holds another singer's row under the
  // bare title; the second query must stay title-only, as on 72b57db.
  const described={...recording,metadata:{...recording.metadata,title:'因為愛情 - 電視劇《甲》片尾曲',artist_ids:['2QcZxAgcs2I1q7CtCkl6MI','0123456789ABCDEFGHIJKL']}};
  const target=spotifySearchRequest(described),other={id:41,name:'因为爱情',artists:[{id:7,name:'Other Singer'}],album:{name:'Elsewhere'},duration:raw.duration};
  const calls=[],fetchFn=async url=>{
    const u=new URL(url);calls.push(u);
    if(u.pathname==='/artist/detail'){const id=u.searchParams.get('id');return new Response(JSON.stringify({code:200,data:{artist:profiles[id]??{id:Number(id),name:'Other Singer',alias:[]}}}));}
    if(u.pathname==='/search'){const artistQuery=u.searchParams.get('keywords').includes('Eason');return new Response(JSON.stringify({code:200,result:{songs:artistQuery?[other]:[other,raw]}}));}
    return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
  };
  const song=await new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn,resolveArtistIdentities:async()=>[]});
  const queries=calls.filter(u=>u.pathname==='/search').map(u=>u.searchParams.get('keywords'));
  assert.equal(queries.length,2);assert.ok(queries[0].includes('Eason Chan'));assert.ok(!queries[1].includes('Eason Chan'),queries[1]);
  assert.equal(song.id,raw.id);assert.equal(song.searchRecovery,'title_only_fallback');
});
test('rows plausible only through a newly read description leave the exact title its profile reads',async()=>{
  // Sol's round-8 probe: three other singers' bare rows above the exact
  // dash-title row. 72b57db read the exact row's performers and found it.
  const described={...recording,metadata:{...recording.metadata,title:'因為愛情 - 電視劇《甲》片尾曲'}};
  const target=spotifySearchRequest(described),right={...raw,id:42,name:'因為愛情 - 電視劇《甲》片尾曲'};
  const others=[41,43,44].map((id,index)=>({id,name:'因为爱情',artists:[{id:7+index,name:'Other Singer'}],album:{name:'Elsewhere'},duration:raw.duration}));
  const calls=[],fetchFn=async url=>{
    const u=new URL(url);calls.push(u);
    if(u.pathname==='/artist/detail'){const id=u.searchParams.get('id');return new Response(JSON.stringify({code:200,data:{artist:profiles[id]??{id:Number(id),name:'Other Singer',alias:[]}}}));}
    if(u.pathname==='/search')return new Response(JSON.stringify({code:200,result:{songs:[...others,right]}}));
    return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
  };
  const song=await new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn,resolveArtistIdentities:async()=>[]});
  const read=calls.filter(u=>u.pathname==='/artist/detail').map(u=>u.searchParams.get('id'));
  assert.equal(song.id,42);assert.ok(read.includes('2116')&&read.includes('9621'),read.join());
});
test('a winner among 72b57db\'s rows stands before rows plausible only through a newly read description take a profile read',async()=>{
  // Sol's round-9 probe (Custom mode, complete credit): the exact dash-title
  // row 42 is credited `Chan, Eason`. 72b57db read that one profile and
  // returned 42; the newly plausible bare rows neither take reads nor withhold it.
  const title='因為愛情 - 電視劇《甲》片尾曲',artist='Eason Chan';
  const right={id:42,name:title,artists:[{id:2116,name:'Chan, Eason'}],album:{name:'Album'},duration:218277};
  const others=[41,43,44].map((id,index)=>({id,name:'因为爱情',artists:[{id:7+index,name:`Other Singer ${index}`}],album:{name:'Album'},duration:218277}));
  const calls=[],fetchFn=async url=>{
    const u=new URL(url);calls.push(u);
    if(u.pathname==='/search')return new Response(JSON.stringify({code:200,result:{songs:[...others,right]}}));
    if(u.pathname==='/artist/detail'){const id=Number(u.searchParams.get('id'));return new Response(JSON.stringify({code:200,data:{artist:id===2116?{id,name:'Chan, Eason',alias:[]}:{id,name:`Other Singer ${id-7}`,alias:[]}}}));}
    throw new Error(`unexpected ${u.pathname}`);
  };
  const song=await new NeteaseAPI().searchSong(artist,title,{recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',creditedArtistsComplete:true,creditedArtistNames:[artist],album:'Album',duration:218.277,fetchFn});
  assert.equal(song.id,42);
  assert.deepEqual(calls.filter(u=>u.pathname==='/artist/detail').map(u=>u.searchParams.get('id')),['2116']);
  assert.equal(calls.filter(u=>u.pathname==='/search').length,1);
});
test('a winner among the rows 72b57db matched stands before a newly matched row is ranked with them',async()=>{
  // Sol's round-10 probe (Custom mode, complete credit): the exact row 42 and
  // the bare row 41, newly matched through the listed song role, share the
  // artist, album and duration. 72b57db returned 42 after one search; round 10
  // tied them, read both sheets and withheld.
  const title='因為愛情 (《甲》电视剧故事曲)',artist='Eason Chan';
  const exact={id:42,name:title,artists:[{id:2116,name:artist}],album:{name:'Album'},duration:218277};
  const bare={id:41,name:'因为爱情',artists:[{id:2116,name:artist}],album:{name:'Album'},duration:218277};
  const tied={...exact,id:43};
  const run=async songs=>{
    const calls=[],fetchFn=async url=>{
      const u=new URL(url);calls.push(u);
      if(u.pathname==='/search')return new Response(JSON.stringify({code:200,result:{songs}}));
      if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:artist,alias:[]}}}));
      const id=u.searchParams.get('id');
      return new Response(JSON.stringify({code:200,lrc:{lyric:id==='41'?'[00:12]另一首歌\n[00:18]不同的词':'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
    };
    const song=await new NeteaseAPI().searchSong(artist,title,{recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',creditedArtistsComplete:true,creditedArtistNames:[artist],album:'Album',duration:218.277,fetchFn});
    return {id:song?.id,searches:calls.filter(u=>u.pathname==='/search').length,sheets:calls.filter(u=>u.pathname.startsWith('/lyric')).map(u=>u.searchParams.get('id')).sort()};
  };
  assert.deepEqual(await run([bare,exact]),{id:42,searches:1,sheets:[]});
  // 72b57db's own tie is broken by its own sheets first.
  assert.deepEqual(await run([bare,exact,tied]),{id:42,searches:1,sheets:['42','43']});
  // Alone, the newly matched row is still found, after the second query
  // 72b57db made there too, with its sheet, read while that query ran.
  assert.deepEqual(await run([bare]),{id:41,searches:2,sheets:['41']});
});
test('72b57db\'s withholding is judged on its own rows, and a newly matched row read on the first page does not stop the second page',async()=>{
  // Neon's round-10 probe (Custom mode): Eason Chan matches NetEase's 陈奕迅
  // only through the catalog identity. 72b57db returned the exact row 50 in
  // (a) and (b) and withheld in (c).
  const title='因為愛情 - 《甲》電視劇片尾曲';
  const recording={version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',market:'US',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
    title,artists:['Eason Chan'],artist_ids:['2QcZxAgcs2I1q7CtCkl6MI'],album:'Album',duration_ms:218277}};
  const singer={id:2116,name:'陈奕迅'},singerProfiles={2116:{id:2116,name:'陈奕迅',alias:['E神']}};
  const row=(id,name,artists,duration=218277)=>({id,name,artists,album:{name:'Album'},duration});
  const run=async pages=>{
    const calls=[],fetchFn=async url=>{
      const u=new URL(url);calls.push(u);
      if(u.pathname==='/search')return new Response(JSON.stringify({code:200,result:{songs:pages[u.searchParams.get('limit')==='100'?1:0]}}));
      if(u.pathname==='/artist/detail'){const id=Number(u.searchParams.get('id'));return new Response(JSON.stringify({code:200,data:{artist:singerProfiles[id]??{id,name:`Other ${id}`,alias:[]}}}));}
      return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
    };
    const resolve=resolverFor(recording,{artists:[singer]},singerProfiles);
    const target=identityTarget(recording,resolve);
    const song=await new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn}).catch(error=>({error:error.code}));
    return {id:song.id??song.error,searches:calls.filter(u=>u.pathname==='/search').length,evidence:!!song.artistAliasEvidence};
  };
  const exact=row(50,title,[singer]),others=[7,8,9,10].map(id=>row(id,'因为爱情',[{id,name:`Other ${id}`}]));
  // (a) The first page reads the singer's newly matched bare row and two other
  // singers'; two stay unread. The second page's exact row is still read.
  assert.deepEqual(await run([[row(41,'因为爱情',[singer],217500),...others],[row(41,'因为爱情',[singer],217500),...others,exact]]),{id:50,searches:2,evidence:true});
  // (b) The singer's bare row past the three plausible rows is read through the
  // exact row's profile; the exact row still stands alone.
  const page=[exact,others[0],others[1],row(41,'因为爱情',[singer])];
  assert.deepEqual(await run([page,page]),{id:50,searches:1,evidence:true});
  // (c) An exact row by another singer stays unread: 72b57db withholds, and a
  // newly matched row credited Eason Chan directly does not lift that.
  const exactOthers=[7,8,9,10].map(id=>row(id,title,[{id,name:`Other ${id}`}])),direct=row(60,'因为爱情',[{id:3000,name:'Eason Chan'}]);
  assert.deepEqual(await run([[exact,direct,...exactOthers],[exact,direct,...exactOthers]]),{id:'recording_mismatch',searches:2,evidence:false});
});
test('an identity winner outside 72b57db\'s plausible rows stands only once every plausible row is read, on every page',async()=>{
  // Opus's round-11 probe (Custom mode, catalog identity): for 72b57db's dash
  // form the bare rows are established (72b57db's title gate strips the dash)
  // but were never plausible there. Two other singers' rows stay unread, so
  // the singer's bare row 41 is withheld, as for the bracket form, on one page
  // and across two.
  const singer={id:2116,name:'陈奕迅'},singerProfiles={2116:{id:2116,name:'陈奕迅',alias:['E神']}};
  const row=(id,artists)=>({id,name:'因为爱情',artists,album:{name:'Album'},duration:218277});
  const run=async(title,pages)=>{
    const recording={version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',market:'US',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
      title,artists:['Eason Chan'],artist_ids:['2QcZxAgcs2I1q7CtCkl6MI'],album:'Album',duration_ms:218277}};
    const fetchFn=async url=>{
      const u=new URL(url);
      if(u.pathname==='/search')return new Response(JSON.stringify({code:200,result:{songs:pages[u.searchParams.get('limit')==='100'?1:0]}}));
      if(u.pathname==='/artist/detail'){const id=Number(u.searchParams.get('id'));return new Response(JSON.stringify({code:200,data:{artist:singerProfiles[id]??{id,name:`Other ${id}`,alias:[]}}}));}
      return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
    };
    const target=identityTarget(recording,resolverFor(recording,{artists:[singer]},singerProfiles));
    return new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn}).then(song=>song?.id,error=>error.code);
  };
  const bare=row(41,[singer]),others=[7,8,9,10].map(id=>row(id,[{id,name:`Other ${id}`}]));
  for(const title of ['因为爱情 - 电视剧《甲》主题曲','因为爱情 (电视剧《甲》主题曲)']) {
    assert.equal(await run(title,[[bare,...others],[bare,...others]]),'recording_mismatch',title);
    assert.equal(await run(title,[[bare,...others.slice(0,3)],[bare,...others]]),'recording_mismatch',title);
  }
  // With every plausible row read, the identity winner stands.
  assert.equal(await run('因为爱情 - 电视剧《甲》主题曲',[[bare,others[0]],[bare,others[0]]]),41);
  // Neon's round-11 probe: withheld on the first page, the dash form's exact
  // row on the deeper page stands.
  const exact={...row(42,[singer]),name:'因为爱情 - 电视剧《甲》主题曲'};
  assert.equal(await run('因为爱情 - 电视剧《甲》主题曲',[[bare,...others],[bare,...others,exact]]),42);
});
test('a first-page winner only a newly read description matches waits for the second query',async()=>{
  // Sol's round-11 probe (Custom mode): 72b57db found the exact dash-title row
  // 42 on the 100-row page; round 11 returned the bare row 41 from the
  // 30-row page.
  const title='因為愛情 - 《甲》電視劇片尾曲',artist='Eason Chan';
  const row=(id,name)=>({id,name,artists:[{id:2116,name:artist}],album:{name:'Album'},duration:218277});
  const run=async(pages,{deepFails=false}={})=>{
    const calls=[],fetchFn=async url=>{
      const u=new URL(url);calls.push(u);
      if(u.pathname==='/search'){const deep=u.searchParams.get('limit')==='100';return new Response(JSON.stringify(deep&&deepFails?{code:503}:{code:200,result:{songs:pages[deep?1:0]}}));}
      if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:artist,alias:[]}}}));
      throw new Error(`unexpected ${u.pathname}`);
    };
    const song=await new NeteaseAPI().searchSong(artist,title,{recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',creditedArtistsComplete:true,creditedArtistNames:[artist],album:'Album',duration:218.277,fetchFn});
    return {id:song?.id,searches:calls.filter(u=>u.pathname==='/search').length};
  };
  const bare=row(41,'因为爱情'),exact=row(42,title);
  assert.deepEqual(await run([[bare],[bare,exact]]),{id:42,searches:2});
  // Without an established row on the deeper page, or when that query fails,
  // the first-page winner stands.
  assert.deepEqual(await run([[bare],[bare]]),{id:41,searches:2});
  assert.deepEqual(await run([[bare],[]],{deepFails:true}),{id:41,searches:2});
  // An established first-page winner returns at once.
  assert.deepEqual(await run([[bare,exact],[bare,exact]]),{id:42,searches:1});
});
test('the deeper page decides over a held first-page winner, and its withholding withholds',async()=>{
  // Opus's round-12 probe (Custom mode, catalog identity): the singer's bare
  // row 41 alone on the 30-row page, four other singers' exact-title rows on
  // the 100-row page, one of them unread after the three profile reads.
  // 72b57db withholds in both layouts; round 12 returned 41 when the other
  // rows were on the deeper page.
  const title='因为爱情 (《甲》电视剧故事曲)';
  const recording={version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',market:'US',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
    title,artists:['Eason Chan'],artist_ids:['2QcZxAgcs2I1q7CtCkl6MI'],album:'Album',duration_ms:218277}};
  const singer={id:2116,name:'陈奕迅'},singerProfiles={2116:{id:2116,name:'陈奕迅',alias:['E神']}};
  const row=(id,name,artists)=>({id,name,artists,album:{name:'Album'},duration:218277});
  const run=async pages=>{
    const fetchFn=async url=>{
      const u=new URL(url);
      if(u.pathname==='/search'){const page=pages[u.searchParams.get('limit')==='100'?1:0];return new Response(JSON.stringify(page==='fail'?{code:500}:{code:200,result:{songs:page}}));}
      if(u.pathname==='/artist/detail'){const id=Number(u.searchParams.get('id'));return new Response(JSON.stringify({code:200,data:{artist:singerProfiles[id]??{id,name:`Other ${id}`,alias:[]}}}));}
      return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
    };
    const target=identityTarget(recording,resolverFor(recording,{artists:[singer]},singerProfiles));
    return new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn}).then(song=>song?.id,error=>error.code);
  };
  const bare=row(41,'因为爱情',[singer]),others=[7,8,9,10].map(id=>row(id,title,[{id,name:`Other ${id}`}]));
  assert.equal(await run([[bare,...others],[bare,...others]]),'recording_mismatch');
  assert.equal(await run([[bare],[bare,...others]]),'recording_mismatch');
  // A failed deeper search keeps the first-page winner.
  assert.equal(await run([[bare],'fail']),41);
});
test('over a held first-page winner, a deeper tie withholds, exact rows are told apart by their sheets, and a stalled search keeps the winner',async()=>{
  // Sol's round-12 probes.
  const same='[00:12]一起听这首歌\n[00:18]慢慢唱给你听',different='[00:12]另一首歌\n[00:18]不同的词';
  const singer={id:2116,name:'陈奕迅'},singerProfiles={2116:{id:2116,name:'陈奕迅',alias:['E神']}};
  const row=(id,name,artists=[{id:2116,name:'Eason Chan'}])=>({id,name,artists,album:{name:'Album'},duration:218277});
  const custom={recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',creditedArtistsComplete:true,creditedArtistNames:['Eason Chan'],album:'Album',duration:218.277};
  const mock=(pages,{odd,stall=false,lyricDelay=0,broken,fail}={})=>{
    const calls=[],fetchFn=async(url,init)=>{
      const u=new URL(url);calls.push(u);
      if(u.pathname==='/search') {
        const deep=u.searchParams.get('limit')==='100';
        if(deep&&stall)return new Promise((_,reject)=>init?.signal?.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'}))));
        if(deep&&fail!=null){await new Promise(resolve=>setTimeout(resolve,fail));return new Response(JSON.stringify({code:-460}));}
        return new Response(JSON.stringify({code:200,result:{songs:pages[deep?1:0]}}));
      }
      if(u.pathname==='/artist/detail'){const id=Number(u.searchParams.get('id'));return new Response(JSON.stringify({code:200,data:{artist:singerProfiles[id]??{id,name:`Other ${id}`,alias:[]}}}));}
      if(lyricDelay)await new Promise(resolve=>setTimeout(resolve,lyricDelay));
      if(u.searchParams.get('id')===broken)throw new TypeError('sheet read failed');
      return new Response(JSON.stringify({code:200,lrc:{lyric:u.searchParams.get('id')===odd?different:same}}));
    };
    return {fetchFn,sheets:()=>calls.filter(u=>u.pathname.startsWith('/lyric')).map(u=>u.searchParams.get('id')).sort(),searches:()=>calls.filter(u=>u.pathname==='/search').length};
  };
  const result=promise=>promise.then(song=>song?.id??null,error=>error.code??error.name);
  // R1: the deeper page adds the same singer's equally ranked row with other
  // lyrics. 72b57db withholds; round 12 returned the held row.
  {
    const title='因為愛情 (《甲》电视剧故事曲)',a=row(41,'因为爱情'),b=row(43,'因为爱情'),{fetchFn,sheets}=mock([[a],[a,b]],{odd:'43'});
    assert.equal(await result(new NeteaseAPI().searchSong('Eason Chan',title,{...custom,fetchFn})),'recording_mismatch');
    assert.deepEqual(sheets(),['41','43']);
  }
  // R2: Neon's deeper-page fixture with a second exact row. The rows
  // 72b57db's title gate matched are told apart by their sheets, as there
  // (72b57db returned 41; the exact row 42 stands now); round 12 withheld.
  {
    const title='因为爱情 - 电视剧《甲》主题曲';
    const recording={version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',market:'US',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
      title,artists:['Eason Chan'],artist_ids:['2QcZxAgcs2I1q7CtCkl6MI'],album:'Album',duration_ms:218277}};
    const target=identityTarget(recording,resolverFor(recording,{artists:[singer]},singerProfiles));
    const bare=row(41,'因为爱情',[singer]),others=[7,8,9,10].map(id=>row(id,'因为爱情',[{id,name:`Other ${id}`}]));
    const {fetchFn,sheets}=mock([[bare,...others],[bare,...others,row(42,title,[singer]),row(43,title,[singer])]]);
    assert.equal(await result(new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn})),42);
    assert.deepEqual(sheets(),['41','42','43']);
  }
  // Sol's round-13 probe: the first page spends two sheets on a newly matched
  // tie (41, 44). The exact rows on the deeper page still get the reads
  // 72b57db gave them and 42 stands, as there; round 13 withheld.
  {
    const title='因為愛情 - 《甲》電視劇片尾曲';
    const recording={version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',market:'US',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
      title,artists:['Eason Chan'],artist_ids:['2QcZxAgcs2I1q7CtCkl6MI'],album:'Album',duration_ms:218277}};
    const target=identityTarget(recording,resolverFor(recording,{artists:[singer]},singerProfiles));
    const first=[row(41,'因为爱情',[singer]),row(44,'因为爱情',[singer])],others=[7,8,9,10].map(id=>row(id,'因为爱情',[{id,name:`Other ${id}`}]));
    const {fetchFn,sheets}=mock([first,[...first,row(42,title,[singer]),row(43,title,[singer]),...others]]);
    assert.equal(await result(new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn})),42);
    assert.deepEqual(sheets(),['41','42','43','44']);
  }
  // R3: a stalled deeper search. The held row comes back after the held
  // search's 2.5 s budget, with or without the provider deadline, instead of
  // the caller's 6 s timeout; the caller's cancellation still cancels.
  const title='因為愛情 - 《甲》電視劇片尾曲',bare=row(41,'因为爱情');
  const stalled=async(deadline,limit,first=[bare],lyricDelay=0)=>{
    const {fetchFn}=mock([first],{stall:true,lyricDelay}),started=Date.now();
    const id=await result(withDeadline(signal=>new NeteaseAPI().searchSong('Eason Chan',title,{...custom,fetchFn,signal,...(deadline?{providerDeadlineAtMS:Date.now()+deadline}:{})}),deadline??6000));
    return {id,quick:Date.now()-started<limit};
  };
  assert.deepEqual(await Promise.all([stalled(6000,4000),stalled(null,4000)]),[{id:41,quick:true},{id:41,quick:true}]);
  // Opus's round-13 probes: a provider deadline 1.5 s away ends the held
  // search 250 ms before it, and the held row is returned before the deadline
  // even beside a same-performer duplicate, for which `measuredRelease` would
  // read sheets (400 ms each here); round 13 timed out there.
  const duplicate={...row(53,'因为爱情'),duration:218000};
  assert.deepEqual(await Promise.all([stalled(1500,1500),stalled(1500,1500,[bare,duplicate],400)]),[{id:41,quick:true},{id:41,quick:true}]);
  // Opus's round-14 probe: the deeper search answers -460 at 1.2 s beside a
  // same-performer duplicate. The held row comes back before the 1.5 s
  // deadline with sheet reads of 400 ms (its own sheet, read beside the
  // search, is in hand; the duplicate's optional read is cut short) and of
  // 1.3 s (its sheet is still being read, so it comes back as it stands).
  {
    const failed=async lyricDelay=>{
      const {fetchFn}=mock([[bare,duplicate]],{fail:1200,lyricDelay}),started=Date.now();
      const id=await result(withDeadline(signal=>new NeteaseAPI().searchSong('Eason Chan',title,{...custom,fetchFn,signal,providerDeadlineAtMS:Date.now()+1500}),1500));
      return {id,quick:Date.now()-started<1500};
    };
    assert.deepEqual(await Promise.all([failed(400),failed(1300)]),[{id:41,quick:true},{id:41,quick:true}]);
  }
  // Neon's round-15 probe: no provider deadline, a stalled deeper search, a
  // 3.8 s sheet read and the caller's own 3.2 s budget. The held row comes
  // back at the 2.5 s cutoff with its read handed over (round 15 waited for
  // the read and ran into the caller's timeout).
  {
    const {fetchFn}=mock([[bare]],{stall:true,lyricDelay:3800}),started=Date.now();
    const id=await result(withDeadline(signal=>new NeteaseAPI().searchSong('Eason Chan',title,{...custom,fetchFn,signal}),3200));
    assert.deepEqual({id,quick:Date.now()-started<3200},{id:41,quick:true});
  }
  // Opus's and Neon's round-15 probe: the held row's sheet is explicitly empty
  // (`nolyric`) beside a same-album duplicate with a measured sheet. An empty
  // sheet is in hand, so `measuredRelease` recovers the duplicate as for any
  // winner, with the deeper page confirming or failing, with and without a
  // provider deadline (round 15 returned the empty row).
  {
    const yrc='[12000,3000](12000,1000,0)一起(13000,1000,0)听这(14000,1000,0)首歌\n[18000,3000](18000,1000,0)慢慢(19000,1000,0)唱给(20000,1000,0)你听';
    const empty=async(deep,deadline)=>{
      const pages=[[bare,duplicate],[bare,duplicate]],calls=[];
      const fetchFn=async url=>{
        const u=new URL(url);calls.push(u);
        if(u.pathname==='/search'){const d=u.searchParams.get('limit')==='100';if(d&&deep==='fail')return new Response(JSON.stringify({code:-460}));return new Response(JSON.stringify({code:200,result:{songs:pages[d?1:0]}}));}
        if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:'陈奕迅',alias:[]}}}));
        return new Response(JSON.stringify(u.searchParams.get('id')==='41'?{code:200,nolyric:true}:{code:200,yrc:{lyric:yrc},lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
      };
      const song=await new NeteaseAPI().searchSong('Eason Chan',title,{...custom,fetchFn,...(deadline?{providerDeadlineAtMS:Date.now()+deadline}:{})});
      return {id:song?.id,timed:!!song?.lyricsData?.lines?.some(line=>line.vocalTiming),sheets:calls.filter(u=>u.pathname.startsWith('/lyric')).map(u=>u.searchParams.get('id'))};
    };
    for(const deep of ['same','fail'])for(const deadline of [null,6000])
      assert.deepEqual(await empty(deep,deadline),{id:53,timed:true,sheets:['41','53']},`${deep}, deadline ${deadline}`);
  }
  // Neon's round-13 probe: with less than the 250 ms margin left, the deeper
  // search does not start.
  {
    const {fetchFn,searches}=mock([[bare]],{stall:true});
    assert.equal(await result(new NeteaseAPI().searchSong('Eason Chan',title,{...custom,fetchFn,providerDeadlineAtMS:Date.now()+200})),41);
    assert.equal(searches(),1);
  }
  // A deeper page that answers is decided as `72b57db` decides its own pages:
  // a failed sheet read in its tie-break fails the search rather than
  // returning the held row.
  {
    const {fetchFn}=mock([[bare],[bare,row(44,'因为爱情')]],{broken:'44'});
    assert.equal(await result(new NeteaseAPI().searchSong('Eason Chan',title,{...custom,fetchFn})),'TypeError');
  }
  const caller=new AbortController(),{fetchFn}=mock([[bare]],{stall:true});setTimeout(()=>caller.abort(),200);
  assert.equal(await result(new NeteaseAPI().searchSong('Eason Chan',title,{...custom,fetchFn,signal:caller.signal,providerDeadlineAtMS:Date.now()+6000})),'AbortError');
});
test('an Apple lookup gives NetEase its deadline, so a held row returns within an 800 ms provider budget when the deeper search stalls or fails',async()=>{
  // Sol's round-13 probe: Apple's searches (ordinary and speculative) passed
  // no deadline, so the held search waited its 2.5 s and the 800 ms provider
  // budget ended the lookup first. Sol's round-14 probes: a 350 ms sheet read
  // after the cutoff, and optional edition reads after a deeper search that
  // failed just before it, still ran past the budget.
  const body={artist:'Eason Chan',title:'因為愛情 (《甲》电视剧故事曲)',album:'Album',duration:218.277,catalog_id:'123'};
  const row=(id,duration=218277)=>({id,name:'因为爱情',artists:[{id:2116,name:'Eason Chan'}],album:{name:'Album'},duration});
  const run=async({speculativeDiscovery,lyricDelay=0,first=[row(41)],failAfter,deeper})=>{
    const api=new NeteaseAPI(),original=api.searchSong.bind(api),deadlines=[];
    let sheets=0;
    const fetchFn=async(url,init)=>{
      const u=new URL(url);if(u.pathname.startsWith('/lyric'))sheets++;
      if(u.pathname==='/search') {
        if(u.searchParams.get('limit')!=='100')return new Response(JSON.stringify({code:200,result:{songs:first}}));
        if(deeper){await new Promise(resolve=>setTimeout(resolve,50));return new Response(JSON.stringify({code:200,result:{songs:deeper}}));}
        if(failAfter!=null){await new Promise(resolve=>setTimeout(resolve,failAfter));return new Response(JSON.stringify({code:-460}));}
        return new Promise((_,reject)=>init?.signal?.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'}))));
      }
      if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:'Eason Chan',alias:[]}}}));
      if(lyricDelay)await new Promise(resolve=>setTimeout(resolve,lyricDelay));
      return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听\n[00:30]我们一起唱'}}));
    };
    api.searchSong=(a,t,c)=>{deadlines.push(c.providerDeadlineAtMS);return original(a,t,{...c,fetchFn});};
    api.getLyrics=(id,c)=>NeteaseAPI.prototype.getLyrics.call(api,id,{...c,fetchFn});
    const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],speculativeDiscovery,providerTimeoutMs:800,
      resolveCatalogAliasesFn:async()=>[],lookupReviewedRecordingFn:async()=>null,lookupListeningReviewedRecordingFn:async()=>null,lookupOfficialTranscriptionFn:async()=>null,
      getDefaultRomanizationSystemFn:()=>'none',logger:{info(){},error(){}}});
    const res=createMockRes(),started=Date.now();await service({method:'POST',body},res);
    return {status:res.statusCode,id:String(res.body?.song?.id),quick:Date.now()-started<800,deadlines:deadlines.length>0&&deadlines.every(Number.isFinite),sheets};
  };
  const expected={status:200,id:'41',quick:true,deadlines:true};
  for(const speculativeDiscovery of [false,true]) {
    // A stalled deeper search, with an instant and a 350 ms sheet read.
    // The held row's sheet is read once, beside the deeper search.
    for(const lyricDelay of [0,350])assert.deepEqual(await run({speculativeDiscovery,lyricDelay}),{...expected,sheets:1},`speculative ${speculativeDiscovery}, sheet ${lyricDelay} ms`);
    // A deeper search that fails 450 ms in, beside a same-performer duplicate
    // whose optional sheet read (350 ms) would end past the budget.
    const {sheets,...failed}=await run({speculativeDiscovery,lyricDelay:350,first:[row(41),row(53,218000)],failAfter:450});
    assert.deepEqual(failed,expected,`speculative ${speculativeDiscovery}, failed search`);
    // Sol's round-15 probe: a deeper search that fails 75 ms in, and a 600 ms
    // sheet read. The read still running then is handed to the lookup, which
    // adopts it (round 15 cancelled it and read the sheet again: 504).
    assert.deepEqual(await run({speculativeDiscovery,lyricDelay:600,failAfter:75}),{...expected,sheets:1},`speculative ${speculativeDiscovery}, slow sheet`);
    // Neon's round-15 probe: the deeper page confirms the held row at 50 ms
    // and its sheet read takes 550 ms. The row comes back at once and the
    // lookup adopts the read (round 15 waited for it, cancelled it and read
    // the sheet again: 504).
    assert.deepEqual(await run({speculativeDiscovery,lyricDelay:550,deeper:[row(41)]}),{...expected,sheets:1},`speculative ${speculativeDiscovery}, confirmed, slow sheet`);
  }
});
test('a Spotify lookup adopts a held NetEase row\'s sheet read under its own lyric budget',async()=>{
  // Sol's round-15 probe (Custom mode): a 1.9 s stage budget, a deeper search
  // that fails 75 ms in and a 1.8 s sheet read. The held row returns at once
  // and the lyric stage adopts the read already running (round 15 waited for
  // it in the search stage, cancelled it and read it again: about 3.5 s).
  const title='因為愛情 (《甲》电视剧故事曲)';
  let sheets=0;
  const fetchFn=async url=>{
    const u=new URL(url);
    if(u.pathname==='/search') {
      if(u.searchParams.get('limit')==='100'){await new Promise(resolve=>setTimeout(resolve,75));return new Response(JSON.stringify({code:-460}));}
      return new Response(JSON.stringify({code:200,result:{songs:[{id:41,name:'因为爱情',artists:[{id:2116,name:'Eason Chan'}],album:{name:'Album'},duration:218277}]}}));
    }
    if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:'Eason Chan',alias:[]}}}));
    sheets++;await new Promise(resolve=>setTimeout(resolve,1800));
    return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听\n[00:30]我们一起唱'}}));
  };
  const api=new NeteaseAPI(),original=api.searchSong.bind(api);
  api.searchSong=(a,t,c)=>original(a,t,{...c,fetchFn});
  api.getLyrics=(id,c)=>NeteaseAPI.prototype.getLyrics.call(api,id,{...c,fetchFn});
  const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],speculativeDiscovery:false,providerTimeoutMs:1900,
    resolveCatalogAliasesFn:async()=>[],lookupReviewedRecordingFn:async()=>null,lookupListeningReviewedRecordingFn:async()=>null,lookupOfficialTranscriptionFn:async()=>null,
    resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,getDefaultRomanizationSystemFn:()=>'none',logger:{info(){},error(){}}});
  const body={recording:{version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,title,artists:['Eason Chan'],album:'Album',duration_ms:218277}}};
  const res=createMockRes(),started=Date.now();await service({method:'POST',body},res);
  const elapsed=Date.now()-started;
  assert.equal(res.statusCode,200);
  assert.equal(String(res.body.song.id),'41');
  assert.equal(sheets,1);
  assert.ok(elapsed<2500,`${elapsed} ms`);
});
test('a held NetEase row\'s handed sheet read is the caller\'s one read: its sheet, its absence or its failure',async()=>{
  // The deeper search fails 75 ms in and the held row's sheet read takes
  // 300 ms, so the read is still running when the row comes back and is
  // handed to the caller. Its result is the caller's, as its own read's would
  // be: one request for a sheet or for NetEase's explicit absence, and the
  // read's own failure (after its legacy fallback) without another read. A
  // read nobody adopted by the provider deadline is ended and read again.
  const title='因為愛情 - 《甲》電視劇片尾曲';
  const custom={recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',creditedArtistsComplete:true,creditedArtistNames:['Eason Chan'],album:'Album',duration:218.277};
  const run=async(answer,{deadline,adoptAfter=0,sheetDelay=300}={})=>{
    const requests=[];
    const fetchFn=async(url,init)=>{
      const u=new URL(url);
      if(u.pathname==='/search') {
        if(u.searchParams.get('limit')==='100'){await new Promise(resolve=>setTimeout(resolve,75));return new Response(JSON.stringify({code:-460}));}
        return new Response(JSON.stringify({code:200,result:{songs:[{id:41,name:'因为爱情',artists:[{id:2116,name:'Eason Chan'}],album:{name:'Album'},duration:218277}]}}));
      }
      if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:'Eason Chan',alias:[]}}}));
      requests.push(u.pathname);
      await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,sheetDelay);init?.signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(Object.assign(new Error('aborted'),{name:'AbortError'}));},{once:true});});
      return answer();
    };
    const api=new NeteaseAPI();
    const song=await api.searchSong('Eason Chan',title,{...custom,fetchFn,...(deadline?{providerDeadlineAtMS:Date.now()+deadline}:{})});
    if(adoptAfter)await new Promise(resolve=>setTimeout(resolve,adoptAfter));
    const read=await api.getLyrics(song.id,{fetchFn,song}).then(lyrics=>lyrics?lyrics.lines.length:null,error=>error.message);
    return {id:song.id,read,requests};
  };
  const sheet=()=>new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
  assert.deepEqual(await run(sheet),{id:41,read:2,requests:['/lyric/new']});
  assert.deepEqual(await run(()=>new Response(JSON.stringify({code:200,nolyric:true}))),{id:41,read:null,requests:['/lyric/new']});
  assert.deepEqual(await run(()=>new Response('',{status:500})),{id:41,read:'Lyrics provider returned HTTP 500',requests:['/lyric/new','/lyric']});
  // A deadline 200 ms away: the deeper search does not start, and the read
  // handed over ends at the deadline before the caller comes for it.
  assert.deepEqual(await run(sheet,{deadline:200,adoptAfter:250}),{id:41,read:2,requests:['/lyric/new','/lyric/new']});
  // Sol's round-16 probe: the read fails at once (with its legacy fallback),
  // before the deeper search fails, and the caller comes for it after the
  // provider deadline. A settled failure is not ended by the deadline, so the
  // caller gets it without another read (round 16 read both again).
  assert.deepEqual(await run(()=>new Response('',{status:500}),{deadline:400,adoptAfter:500,sheetDelay:0}),{id:41,read:'Lyrics provider returned HTTP 500',requests:['/lyric/new','/lyric']});
});
test('a handed NetEase sheet read follows the adopting caller and waits for the optional reads',async()=>{
  // Opus's round-16 probes (`hand.mjs`): rows 41 and 53 on one album, the
  // deeper search failing at 50 ms. Each request records when it started and
  // whether it finished or was aborted; only 41's sheet is slow.
  const title='因為愛情 - 《甲》電視劇片尾曲';
  const custom={recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',creditedArtistsComplete:true,creditedArtistNames:['Eason Chan'],album:'Album',duration:218.277};
  const row=(id,duration=218277)=>({id,name:'因为爱情',artists:[{id:2116,name:'Eason Chan'}],album:{name:'Album'},duration});
  const yrc='[12000,3000](12000,1000,0)一起(13000,1000,0)听这(14000,1000,0)首歌\n[18000,3000](18000,1000,0)慢慢(19000,1000,0)唱给(20000,1000,0)你听';
  const lrc={code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}};
  const run=async({first,sheetMs,sheet=id=>id==='41'?lrc:{...lrc,yrc:{lyric:yrc}},deadline,cancelAt,signal})=>{
    const started=Date.now(),requests=[];
    const fetchFn=async(url,init)=>{
      const u=new URL(url);
      if(u.pathname==='/search') {
        if(u.searchParams.get('limit')==='100'){await new Promise(resolve=>setTimeout(resolve,50));return new Response(JSON.stringify({code:-460}));}
        return new Response(JSON.stringify({code:200,result:{songs:first}}));
      }
      if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:'陈奕迅',alias:[]}}}));
      const id=u.searchParams.get('id'),request={id,ended:'running'};requests.push(request);
      try{await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,id==='41'?sheetMs:0);init?.signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(Object.assign(new Error('aborted'),{name:'AbortError'}));},{once:true});});}
      catch(error){request.ended='aborted';throw error;}
      request.ended='done';
      return new Response(JSON.stringify(sheet(id)));
    };
    const api=new NeteaseAPI();
    const song=await api.searchSong('Eason Chan',title,{...custom,fetchFn,...(deadline?{providerDeadlineAtMS:Date.now()+deadline}:{})});
    const back=Date.now()-started,caller=new AbortController();
    if(cancelAt!=null)setTimeout(()=>caller.abort(),cancelAt);
    const read=await api.getLyrics(song.id,{song,fetchFn,signal:signal??caller.signal}).then(lyrics=>lyrics?(lyrics.lines.some(line=>line.vocalTiming)?'timed':'lines'):null,error=>error.name);
    return {id:song.id,back,read,requests:requests.map(({id,ended})=>`${id} ${ended}`)};
  };
  const family=[row(41),row(53,218000)];
  // A 1 s deadline and a 900 ms sheet for 41: the optional reads stop waiting
  // 250 ms before the deadline, 41 comes back as it stands and the caller
  // adopts the read still running (6f01dac ended it and read it again).
  {
    const {back,...result}=await run({first:family,sheetMs:900,deadline:1000});
    assert.deepEqual(result,{id:41,read:'lines',requests:['41 done']});
    assert.ok(back<1000,`${back} ms`);
  }
  // No provider deadline and a 2.7 s sheet for 41: the unadopted-read limit
  // starts only when the search returns, so the optional reads get 41's sheet
  // and the measured 53 stands (3ca72ea ended the read at 2.5 s and read it
  // again).
  {
    const {back,...result}=await run({first:family,sheetMs:2700});
    assert.deepEqual(result,{id:53,read:'timed',requests:['41 done','53 done']});
  }
  // The caller cancels 100 ms into adopting a 500 ms read: it gets AbortError
  // and the read is aborted, after one request.
  {
    const {back,...result}=await run({first:[row(41)],sheetMs:500,deadline:3000,cancelAt:100});
    assert.deepEqual(result,{id:41,read:'AbortError',requests:['41 aborted']});
  }
  // Neon's round-16 probe: a caller already cancelled gets AbortError even
  // when the handed read has settled with NetEase's `nolyric` (3ca72ea gave it
  // the empty result).
  {
    const cancelled=AbortSignal.abort();
    const {back,...result}=await run({first:[row(41)],sheetMs:0,sheet:()=>({code:200,nolyric:true}),signal:cancelled});
    assert.deepEqual(result,{id:41,read:'AbortError',requests:['41 done']});
  }
});
test('a held first-page winner yields to the deeper page: its ties withhold and its better row stands',async()=>{
  // Neon's round-12 probes (Custom mode): the bare row 41, newly matched for
  // the dash title, held on the 30-row page. Round 12 returned 41 each time.
  const title='因為愛情 - 《甲》電視劇片尾曲';
  const row=(id,name,album='Album')=>({id,name,artists:[{id:2116,name:'Eason Chan'}],album:{name:album},duration:218277});
  const run=async(pages,odd=[])=>{
    const calls=[],fetchFn=async url=>{
      const u=new URL(url);calls.push(u);
      if(u.pathname==='/search')return new Response(JSON.stringify({code:200,result:{songs:pages[u.searchParams.get('limit')==='100'?1:0]}}));
      if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:'Eason Chan',alias:[]}}}));
      return new Response(JSON.stringify({code:200,lrc:{lyric:odd.includes(u.searchParams.get('id'))?'[00:12]另一首歌\n[00:18]不同的词':'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
    };
    const id=await new NeteaseAPI().searchSong('Eason Chan',title,{recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',creditedArtistsComplete:true,creditedArtistNames:['Eason Chan'],album:'Album',duration:218.277,fetchFn})
      .then(song=>song?.id??null,error=>error.code);
    return {id,searches:calls.filter(u=>u.pathname==='/search').length};
  };
  const bare=row(41,'因为爱情');
  // Another bare row with other lyrics on the deeper page (72b57db withholds).
  assert.deepEqual(await run([[bare],[bare,row(44,'因为爱情')]],['44']),{id:'recording_mismatch',searches:2});
  // Two exact rows with different lyrics on the deeper page (72b57db withholds).
  assert.deepEqual(await run([[bare],[bare,row(42,title),row(43,title)]],['43']),{id:'recording_mismatch',searches:2});
  // A bare row on the requested album on the deeper page outranks the held
  // row on another album.
  const elsewhere=row(41,'因为爱情','Compilation');
  assert.deepEqual(await run([[elsewhere],[elsewhere,row(43,'因为爱情')]]),{id:43,searches:2});
});
test('a catalog request compares NetEase titles without a credited solo artist\'s prefix, as 72b57db\'s catalog equivalence did',async()=>{
  // Sol's round-11 probe (Apple): 72b57db matched the prefixed full title
  // through its catalog equivalence; round 11 ranked it with the newly
  // matched `Eason Chan - Synthetic`, read both sheets and withheld.
  const title='Synthetic (《甲》电视剧故事曲)',artist='Eason Chan';
  const row=(id,name)=>({id,name,artists:[{id:2116,name:'Chan, Eason'}],album:{name:'Album'},duration:218277});
  const run=async songs=>{
    const calls=[],fetchFn=async url=>{
      const u=new URL(url);calls.push(u);
      if(u.pathname==='/search')return new Response(JSON.stringify({code:200,result:{songs}}));
      if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:'Chan, Eason',alias:[]}}}));
      const id=u.searchParams.get('id');
      return new Response(JSON.stringify({code:200,lrc:{lyric:id==='41'?'[00:12]一起听这首歌\n[00:18]慢慢唱给你听':'[00:12]另一首歌\n[00:18]不同的词'}}));
    };
    const song=await new NeteaseAPI().searchSong(artist,title,{album:'Album',duration:218.277,catalog_id:'123',fetchFn}).catch(error=>({id:error.code}));
    return {id:song?.id,searches:calls.filter(u=>u.pathname==='/search').length,sheets:calls.filter(u=>u.pathname.startsWith('/lyric')).map(u=>u.searchParams.get('id')).sort()};
  };
  assert.deepEqual(await run([row(41,`${artist} - ${title}`),row(43,`${artist} - Synthetic`)]),{id:41,searches:1,sheets:[]});
  // The exact row beside the newly matched prefixed row.
  assert.deepEqual(await run([row(41,`${artist} - Synthetic`),row(42,title)]),{id:42,searches:1,sheets:[]});
});
test('NetEase refuses a bare row on a TV or theatrical soundtrack album in the other medium',async()=>{
  // Sol's round-11 probe (Custom mode, complete credit).
  const run=async(title,album)=>{
    const fetchFn=async url=>{
      const u=new URL(url);
      if(u.pathname==='/search')return new Response(JSON.stringify({code:200,result:{songs:[{id:41,name:'Synthetic',artists:[{id:2116,name:'Test'}],album:{name:album},duration:218277}]}}));
      if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:{id:2116,name:'Test',alias:[]}}}));
      throw new Error(`unexpected ${u.pathname}`);
    };
    return new NeteaseAPI().searchSong('Test',title,{recordingProvider:'spotify',recordingItemID:'0123456789ABCDEFGHIJKL',creditedArtistsComplete:true,creditedArtistNames:['Test'],album:title,duration:218.277,fetchFn})
      .then(song=>song?.id??null,error=>error.code);
  };
  for(const [title,album,id] of [['Synthetic (From the Motion Picture "Alpha")','Alpha Original TV Soundtrack','recording_mismatch'],['Synthetic (《甲》电视剧主题曲)','甲 剧场版原声带','recording_mismatch'],
    ['Synthetic (From the Television Series "Alpha")','Alpha Original TV Soundtrack',41],['Synthetic (《甲》电影主题曲)','甲 剧场版原声带',41],
    // Sol's round-12 probe: a made-for-TV film's album.
    ['Synthetic (From the Television Series "Alpha")','Alpha Made-for-TV Movie Soundtrack','recording_mismatch'],['Synthetic (From the Motion Picture "Alpha")','Alpha Made-for-TV Movie Soundtrack',41]])
    assert.equal(await run(title,album),id,`${title} ${album}`);
});
test('NetEase routes with 72b57db\'s title reading, so a re-recording row by another singer keeps the artist in the second query',async()=>{
  // Sol's round-9 probe: 72b57db read `(《甲》重錄電影主題曲)` as a description,
  // so the shallow row kept Eason Chan in the second query, which finds 42.
  // Admission still refuses the re-recording.
  const title='因為愛情 (《甲》電影主題曲)',artist='Eason Chan';
  const other={id:41,name:'因为爱情 (《甲》重錄電影主題曲)',artists:[{id:7,name:'Other Singer'}],album:{name:'Album'},duration:218277};
  const right={id:42,name:title,artists:[{id:2116,name:'陈奕迅'}],album:{name:'Album'},duration:218277};
  const calls=[],fetchFn=async url=>{
    const u=new URL(url);calls.push(u);
    if(u.pathname==='/search'){const deep=u.searchParams.get('limit')==='100'&&u.searchParams.get('keywords').includes(artist);return new Response(JSON.stringify({code:200,result:{songs:deep?[other,right]:[other]}}));}
    if(u.pathname==='/artist/detail'){const id=Number(u.searchParams.get('id'));return new Response(JSON.stringify({code:200,data:{artist:id===2116?{id,name:'陈奕迅',alias:[artist]}:{id,name:'Other Singer',alias:[]}}}));}
    throw new Error(`unexpected ${u.pathname}`);
  };
  const song=await new NeteaseAPI().searchSong(artist,title,{recordingProvider:'spotify',creditedArtistsComplete:false,creditedArtistNames:[artist],album:'Album',duration:216.893,fetchFn});
  const queries=calls.filter(u=>u.pathname==='/search').map(u=>u.searchParams.get('keywords'));
  assert.equal(queries.length,2);assert.ok(queries.every(query=>query.includes(artist)),queries.join(' | '));
  assert.equal(song.id,42);
});
test('the medium refusal does not change NetEase\'s choice of its second query',async()=>{
  // Sol's round-8 probe: the shallow page holds another singer's bare row on
  // the series soundtrack. Admission refuses it, but 72b57db kept the artist in
  // the second query, which finds the film row 42, and so does this change.
  const described={...recording,metadata:{...recording.metadata,title:'因為愛情 (《甲》電影主題曲)'}};
  const target=spotifySearchRequest(described),right={...raw,id:42,name:'因為愛情 (《甲》電影主題曲)'};
  const other={id:41,name:'因为爱情',artists:[{id:7,name:'Other Singer'}],album:{name:'甲 电视剧原声带'},duration:raw.duration};
  const calls=[],fetchFn=async url=>{
    const u=new URL(url);calls.push(u);
    if(u.pathname==='/artist/detail'){const id=u.searchParams.get('id');return new Response(JSON.stringify({code:200,data:{artist:profiles[id]??{id:Number(id),name:'Other Singer',alias:[]}}}));}
    if(u.pathname==='/search'){const deep=u.searchParams.get('limit')==='100'&&u.searchParams.get('keywords').includes('Eason');return new Response(JSON.stringify({code:200,result:{songs:deep?[other,right]:[other]}}));}
    return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
  };
  const song=await new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn,resolveArtistIdentities:async()=>[]});
  const queries=calls.filter(u=>u.pathname==='/search').map(u=>u.searchParams.get('keywords'));
  assert.equal(queries.length,2);assert.ok(queries.every(query=>query.includes('Eason Chan')),queries.join(' | '));
  assert.equal(song.id,42);
});
test('a shallow row matching only through a newly read bracket description does not withhold NetEase\'s title-only page',async()=>{
  // Sol's round-7 probe: the listed song role (`故事曲`) is a description now
  // but was not on 72b57db, so the bare `因为爱情` row is not plausible for the
  // title-only decision, and the second query finds row 42 by its full title.
  const described={...recording,metadata:{...recording.metadata,title:'因為愛情 (《甲》电视剧故事曲)',artist_ids:['2QcZxAgcs2I1q7CtCkl6MI','0123456789ABCDEFGHIJKL']}};
  const target=spotifySearchRequest(described),other={id:41,name:'因为爱情',artists:[{id:7,name:'Other Singer'}],album:{name:'Elsewhere'},duration:raw.duration};
  const right={...raw,id:42,name:'因為愛情 (《甲》电视剧故事曲)'};
  const calls=[],fetchFn=async url=>{
    const u=new URL(url);calls.push(u);
    if(u.pathname==='/artist/detail'){const id=u.searchParams.get('id');return new Response(JSON.stringify({code:200,data:{artist:profiles[id]??{id:Number(id),name:'Other Singer',alias:[]}}}));}
    if(u.pathname==='/search'){const artistQuery=u.searchParams.get('keywords').includes('Eason');return new Response(JSON.stringify({code:200,result:{songs:artistQuery?[other]:[other,right]}}));}
    return new Response(JSON.stringify({code:200,lrc:{lyric:'[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}}));
  };
  const song=await new NeteaseAPI().searchSong(target.artist,target.title,{...target,fetchFn,resolveArtistIdentities:async()=>[]});
  const queries=calls.filter(u=>u.pathname==='/search').map(u=>u.searchParams.get('keywords'));
  assert.equal(queries.length,2);assert.ok(queries[0].includes('Eason Chan'));assert.ok(!queries[1].includes('Eason Chan'),queries[1]);
  assert.equal(song.id,42);assert.equal(song.searchRecovery,'title_only_fallback');
});
