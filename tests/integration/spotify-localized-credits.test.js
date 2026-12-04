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
const resolverFor=(recording,song,profiles)=>createArtistIdentityResolver({fetchFn:identityCatalog(recording,song,profiles).fetchFn});
const identityTarget=(recording,resolve)=>({...spotifySearchRequest(recording),resolveArtistIdentities:({signal}={})=>resolve(recording.metadata.artist_ids,{signal})});

// Request ID is synthetic. Provider IDs/names/aliases were observed live;
// performed words are original test fixtures.
const recording={version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',market:'US',metadata:{origin:'spotify',observation:'web_api',artists_complete:true,
  title:'因為愛情',artists:['Eason Chan','Faye Wong'],album:'Stranger Under My Skin',duration_ms:216893}};
const raw={id:64317,name:'因为爱情',artists:[{id:2116,name:'陈奕迅'},{id:9621,name:'王菲'}],
  album:{name:'Stranger Under My Skin'},duration:218277};
const profiles={2116:{id:2116,name:'陈奕迅',alias:['Eason Chan']},9621:{id:9621,name:'王菲',alias:['Faye Wong','Shirley Wong']}};
function fixture({song=raw,songs=[song],performerProfiles=profiles,changeProfile=p=>p,lyricPayload=null,lyricForID=()=> '[00:12]一起听这首歌\n[00:18]慢慢唱给你听'}={}) {
  const calls=[];
  const fetchFn=async url=>{
    const u=new URL(url);calls.push(u);
    if(u.pathname==='/artist/detail')return new Response(JSON.stringify({code:200,data:{artist:changeProfile(structuredClone(performerProfiles[u.searchParams.get('id')]))}}));
    if(u.pathname==='/lyric/new'&&lyricPayload)return new Response(JSON.stringify(lyricPayload));
    if(u.pathname==='/song/detail')return new Response(JSON.stringify({code:200,songs:[{id:song.id,name:song.name,ar:song.artists,al:song.album,dt:song.duration}]}));
    if(u.pathname==='/lyric')return new Response(JSON.stringify({code:200,lrc:{lyric:lyricForID(u.searchParams.get('id'))}}));
    return new Response(JSON.stringify({code:200,result:{songs}}));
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
for(const [label,recording,song,profiles] of [
 ['Zhang Yu Sheng',zhangRecording,zhangSong,zhangProfile],
 ['A-Mei Chang',ameiRecording,ameiSong,ameiProfile],
]) {
 const identityFixture=options=>fixture({song,performerProfiles:profiles,lyricPayload:qianLiLyrics,...options});
 test(`${label}: automatic identity admits the exact album through search and fresh source-ID lookup`,async()=>{
  const target=identityTarget(recording,resolverFor(recording,song,profiles)),f=identityFixture();
  const found=await f.api.searchSong(target.artist,target.title,target);
  assert.equal(found.id,song.id);assert.equal(found.artist,song.artists[0].name);assert.deepEqual(recoveredArtistNames(found,target),recording.metadata.artists);
  const fresh=identityFixture(),result=await fresh.api.getRecording(song.id,{...target,fetchFn:fresh.fetchFn});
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

test('an App Remote artist ID leaves NetEase on provider profile names alone',async()=>{
  const solo={...raw,artists:[raw.artists[0]]};
  const appRemote=ids=>spotifySearchRequest({...recording,metadata:{...recording.metadata,observation:'app_remote',artists_complete:false,artists:['Eason Chan'],...(ids?{artist_ids:ids}:{})}});
  const run=async(target,options={})=>{
    const {api,calls}=fixture({song:solo,...options});let result;
    try{result=(await api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>assert.fail('NetEase reads no identity for an App Remote credit')})).id;}
    catch(error){result=error.code;}
    return {result,requests:calls.map(String)};
  };
  for(const options of [{},{changeProfile:p=>({...p,alias:[]})}]) {
    const withID=await run(appRemote(['2QcZxAgcs2I1q7CtCkl6MI']),options),withoutID=await run(appRemote(null),options);
    assert.deepEqual(withID,withoutID);
  }
  assert.equal((await run(appRemote(['2QcZxAgcs2I1q7CtCkl6MI']))).result,raw.id);
  assert.equal((await run(appRemote(['2QcZxAgcs2I1q7CtCkl6MI']),{changeProfile:p=>({...p,alias:[]})})).result,'recording_mismatch');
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
