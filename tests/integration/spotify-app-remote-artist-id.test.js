import test from 'node:test';
import assert from 'node:assert/strict';
import {LRCAPI} from '../../api/music-apis/lrclib.js';
import {createArtistDiscoveryResolver} from '../../api/utils/artist-discovery.js';
import {createMusicRomanizeService,SELECTION_REVISION} from '../../api/music-romanize.js';
import {lyricLoader,createSongLibraryHandler} from '../../api/song-library.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {libraryDB} from '../helpers/library-db.js';
import {verifySpotifyBinding,validSpotifyCandidate,sourceCapsule,spotifyMatchEvidence,spotifyRequestHash,spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';
import {readFileSync} from 'node:fs';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {QQ_ARTIST_ID_ALIAS_POLICY} from '../../api/utils/artist-alias-recovery.js';
import {qqIdentityFixture} from '../helpers/qq-artist-identity.js';
import {artistIDs} from '../helpers/artist-identities.js';
const qrcFixture=JSON.parse(readFileSync(new URL('../fixtures/qrc-codec-fixtures.json',import.meta.url)));

// Reported Default-mode (App Remote) recording. Catalog metadata, the artist's
// MusicBrainz/Wikidata links and the LRCLIB source metadata are observed values;
// the performed words below are synthetic.
const title='红尘慌慌 (《百花杀》影视剧主题曲/片尾曲)',artistID='0BezPR1Hn38i8qShQKunSD';
const recording={version:3,provider:'spotify',item_id:'3W8F4cWZ63V5SZIRIyXSBi',metadata:{origin:'spotify',observation:'app_remote',
 artists_complete:false,title,artists:['Zhou Shen'],artist_ids:[artistID],album:title,duration_ms:273000}};
const {artist_ids:_omitted,...withoutIDMetadata}=recording.metadata,withoutID={...recording,metadata:withoutIDMetadata};
const source={id:36930561,trackName:'红尘慌慌（《百花杀》影视剧主题曲/片尾曲）',artistName:'周深',albumName:'红尘慌慌（《百花杀》影视剧主题曲/片尾曲）',
 duration:273,syncedLyrics:'[00:18.48]风吹过旧城墙\n[01:30.00]灯火照着远方\n[04:10.00]我们慢慢回家'};
const mbID='b8582c50-2e88-4d2e-a064-d287d6276be5',urlID='7a2401b4-2f12-4d69-b2cc-f86fb11ec58b',entityID='Q48935983';

function identityFixture({labels={en:{value:'Zhou Shen'},zh:{value:'周深'}}}={}) {
 const resource='https://open.spotify.com/artist/'+artistID,calls=[];
 const reverse={id:urlID,resource,relations:[{type:'free streaming',direction:'backward','target-type':'artist',ended:false,artist:{id:mbID,name:'周深'}}]};
 const artist={id:mbID,name:'周深',aliases:[],relations:[{type:'free streaming',ended:false,url:{id:urlID,resource}},
  {type:'wikidata',ended:false,url:{resource:'https://www.wikidata.org/wiki/'+entityID}}]};
 const entity={id:entityID,type:'item',lastrevid:2572066550,labels,aliases:{},claims:{
  P434:[{rank:'normal',mainsnak:{snaktype:'value',datavalue:{value:mbID}}}],
  P10410:[{rank:'normal',mainsnak:{snaktype:'value',datavalue:{value:'003fA5G40k6hKc'}}}]}};
 const fetchFn=async(url,options)=>{
  options.signal.throwIfAborted();const u=new URL(url);calls.push(u);
  if(u.hostname==='musicbrainz.org')return new Response(JSON.stringify(u.pathname.includes('/artist/')?artist:reverse));
  if(u.hostname==='www.wikidata.org')return new Response(JSON.stringify({entities:{[entityID]:entity}}));
  throw new Error('Unexpected discovery endpoint');
 };
 return {fetchFn,calls};
}
// LRCLIB returns the same 周深 sheet whichever artist spelling is searched,
// as the live service does for this title.
function fixture({sources=[source],identity=identityFixture()}={}) {
 const calls=[],api=new LRCAPI();
 const fetchFn=async url=>{
  const u=new URL(url);calls.push(u);
  return new Response(JSON.stringify(u.pathname.endsWith('/search')?sources:sources[0]??{}),{status:sources.length?200:404});
 };
 for(const name of ['searchSong','getRecording','getLyrics']){
  const original=api[name].bind(api);
  api[name]=(...args)=>{const at=name==='searchSong'?2:1;args[at]={...args[at],fetchFn};return original(...args);};
 }
 const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],resolveArtistIdentitiesFn:async()=>[],
  resolveArtistDiscoveryFn:createArtistDiscoveryResolver({fetchFn:identity.fetchFn,rateGate:async()=>{},appleCatalog:null}),
  logger:{info(){},error(){}},getContextFn:async()=>null,setContextFn:async()=>{},waitUntilFn:()=>{}});
 return {service,calls,identityCalls:identity.calls};
}
async function call(service,value=recording) {
 const res=createMockRes();await service(createMockReq({body:{recording:value,options:{refresh:true,lyric_sources_version:2}}}),res);return res;
}

test('the reported App Remote recording recovers the 周深 sheet through its observed artist ID',async()=>{
 const f=fixture(),res=await call(f.service);
 assert.equal(res.statusCode,200);assert.equal(res.body.song.id,source.id);assert.equal(res.body.song.artist.original,'周深');
 assert.equal(res.body.quality.synced,true);assert.equal(res.body.lines.length,3);
 assert.equal(res.body.recordingBinding.itemID,recording.item_id);assert.equal(res.body.recordingBinding.source.provider,'lrclib');
 const evidence=spotifyMatchEvidence(res.body).artistAliasEvidence;
 assert.equal(evidence.policy,'verified-artist-discovery-1');assert.deepEqual(evidence.request.artists,['Zhou Shen']);
 assert.deepEqual(evidence.request.artistIDs,[artistID]);
 assert.ok(f.identityCalls.length>0);assert.ok(f.calls.some(u=>u.searchParams.get('artist_name')==='周深'));
 verifySpotifyBinding(res.body.recordingBinding,recording,sourceCapsule(res.body),SELECTION_REVISION,res.body);
});

test('without the observed artist ID the same request still refuses the differently credited sheet',async()=>{
 const f=fixture(),res=await call(f.service,withoutID);
 assert.equal(res.statusCode,409);assert.equal(res.body.code,'recording_mismatch');assert.equal(f.identityCalls.length,0);
});

test('the recovered App Remote document survives real library acquisition, save and reopen',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());const f=fixture();
 const handler=createSongLibraryHandler({store,loadLyrics:lyricLoader(f.service),authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
 const request=async body=>{const res=createMockRes();await handler(createMockReq({body,headers:{authorization:'Bearer lyrica_s_fixture'}}),res);return res;};
 const first=await request({action:'lyrics',recording,refresh:true});assert.equal(first.statusCode,200);const doc=first.body.document;
 assert.equal(doc.response.song.id,source.id);assert.equal(doc.recordingBinding.requestHash,spotifyRequestHash(recording));
 assert.notEqual(doc.recordingBinding.requestHash,spotifyRequestHash(withoutID));
 const reopened=await request({action:'lyrics',recording});assert.equal(reopened.statusCode,200);assert.equal(reopened.body.document.id,doc.id);
 assert.deepEqual(reopened.body.document.response.lines,doc.response.lines);
 verifySpotifyBinding(doc.recordingBinding,recording,sourceCapsule(doc.response),SELECTION_REVISION,doc.response,{durable:true});
});

test('the artist ID never relaxes album, duration, contributor or identity gates',async()=>{
 const cases=[
  {sources:[{...source,albumName:'百花杀 原声音乐专辑'}]},
  {sources:[{...source,duration:274}]},
  {sources:[{...source,artistName:'周深 & Guest'}]},
  {sources:[{...source,artistName:'Other Singer'}]},
  {sources:[{...source,trackName:'红尘慌慌 (Live)'}]},
  {identity:identityFixture({labels:{en:{value:'Someone Else'},zh:{value:'周深'}}})},
  // Another real-shaped artist ID: its Spotify URL is not the one MusicBrainz links.
  {value:{...recording,metadata:{...recording.metadata,artist_ids:['2elBjNSdBE2Y3f0j1mjrql']}}},
 ];
 for(const {value,...options} of cases){
  const res=await call(fixture(options).service,value);
  assert.equal(res.statusCode,409,JSON.stringify(options.sources??value?.metadata.artist_ids??'identity'));assert.equal(res.body.code,'recording_mismatch');
 }
});

// QQ: the same observed ID reaches the P10410 singer-MID path. A Default-mode
// request is the synthetic web_api fixture re-observed through App Remote.
function appRemoteTarget(fixture,ids=[artistIDs[0]]) {
 const {artist_ids:_ignored,...metadata}=fixture.recording.metadata;
 return spotifySearchRequest({...fixture.recording,metadata:{...metadata,observation:'app_remote',artists_complete:false,...(ids?{artist_ids:ids}:{})}});
}
test('QQ admits a one-singer App Remote source only through the observed artist ID',async()=>{
 const fixture=qqIdentityFixture(),target=appRemoteTarget(fixture);let lookups=0;
 const song=await fixture.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:async()=>{lookups++;return fixture.resolve(target.creditedArtistIDs);}});
 assert.equal(song.id,'123');assert.equal(song.artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);assert.equal(lookups,1);
 assert.deepEqual(song.artistAliasEvidence.request.artistIDs,[artistIDs[0]]);
 const unbound=qqIdentityFixture(),withoutID=appRemoteTarget(unbound,null);
 await assert.rejects(unbound.api.searchSong(withoutID.artist,withoutID.title,{...withoutID,resolveArtistIdentities:()=>assert.fail('no observed ID, no identity lookup')}),{code:'recording_mismatch'});
});
test('an App Remote ID keeps the Smartbox row when the QQ legacy search is unavailable',async()=>{
 // The legacy search runs alongside the identity read; its failure must not
 // drop the differently credited row Smartbox already found.
 const fixture=qqIdentityFixture();fixture.legacyUnavailable();const target=appRemoteTarget(fixture);let lookups=0;
 const song=await fixture.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:async()=>{lookups++;return fixture.resolve(target.creditedArtistIDs);}});
 assert.equal(song.id,'123');assert.equal(song.artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);assert.equal(lookups,1);
 assert.ok(fixture.calls.some(url=>url.includes('client_search_cp')),'the legacy search ran');
 // Without the ID nothing changes: the unavailable legacy search still fails QQ.
 const plain=qqIdentityFixture();plain.legacyUnavailable();const withoutID=appRemoteTarget(plain,null);
 await assert.rejects(plain.api.searchSong(withoutID.artist,withoutID.title,{...withoutID,resolveArtistIdentities:()=>assert.fail('no observed ID, no identity lookup')}),/QQ provider unavailable/);
});
test('the QQ ID path keeps its performer-count, wrong-artist and ordinary duration gates for App Remote',async()=>{
 const refused=[
  {name:'four performers',mutate:row=>{for(const n of [2,3,4])row.detail.singer.push({id:n,mid:`0000000000000${n}`,name:`Guest ${n}`});}},
  {name:'another observed artist',ids:[artistIDs[1]]},
  {name:'another album',mutate:row=>{row.detail.album.name='Other';}},
  {name:'four seconds longer',mutate:row=>{row.detail.interval=124;}},
 ];
 for(const {name,mutate=()=>{},ids} of refused) {
  const row=qqIdentityFixture();mutate(row);const target=appRemoteTarget(row,ids);
  await assert.rejects(row.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>row.resolve(target.creditedArtistIDs)}),{code:'recording_mismatch'},name);
 }
 // QQ identity evidence uses the ordinary recording duration bound (not
 // LRCLIB discovery's 0.5 s): the same rule Custom mode already applies.
 const near=qqIdentityFixture();near.detail.interval=122;const target=appRemoteTarget(near);
 assert.equal((await near.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>near.resolve(target.creditedArtistIDs)})).artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);
});
// App Remote names one performer of a duet. The observed ID must still name
// one of them through P10410; the others stay as QQ credits them. A complete
// one-artist credit (Custom mode) still needs the same performer count.
test('an App Remote ID admits a duet whose observed artist is one of its performers',async()=>{
 const duet=qqIdentityFixture();duet.detail.singer.push({id:2,mid:'00000000000002',name:'Guest'});const target=appRemoteTarget(duet);
 const song=await duet.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>duet.resolve(target.creditedArtistIDs)});
 assert.equal(song.id,'123');assert.equal(song.artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);
 assert.deepEqual(song.artistAliasEvidence.performers.map(p=>[p.name,p.rule]),[['Test','catalog_artist_identity'],['Guest','additional']]);
 const complete=qqIdentityFixture();complete.detail.singer.push({id:2,mid:'00000000000002',name:'Guest'});
 const custom=spotifySearchRequest(complete.recording);
 await assert.rejects(complete.api.searchSong(custom.artist,custom.title,{...custom,resolveArtistIdentities:()=>complete.resolve(custom.creditedArtistIDs)}),{code:'recording_mismatch'});
 // A source that repeats the observed performer's singer MID is refused.
 const twice=qqIdentityFixture();twice.detail.singer.push({id:2,mid:twice.detail.singer[0].mid,name:'Test'});const again=appRemoteTarget(twice);
 await assert.rejects(twice.api.searchSong(again.artist,again.title,{...again,resolveArtistIdentities:()=>twice.resolve(again.creditedArtistIDs)}),{code:'recording_mismatch'});
});
// Catalogs file the same recording under different release labels: a live
// version's release may repeat its live marker, and a theme single (Spotify)
// sits on its work's soundtrack album (QQ). Another episode or work is still
// another album.
test('an App Remote ID keeps a live version across a release live marker and a theme single on its soundtrack album',async()=>{
 const cases=[
  {name:'live',title:'Synthetic - Live',album:'Example (第12期Live)',detailTitle:'Synthetic (Live)',admitted:'Example 第12期',refused:'Example 第11期'},
  {name:'soundtrack',title:'Synthetic (《Work》电影主题曲)',album:'Synthetic (《Work》电影主题曲)',admitted:'Work 电影原声专辑',refused:'Other 电影原声专辑'},
 ];
 for(const c of cases)for(const album of [c.admitted,c.refused]) {
  const row=qqIdentityFixture();Object.assign(row.recording.metadata,{title:c.title,album:c.album});
  // QQ's lyric echo leaves the song name empty for such a row (一路生花).
  if(c.detailTitle){row.detail.title=c.detailTitle;row.echoSongName('');}row.detail.album.name=album;
  const target=appRemoteTarget(row),search=row.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>row.resolve(target.creditedArtistIDs)});
  if(album===c.admitted)assert.equal((await search).artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY,c.name);
  else await assert.rejects(search,{code:'recording_mismatch'},`${c.name}: ${album}`);
 }
});
// QQ rows for one Example-album recording: 123 by 'Test' (whose singer MID
// the identity fixture lists under P10410 for 'English Test'), 124 by
// another singer, 125 credited 'English Test', 126 credited 'English Test'
// with that same MID. `smartbox` and `legacy` choose what each search
// returns; `sheetless` rows have no lyric sheet, `noQRC` rows no QRC sheet,
// `emptyLRC` rows an empty LRC sheet under code 0; the legacy search can
// stall or be unavailable; `lyricUnavailable` sheet requests fail;
// `lrcStallMs` delays a row's LRC sheet request and `detailStallMs` a
// details-only request (never the Smartbox batch); `detailUnavailable` rows
// fail their Smartbox detail; `legacyCredits` replaces a row's singers in the
// legacy search only.
function competingQQ({smartbox=[123,124],legacy=[123,124],sheetless=[],noQRC=[],emptyLRC=[],lyricUnavailable=[],cueConflict=[],lrcStallMs={},detailStallMs={},detailUnavailable=[],legacyCredits={},legacyDelayMs=0,legacyUnavailable=false,artist='Test',title,rowTitles={}}={}) {
 const fixture=qqIdentityFixture();
 const rows={123:fixture.detail,124:{...structuredClone(fixture.detail),id:124,mid:'00000000000124',singer:[{id:2,mid:'00000000000002',name:'Other'}]},
  125:{...structuredClone(fixture.detail),id:125,mid:'00000000000125',singer:[{id:3,mid:'00000000000003',name:'English Test'}]},
  126:{...structuredClone(fixture.detail),id:126,mid:'00000000000126',singer:[{...fixture.detail.singer[0],name:'English Test'}]},
  127:{...structuredClone(fixture.detail),id:127,mid:'00000000000127',singer:[fixture.detail.singer[0],{id:4,mid:'00000000000004',name:'Guest'}]},
  128:{...structuredClone(fixture.detail),id:128,mid:'00000000000128',singer:[fixture.detail.singer[0],{id:4,mid:'00000000000004',name:'Guest'},{id:5,mid:'00000000000005',name:'Third'}]},
  129:{...structuredClone(fixture.detail),id:129,mid:'00000000000129',singer:[fixture.detail.singer[0],{id:6,mid:'0025NhlN2yWrP5',name:'Test'}]},
  130:{...structuredClone(fixture.detail),id:130,mid:'00000000000130'}};
 for(const [key,value] of Object.entries(rowTitles))Object.assign(rows[key],{name:value,title:value});
 const calls=[],legacySignals=[];
 const fetchFn=async(url,init={})=>{
  const payload=init.body?JSON.parse(init.body):null;let body;calls.push(payload?Object.keys(payload).filter(key=>key!=='comm'):[String(url)]);
  if(!payload&&String(url).includes('smartbox_new.fcg'))body={code:0,data:{song:{count:smartbox.length,itemlist:smartbox.map(key=>rows[key]).map(r=>({id:String(r.id),docid:String(r.id),mid:r.mid,name:r.name,singer:r.singer[0].name}))}}};
  else if(!payload) {
   legacySignals.push(init.signal);
   if(legacyDelayMs)await new Promise(resolve=>setTimeout(resolve,legacyDelayMs));
   body=legacyUnavailable?{code:0,data:{}}:{code:0,data:{song:{list:legacy.map(key=>rows[key]).map(r=>({songid:r.id,songmid:r.mid,songname:r.name,interval:r.interval,albumid:r.album.id,albummid:r.album.mid,albumname:r.album.name,singer:legacyCredits[r.id]??r.singer}))}}};
  }
  else {
   const entries=Object.values(payload).filter(entry=>entry?.param);
   const detailsOnly=entries.every(entry=>entry.method==='get_song_detail_yqq');
   const stall=Math.max(0,...entries.filter(entry=>entry.param.qrc===0).map(entry=>lrcStallMs[entry.param.songId]??0),
    ...(detailsOnly?entries.map(entry=>detailStallMs[entry.param.song_id]??0):[]));
   if(stall)await new Promise(resolve=>setTimeout(resolve,stall));
   body={code:0};
   for(const [key,entry] of Object.entries(payload))if(key!=='comm')body[key]=entry.method==='get_song_detail_yqq'
    ?(!detailsOnly&&detailUnavailable.includes(entry.param.song_id)?{code:500}:{code:0,data:{track_info:structuredClone(rows[entry.param.song_id])}})
    :sheetless.includes(entry.param.songId)||entry.param.qrc===1&&noQRC.includes(entry.param.songId)?{code:24001}:lyricUnavailable.includes(entry.param.songId)?{code:500}
    :{code:0,data:{songID:entry.param.songId,songName:'Synthetic',singerName:rows[entry.param.songId].singer.map(singer=>singer.name).join('/'),qrc:entry.param.qrc,crypt:1,
     lyric:entry.param.qrc?(cueConflict.includes(entry.param.songId)?qrcFixture.providerCueConflict:qrcFixture.providerQRC):emptyLRC.includes(entry.param.songId)?'':qrcFixture.providerLRC}};
  }
  return {ok:true,status:200,url:String(url),headers:new Map(),json:async()=>body};
 };
 const api=new QQMusicAPI();
 for(const name of ['searchSong','getRecording','getLyrics']){
  const original=api[name].bind(api),at=name==='searchSong'?2:1;
  api[name]=(...args)=>{args[at]={...args[at],fetchFn};return original(...args);};
 }
 const {artist_ids:_ignored,...metadata}=fixture.recording.metadata;
 const recording=ids=>({...fixture.recording,metadata:{...metadata,observation:'app_remote',artists_complete:false,artists:[artist],...(title?{title}:{}),...(ids?{artist_ids:ids}:{})}});
 // Custom mode: a complete Web API credit with its ID.
 const custom=()=>({...fixture.recording,metadata:{...fixture.recording.metadata,artists:[artist],artist_ids:[artistIDs[0]],...(title?{title}:{})}});
 return {api,recording,custom,resolve:fixture.resolve,entity:fixture.entity,calls,legacySignals};
}
// A provider deadline of 400 ms with the given identity resolver.
const deadlineService=(api,resolveArtistIdentitiesFn)=>createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],providerTimeoutMs:400,
 resolveArtistIdentitiesFn,resolveArtistDiscoveryFn:async()=>null,logger:{info(){},error(){}},getContextFn:async()=>null,setContextFn:async()=>{},waitUntilFn:()=>{}});
test('an exact QQ row is selected without reading identities for an App Remote request',async()=>{
 const {api,recording}=competingQQ(),target=spotifySearchRequest(recording([artistIDs[0]]));
 let lookups=0;const song=await api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:async()=>{lookups++;return [];}});
 assert.equal(song.id,'123');assert.equal(song.artistAliasEvidence,undefined);assert.equal(lookups,0,'an exact row needs no identity read');
});
test('the App Remote ID cannot spend the QQ provider deadline an exact row needs',async()=>{
 // Identity reads that finish inside their own budget but after this
 // provider's (scaled) deadline must not turn an exact QQ row into a 504.
 for(const ids of [[artistIDs[0]],null]) {
  const {api,recording}=competingQQ();let lookups=0;
  const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],providerTimeoutMs:400,
   resolveArtistIdentitiesFn:async()=>{lookups++;await new Promise(resolve=>setTimeout(resolve,600));return [];},resolveArtistDiscoveryFn:async()=>null,
   logger:{info(){},error(){}},getContextFn:async()=>null,setContextFn:async()=>{},waitUntilFn:()=>{}});
  const res=await call(service,recording(ids));
  assert.equal(res.statusCode,200,JSON.stringify(ids));assert.equal(String(res.body.song.id),'123');assert.equal(lookups,0);
 }
});
test('an exact QQ row only the legacy search finds is not held back by the App Remote identity read',async()=>{
 // Smartbox suggests only the differently credited same-album row; the legacy
 // search, running alongside the identity read, holds the exact row, which
 // needs no identity.
 for(const ids of [[artistIDs[0]],null]) {
  const {api,recording}=competingQQ({smartbox:[124]});
  const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],providerTimeoutMs:400,
   resolveArtistIdentitiesFn:async()=>{await new Promise(resolve=>setTimeout(resolve,600));return [];},resolveArtistDiscoveryFn:async()=>null,
   logger:{info(){},error(){}},getContextFn:async()=>null,setContextFn:async()=>{},waitUntilFn:()=>{}});
  const res=await call(service,recording(ids));
  assert.equal(res.statusCode,200,JSON.stringify(ids));assert.equal(String(res.body.song.id),'123');
 }
});
test('a stalled QQ legacy search cannot hold back a word-timed Smartbox row the App Remote ID admits',async()=>{
 const {api,recording,resolve}=competingQQ({smartbox:[123],legacyDelayMs:600,artist:'English Test'});
 const res=await call(deadlineService(api,resolve),recording([artistIDs[0]]));
 assert.equal(res.statusCode,200);assert.equal(String(res.body.song.id),'123');
 assert.equal(spotifyMatchEvidence(res.body).artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);
});
test('an exact QQ row without a lyric sheet does not block the row the App Remote ID admits',async()=>{
 // Smartbox suggests the 'Test' row (admitted by the ID); the legacy search
 // adds an exact 'English Test' row whose sheet QQ does not have.
 const {api,recording,resolve}=competingQQ({smartbox:[123],legacy:[125],sheetless:[125],artist:'English Test'});
 const res=await call(deadlineService(api,resolve),recording([artistIDs[0]]));
 assert.equal(res.statusCode,200);assert.equal(String(res.body.song.id),'123');
 assert.equal(spotifyMatchEvidence(res.body).artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);
});
test('an unavailable QQ legacy search stays a provider failure when the App Remote ID admits nothing',async()=>{
 for(const [name,resolveFn] of [['no identity',async()=>[]],['identity read fails',async()=>{throw new Error('wikidata down');}]]) {
  const {api,recording}=competingQQ({smartbox:[123],legacyUnavailable:true,artist:'English Test'});
  const target=spotifySearchRequest(recording([artistIDs[0]]));
  await assert.rejects(api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:resolveFn}),/QQ provider unavailable/,name);
 }
});
test('an exact QQ legacy row whose sheet is rejected or unavailable fails as it does without the App Remote ID',async()=>{
 // The legacy rows arrive before the identity, so the exact row is examined
 // first; only a sheet QQ does not have falls through to identity evidence.
 const slow=resolve=>async ids=>{await new Promise(done=>setTimeout(done,30));return resolve(ids);};
 for(const [name,options,expected] of [
  ['rejected sheet',{},{code:'recording_mismatch'}],
  ['sheet request fails',{lyricUnavailable:[125]},/QQ provider unavailable/],
 ]) {
  for(const ids of [[artistIDs[0]],null]) {
   const {api,recording,resolve}=competingQQ({smartbox:[123],legacy:[125],artist:'English Test',...options});
   const target=spotifySearchRequest(recording(ids));
   await assert.rejects(api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>slow(resolve)(target.creditedArtistIDs)}),expected,`${name} ${JSON.stringify(ids)}`);
  }
 }
});
test('an App Remote identity that admits nothing adds no QQ detail request',async()=>{
 // A legacy-only same-album row by another singer would need fresh details
 // only for identity evidence; without an identity QQ never asks for them.
 for(const ids of [[artistIDs[0]],null]) {
  const {api,recording,calls}=competingQQ({smartbox:[123],legacy:[124],artist:'English Test'});
  const target=spotifySearchRequest(recording(ids));
  await assert.rejects(api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:async()=>[]}),{code:'recording_mismatch'},JSON.stringify(ids));
  assert.ok(!calls.flat().includes('details_124'),JSON.stringify(calls));
 }
});
test('QQ stops its own legacy search and identity wait once a row is selected',async()=>{
 const {api,recording,resolve,legacySignals}=competingQQ({smartbox:[123],legacyDelayMs:200,artist:'English Test'});
 const target=spotifySearchRequest(recording([artistIDs[0]]));
 const song=await api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>resolve(target.creditedArtistIDs)});
 assert.equal(song.id,'123');assert.equal(legacySignals.length,1);assert.equal(legacySignals[0].aborted,true);
 // QQ's own wait on a still-pending identity also ends when the exact legacy row wins.
 const exact=competingQQ({smartbox:[124],legacy:[123]});let reader;
 const plain=spotifySearchRequest(exact.recording([artistIDs[0]]));
 const found=await exact.api.searchSong(plain.artist,plain.title,{...plain,resolveArtistIdentities:({signal})=>{reader=signal;return new Promise(()=>{});}});
 assert.equal(found.id,'123');assert.equal(reader.aborted,true);
});
test('before the legacy rows exist QQ makes no sheet request for a row the App Remote ID admits',async()=>{
 // The identity arrives first and admits Smartbox row 126, whose batch has no
 // QRC; its LRC request would stall past the deadline. The exact legacy row
 // 123 must not wait behind it.
 const {api,recording,resolve}=competingQQ({smartbox:[126],legacy:[123],noQRC:[126],lrcStallMs:{126:600},legacyDelayMs:20});
 const res=await call(deadlineService(api,resolve),recording([artistIDs[0]]));
 assert.equal(res.statusCode,200);assert.equal(String(res.body.song.id),'123');
});
test('an empty QQ sheet under code 0 is not a confirmed absence',async()=>{
 // Exact legacy row 125 has no QRC (24001) and an empty LRC under code 0.
 // Only 24001 to both requests lets the row the ID admits replace it.
 const slow=resolve=>async ids=>{await new Promise(done=>setTimeout(done,30));return resolve(ids);};
 for(const ids of [[artistIDs[0]],null]) {
  const {api,recording,resolve}=competingQQ({smartbox:[123],legacy:[125],noQRC:[123,125],emptyLRC:[125],artist:'English Test'});
  const target=spotifySearchRequest(recording(ids));
  await assert.rejects(api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>slow(resolve)(target.creditedArtistIDs)}),{code:'recording_mismatch'},JSON.stringify(ids));
 }
});
test('an early QQ sheet is judged against the Spotify title, as Spotify judges it',async()=>{
 // The identity arrives first and admits Smartbox row 123, whose prefetched
 // sheet is Latin-only. Against this Spotify title that sheet still needs
 // discovery, so it cannot win before the exact legacy row is examined.
 const outcomes=[];
 for(const ids of [[artistIDs[0]],null]) {
  const {api,recording,resolve}=competingQQ({smartbox:[123],legacy:[125],legacyDelayMs:30,artist:'English Test',title:'Synthetic (《双轨》影视剧主题曲)'});
  const target=spotifySearchRequest(recording(ids));
  outcomes.push(await api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>resolve(target.creditedArtistIDs)}).then(song=>song?.id??null,error=>error.code??error.message));
 }
 assert.notEqual(outcomes[0],'123');assert.equal(outcomes[0],outcomes[1]);
});
test('slow optional QQ identity work answers as QQ would without the App Remote ID',async()=>{
 // A details-only request that would outlast the 400 ms provider deadline:
 // with an empty identity QQ never makes it; with an identity it is cut off
 // before the deadline. Either way the outcome is the one without the ID.
 for(const [name,options,resolveFn] of [
  ['empty identity, no Smartbox row',{smartbox:[],legacy:[123]},()=>async()=>[]],
  ['identity, incompatible Smartbox row',{smartbox:[124],legacy:[123]},resolve=>resolve],
 ]) {
  const statuses=[];
  for(const ids of [[artistIDs[0]],null]) {
   const {api,recording,resolve}=competingQQ({...options,detailStallMs:{123:600},artist:'English Test'});
   statuses.push((await call(deadlineService(api,resolveFn(resolve)),recording(ids))).statusCode);
  }
  assert.deepEqual(statuses,[409,409],name);
 }
});
test('an unresolved Smartbox batch reads no App Remote identity',async()=>{
 // Smartbox row 124's detail fails, so the batch is unresolved and QQ ends in a
 // mismatch after its legacy search; a 600 ms identity read must not turn that
 // into a timeout under the 400 ms provider deadline.
 const slow=async()=>{await new Promise(done=>setTimeout(done,600));return [];};
 const statuses=[];
 for(const ids of [[artistIDs[0]],null]) {
  const {api,recording}=competingQQ({smartbox:[123,124],legacy:[123],detailUnavailable:[124],artist:'English Test'});
  statuses.push((await call(deadlineService(api,slow),recording(ids))).statusCode);
 }
 assert.deepEqual(statuses,[409,409]);
});
test('Custom mode keeps fresh QQ details that correct a legacy credit',async()=>{
 // The legacy search credits row 123 to another singer; its fresh details
 // credit 'Test', so the complete Custom request matches it exactly even when
 // the identity is empty.
 const {api,custom}=competingQQ({smartbox:[],legacy:[123],legacyCredits:{123:[{id:4,mid:'00000000000004',name:'Someone Else'}]}});
 const target=spotifySearchRequest(custom());
 const song=await api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:async()=>[]});
 assert.equal(song.id,'123');
});
test('optional QQ identity work does not start once its time is spent',async()=>{
 // With time left, the identity admits Smartbox row 123 from its prefetched
 // sheet before the stalled legacy search answers; with the cutoff already
 // passed, QQ reads no identity and answers as it does without the ID.
 let reads=0;
 const outcome=async(ids,providerDeadlineAtMS)=>{
  const {api,recording,resolve}=competingQQ({smartbox:[123],legacyDelayMs:50,artist:'English Test'});
  const target=spotifySearchRequest(recording(ids));
  return api.searchSong(target.artist,target.title,{...target,providerDeadlineAtMS,resolveArtistIdentities:()=>{reads++;return resolve(target.creditedArtistIDs);}})
   .then(song=>song.id,error=>error.code??error.message);
 };
 assert.equal(await outcome([artistIDs[0]],undefined),'123');assert.equal(reads,1);
 reads=0;const spent=await outcome([artistIDs[0]],Date.now());assert.equal(reads,0,'spent time starts no identity read');
 assert.equal(spent,await outcome(null,Date.now()));assert.notEqual(spent,'123');
});
// An App Remote answer QQ admitted through identity evidence saves no QQ
// source hint: QQ re-admits a hint only as it would without the ID, so the
// hint would cost a refused QQ read on every refresh. Seed with an
// ID-admitted acquisition of row 123, then refresh while the legacy search
// answers after 420 ms of a 600 ms provider budget and the identity answers
// empty after 270 ms: no hint read, and both arms give the no-ID answer.
test('an identity-admitted App Remote QQ answer saves no source hint and a refresh answers as without the ID',async()=>{
 const outcomes=[];
 for(const ids of [[artistIDs[0]],null]) {
  const first=competingQQ({smartbox:[123],legacy:[123],artist:'English Test'}),second=competingQQ({smartbox:[],legacy:[123],legacyDelayMs:420,artist:'English Test'});
  let api=first.api,slow=false;
  const service=createMusicRomanizeService({redis:null,getAvailableAPIsFn:()=>[api],providerTimeoutMs:600,
   resolveArtistIdentitiesFn:async value=>{if(!slow)return first.resolve(value);await new Promise(resolve=>setTimeout(resolve,270));return [];},
   resolveArtistDiscoveryFn:async()=>null,logger:{info(){},error(){}},getContextFn:async()=>null,setContextFn:async()=>{},waitUntilFn:()=>{}});
  const seeded=await call(service,first.recording(ids));
  api=second.api;slow=true;
  const res=await call(service,second.recording(ids));
  if(ids) {
   assert.equal(seeded.statusCode,200);assert.equal(String(seeded.body.song.id),'123');
   assert.equal(second.calls.some(keys=>keys.includes('details')&&keys.includes('lyric')),false,'no QQ source hint is read');
  }
  outcomes.push([res.statusCode,res.body?.code??null]);
 }
 assert.deepEqual(outcomes[0],outcomes[1]);assert.deepEqual(outcomes[0],[409,'recording_mismatch']);
});
// A QQ hint saved before that rule (or for another reason) is still admitted
// only as without the ID: getRecording reads no identity for App Remote, so
// it cannot spend the search's time; Custom mode reads it as before.
test('a cached QQ source hint reads no identity for App Remote and is refused as without the ID',async()=>{
 let reads=0;
 const {api,recording,custom,resolve}=competingQQ({artist:'English Test'});
 const counted=target=>({...target,resolveArtistIdentities:()=>{reads++;return resolve(target.creditedArtistIDs);}});
 await assert.rejects(api.getRecording('123',counted(spotifySearchRequest(recording([artistIDs[0]])))),error=>error.code==='recording_mismatch');
 assert.equal(reads,0);
 const {song}=await api.getRecording('123',counted(spotifySearchRequest(custom())));
 assert.equal(song.id,'123');assert.equal(reads,1);
});
// One album holds a solo row and a duet row with the same title and length.
// The incomplete credit cannot tell them apart by score; the duet rule fills
// only where nothing else is admitted, so the solo row is selected whatever
// the IDs, and the duet's sheet is never read (an unavailable or conflicting
// duet sheet cannot reject the solo). The duet alone, or a three-performer
// row, is admitted with every requested name assigned once.
test('a solo row the App Remote ID admits outranks a same-album duet; a duet alone is admitted',async()=>{
 const select=async(rows,options={})=>{
  const {api,recording,resolve}=competingQQ({smartbox:rows,legacy:rows,artist:'English Test',...options}),target=spotifySearchRequest(recording([artistIDs[0]]));
  return api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>resolve(target.creditedArtistIDs)});
 };
 for(const rows of [[123,127],[127,123]])assert.equal((await select(rows)).id,'123',JSON.stringify(rows));
 // The duet at the lower ID, with a conflicting or an unavailable sheet.
 for(const rows of [[127,130],[130,127]])for(const options of [{},{cueConflict:[127]},{lyricUnavailable:[127]}])
  assert.equal((await select(rows,options)).id,'130',JSON.stringify([rows,options]));
 assert.deepEqual((await select([127])).artistAliasEvidence.performers.map(p=>[p.name,p.rule]),[['Test','catalog_artist_identity'],['Guest','additional']]);
 assert.deepEqual((await select([128])).artistAliasEvidence.performers.map(p=>p.rule),['catalog_artist_identity','additional','additional']);
});
// Two performers with distinct singer MIDs that both belong to the observed
// artist's identity give two ways to assign the requested name: ambiguous.
test('an App Remote ID that could name either of two duet performers admits nothing',async()=>{
 const {api,recording,resolve,entity}=competingQQ({smartbox:[129],legacy:[129],artist:'English Test'});
 entity.claims.P10410.push({rank:'normal',mainsnak:{snaktype:'value',datavalue:{value:'0025NhlN2yWrP5'}}});
 const target=spotifySearchRequest(recording([artistIDs[0]]));
 await assert.rejects(api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>resolve(target.creditedArtistIDs)}),{code:'recording_mismatch'});
});
test('before the legacy rows exist QQ never selects a duet: a solo row may still arrive there',async()=>{
 // Smartbox suggests only the duet 127; the same-album solo 130 arrives with the legacy search.
 const select=async options=>{
  const {api,recording,resolve}=competingQQ({artist:'English Test',legacyDelayMs:100,...options}),target=spotifySearchRequest(recording([artistIDs[0]]));
  return api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>resolve(target.creditedArtistIDs)});
 };
 assert.equal((await select({smartbox:[127],legacy:[127,130]})).id,'130');
 // With no solo row anywhere the duet is still admitted, after the legacy rows.
 assert.equal((await select({smartbox:[127],legacy:[127]})).id,'127');
 // Sol's round-4 probe: Smartbox also holds a solo 123 that identity evidence
 // admits but QQ's edition check refuses. The duet still never wins early,
 // and the compatible solo 130 from the legacy rows is selected.
 assert.equal((await select({smartbox:[123,127],legacy:[127,130],rowTitles:{123:'Synthetic (《版本故事》电影主题曲)'}})).id,'130');
});
test('with the legacy search unavailable QQ never selects a duet: the missing rows may hold a solo',async()=>{
 // Sol's round-5 probe: Smartbox suggests only the duet 127 and the legacy
 // search fails, before or after the identity read.
 for(const legacyDelayMs of [0,100]) {
  const {api,recording,resolve}=competingQQ({artist:'English Test',smartbox:[127],legacy:[127,130],legacyUnavailable:true,legacyDelayMs});
  const target=spotifySearchRequest(recording([artistIDs[0]]));
  await assert.rejects(api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>resolve(target.creditedArtistIDs)}),/QQ provider unavailable/,String(legacyDelayMs));
 }
});
test('a solo row QQ has no sheet for still keeps the duet out',async()=>{
 // The exact solo 125 answers 24001 to both sheet requests; the duet 127 is
 // another recording, so QQ answers nothing rather than the duet's sheet.
 const {api,recording,resolve}=competingQQ({artist:'English Test',smartbox:[127],legacy:[125,127],sheetless:[125],legacyDelayMs:80});
 const target=spotifySearchRequest(recording([artistIDs[0]]));
 await assert.rejects(api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>resolve(target.creditedArtistIDs)}),{code:'recording_mismatch'});
});

test('a soundtrack with differently labeled albums still needs QQ singer evidence and the correct edition',async()=>{
 const search=({album='故事 电视剧原声带',ids,interval=120}={})=>{
  const fixture=qqIdentityFixture();
  Object.assign(fixture.recording.metadata,{title:'Synthetic - 《故事》電視劇片尾主題曲',album:'《故事》影視原聲大碟'});
  fixture.detail.album.name=album;fixture.detail.interval=interval;
  const target=appRemoteTarget(fixture,ids);
  return fixture.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>fixture.resolve(target.creditedArtistIDs)});
 };
 const match=await search();
 assert.equal(match.id,'123');
 assert.equal(match.artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);
 for(const changed of [{ids:null},{ids:[artistIDs[1]]},{album:'故事 电影原声带'},{album:'故事 电视剧原声带 (Live)'},{interval:124}])
  await assert.rejects(search(changed),{code:'recording_mismatch'},JSON.stringify(changed));
});

function soundtrackSingle() {
 const f=qqIdentityFixture();
 Object.assign(f.recording.metadata,{album:'Synthetic',duration_ms:120658,observation:'app_remote',artists_complete:false});
 f.entity.labels.native.value='林晓';
 f.detail.singer[0].name='林曉English Test';
 f.detail.singer[0].title='Test'; // The synthetic QRC header uses this display credit.
 f.detail.subtitle='《故事》电视剧插曲';
 f.detail.album.name='故事 电视剧剧情原声带';
 return f;
}
test('QQ can verify both names of a joined credit without treating a partial string as an artist',async()=>{
 const f=soundtrackSingle();
 f.detail.album.name='Synthetic';
 const target=appRemoteTarget(f);
 const search=()=>f.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>f.resolve(target.creditedArtistIDs)});
 const song=await search();
 assert.equal(song.artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);
 assert.equal(song.artistAliasEvidence.source.subtitle,undefined);
 for(const name of ['李明English Test','林晓Other Artist','林晓English Test Band']) {
  f.detail.singer[0].name=name;
  await assert.rejects(search(),{code:'recording_mismatch'},name);
 }
});
test('a Spotify single can use a timed QQ soundtrack with the same artist ID, subtitle work and whole second',async()=>{
 const f=soundtrackSingle(),service=deadlineService(f.api,f.resolve);
 const load=async()=>{
  const res=createMockRes();
  await service(createMockReq({body:{recording:f.recording,options:{lyric_sources_version:3}}}),res);
  return res;
 };
 const res=await load();
 assert.equal(res.statusCode,200);
 const candidate=spotifyMatchEvidence(res.body);
 assert.equal(candidate.id,'123');
 assert.equal(candidate.artistAliasEvidence.policy,QQ_ARTIST_ID_ALIAS_POLICY);
 assert.equal(candidate.subtitle,f.detail.subtitle);
 assert.ok(res.body.lines.some(l=>l.vocalTiming));
 const stored=JSON.parse(JSON.stringify(candidate));
 assert.ok(validSpotifyCandidate(stored,f.recording,res.body));
 for(const subtitle of [undefined,'《别处》电视剧插曲','《故事》电影插曲','《故事》电视剧片尾曲'])
  assert.equal(validSpotifyCandidate({...stored,subtitle},f.recording,res.body),false);
 const requests=f.calls.length;
 const reopened=await load();
 assert.equal(f.calls.length,requests);
 assert.equal(reopened.statusCode,200);
 assert.equal(spotifyMatchEvidence(reopened.body).subtitle,f.detail.subtitle);
});
test('a soundtrack single reopens through the library with the same word cues and no provider lookup',async t=>{
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const f=soundtrackSingle(),load=lyricLoader(deadlineService(f.api,f.resolve));
 let lookups=0;
 const read=async()=>{
  const handler=createSongLibraryHandler({store,loadLyrics:(...args)=>{
   if(++lookups>1)throw new Error('unexpected provider lookup');
   return load(...args);
  },authStore:{authenticate:async()=>({id:'reader-a'}),limit:async()=>{}},logger:{info(){},error(){}}});
  const res=createMockRes();
  await handler(createMockReq({body:{action:'lyrics',recording:f.recording,lyric_sources_version:3},headers:{authorization:'Bearer lyrica_s_fixture'}}),res);
  assert.equal(res.statusCode,200);
  return res.body.document;
 };
 const first=await read(),again=await read();
 assert.equal(lookups,1);
 assert.equal(again.id,first.id);
 assert.equal(again.recordingBinding.requestHash,spotifyRequestHash(f.recording));
 assert.ok(again.response.lines.some(l=>l.vocalTiming));
 assert.deepEqual(again.response.lines,first.response.lines);
});
test('a bare single cannot rescue the wrong QQ soundtrack, edition, duration or performer',async()=>{
 for(const [reason,mutate] of [
  ['other work',f=>{f.detail.subtitle='《他处》电视剧插曲';}],
  ['film adaptation',f=>{f.detail.album.name='故事 电影原声带';}],
  ['missing subtitle',f=>{delete f.detail.subtitle;}],
  ['extra label',f=>{f.detail.subtitle+=' (Live)';}],
  ['different edition',f=>{f.detail.album.name+=' (Live)';}],
  ['album track',f=>{f.recording.metadata.album='Another';}],
  ['clock drift',f=>{f.detail.interval=119;}],
  ['wrong MID',f=>{f.detail.singer[0].mid='0025NhlN2yWrP5';}],
  ['unknown Han',f=>{f.detail.singer[0].name='李明English Test';}],
  ['unknown Latin',f=>{f.detail.singer[0].name='林晓English Test Band';}],
  ['duet',f=>{f.detail.singer.push({id:2,mid:'00000000000002',name:'Guest'});}],
  ['wrong artist ID',f=>{f.recording.metadata.artist_ids=[artistIDs[1]];}],
  ['missing artist ID',f=>{delete f.recording.metadata.artist_ids;}],
 ]) {
  const f=soundtrackSingle();mutate(f);
  const target=spotifySearchRequest(f.recording);
  await assert.rejects(f.api.searchSong(target.artist,target.title,{...target,resolveArtistIdentities:()=>f.resolve(target.creditedArtistIDs)}),{code:'recording_mismatch'},reason);
 }
});
