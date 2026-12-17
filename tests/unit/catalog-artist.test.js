import {createHash} from 'node:crypto';
import {agreesWithTimedWords,agreesAfterReferenceCheck} from '../../api/utils/lyric-alignment.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogDuet,featuredSearchHint,createCatalogArtistResolver,catalogUpgrade,recoverCatalogTiming as recover} from '../../api/utils/catalog-artist.js';
import {buildArtistIdentityEvidence,comparedReleaseEvidence} from '../../api/utils/artist-alias-recovery.js';
import {recordingScore} from '../../api/utils/recording-match.js';
import {spotifySearchRequest} from '../../api/utils/song-library/spotify-recording.js';

const request=spotifySearchRequest({version:3,provider:'spotify',item_id:'123456789ABCDEFGHIJKLM',
 metadata:{origin:'spotify',observation:'app_remote',artists_complete:false,title:'星空',artists:['Moon Ray'],
 artist_ids:['1234567890123456789012'],album:'夜色 (Shades of Night)',duration_ms:206467}});
const titles=['星空','清晨','晚風'];
const catalog=titles.map((title,i)=>({catalog_id:String(32+i),title,album:i?title:'夜色',artist:'Moon Ray',
 duration:206.467+i,isrc:'CN123240000'+i}));
const local=catalog.map(s=>({...s,artist:'月光',artist_ids:['501'],artist_entities:[{id:'501',name:'月光'}]}));
const qq=catalog.map((s,i)=>({source:'qq',id:String(400+i),title:s.title,album:s.album,duration:206+i,artist:'月光',
 creditedArtistNames:['月光'],creditedArtistIDs:['33'],creditedArtistMIDs:['003ABCdef45678']}));
const other=s=>({...s,creditedArtistIDs:['44'],creditedArtistMIDs:['003ABCdef45679']});
function fixture({rows=qq,apple=catalog,native=local}={}) {
 let calls=0;
 const resolve=createCatalogArtistResolver({catalog:{async search(){return apple},async localizedSongs(){return native}}});
 return {calls:()=>calls,lookup:(r=request,refresh=false,compareClock=false)=>resolve(r,{compareClock,apis:[{name:'QQMusicAPI',async searchLyrics(name){
   calls++;assert.equal(name,'月光');return rows;
 }}],signal:new AbortController().signal,refresh})};
}
const build=(links,s=qq[0],r=request)=>buildArtistIdentityEvidence(s,[{id:s.creditedArtistIDs[0],mid:s.creditedArtistMIDs?.[0],name:s.artist}],r,new Map(),links);
test('other titles corroborate a singer across scripts, including a bilingual album and a JSON reopen',async()=>{
 const f=fixture(),links=await f.lookup();assert.equal(links.length,1);
 const proof=build(links);assert.ok(proof);
 const song=JSON.parse(JSON.stringify({...qq[0],artistAliasEvidence:proof}));
 const changed=structuredClone(song);
 changed.artistAliasEvidence.catalog.providers.qq.votes[0].title=request.title;
 assert.equal(recordingScore(changed,request),-1);
 assert.ok(recordingScore(song,request)>=0);
 assert.equal(recordingScore({...song,...other(qq[0])},request),-1);
 assert.equal(recordingScore(song,{...request,creditedArtistIDs:['2234567890123456789012']}),-1);
 assert.equal(recordingScore(song,{...request,recordingItemID:'2234567890123456789012'}),-1);
 assert.equal(build(links,other(qq[0])),null);
 assert.equal(build(links,{...qq[0],duration:207}),null);
 for(const title of ['星空 (Live)','星空 (Remix)','星空 (Cover)','星空 (伴奏版)'])
  assert.equal(build(links,{...qq[0],title}),null);
 assert.equal(build(links,{...qq[0],album:'冬夜'}),null);
 assert.equal(build([...links,{spotifyArtistID:request.creditedArtistIDs[0],qqSingerMIDs:['003ABCdef45679']}]),null);
 await f.lookup();assert.equal(f.calls(),1);await f.lookup(request,true);assert.equal(f.calls(),2);
});
test('a repeated title, target itself, colliding singer or unrelated catalog ID cannot vote twice',async()=>{
 for(const changes of [
  {rows:[qq[0],qq[1],{...qq[1],id:'420'}]}, {rows:[...qq,other(qq[2])]},
  {rows:[qq[0],qq[1],other(qq[2])]}, {native:[local[0],local[1],{...local[2],artist_ids:['77']}]},
  {apple:[catalog[0],catalog[1],{...catalog[2],artist:'Another Singer'}]},
  {apple:[{...catalog[0],duration:228},...catalog.slice(1)]},
  {rows:[qq[0],qq[1],{...qq[2],album:'晚風 (Live)'}]}
 ])assert.deepEqual(await fixture(changes).lookup(),[]);
});
test('unknown artist, duets, wrong version, credits and uncorroborated edition labels abstain',async()=>{
 for(const change of [{creditedArtistIDs:undefined},{creditedArtistNames:['Moon Ray','Other']},{title:'星空 - Live'},
 {isrc:'US1232400001'}, {album:'夜色 (Deluxe Edition)'},{album:'夜色 (Studio Version)'},{album:'夜色 (Bonus Tracks)'}])
  assert.deepEqual(await fixture().lookup({...request,...change}),[]);
});
test('a replacement with equivalent words must also stay with the trusted clock, across line breaks',()=>{
 const base=Array.from({length:16},(_,i)=>({text:'詞'+i,timestamp:4+i*3}));
 const merged=base.flatMap((l,i)=>i%2?[]:[{text:l.text+base[i+1].text,timestamp:l.timestamp+.28}]);
 assert.ok(agreesWithTimedWords(base,merged));
 assert.ok(!agreesWithTimedWords(base,merged.map((l,i)=>i===6?{...l,timestamp:l.timestamp+2}:l)));
 assert.ok(!agreesWithTimedWords(base,merged.map((l,i)=>i===4?{...l,text:'missing'}:l)));
 assert.ok(!agreesWithTimedWords(base.slice(0,3),base.slice(0,3)));
});

import {createSpotifyLyricsService} from '../../api/utils/spotify-lyrics.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
const recording={version:3,provider:'spotify',item_id:request.recordingItemID,
 metadata:{origin:'spotify',observation:'app_remote',artists_complete:false,title:request.title,artists:[request.artist],
 artist_ids:request.creditedArtistIDs,album:request.album,duration_ms:206467}};
const rows=[{text:'山林高遠',timestamp:15},{text:'天色已晚',timestamp:21}];
test('a miss retries the bound provider only, original Spotify credit and public DTO stay intact',async()=>{
 const seen=[],f=fixture();
 const qqApi={name:'QQMusicAPI',supportsVocalTiming:true,async searchSong(artist,title,context){
  const identities=await context.resolveArtistIdentities({signal:context.signal});
  seen.push([artist,context.artistSearchNames,identities.length]);
  if(!context.artistSearchNames)return null;
  const proof=build(identities,qq[0],{...context,artist,title});
  return {...qq[0],artistAliasEvidence:proof};
 },async getLyrics(){return {lines:rows}}};
 const lrc={name:'LRCAPI',async searchSong(artist,title,context){seen.push(['lrc',context.artistSearchNames]);return null}};
 const run=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>[qqApi,lrc],logger:{info(){},error(){}},
  resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,resolveCatalogArtistFn:()=>f.lookup(),
  detectLanguageFn:async()=> 'zh',getProcessorFn:()=>({romanize:async text=>({romanized:text})})});
 const res=createMockRes();
 await run(createMockReq({body:{recording,options:{lyric_sources_version:3}}}),res);
 assert.equal(res.statusCode,200);
 assert.deepEqual(seen,[['Moon Ray',undefined,0],['lrc',undefined],['Moon Ray',['月光'],1]]);
 assert.equal(res.body.song.artist.original,'月光');
 assert.ok(!JSON.stringify(res.body).includes(catalog[1].isrc));
});

const net=qq.map(({creditedArtistMIDs,...s})=>({...s,source:'netease',duration:s.duration+.467,creditedArtistIDs:['100']}));
test('a different given name needs an unambiguous catalog, near-exact recording and two independent performer IDs',async()=>{
 const target={...request,album:'夜色'};
 const renamed=catalog.map(s=>({...s,artist:'Yue Ray'}));
 const lookup=(songs=renamed,netease=net)=>{
   const resolver=createCatalogArtistResolver({catalog:{search:async()=>songs,localizedSongs:async()=>local}});
   return resolver(target,{apis:[{name:'QQMusicAPI',searchLyrics:async()=>qq},
    {name:'NeteaseAPI',searchArtistReleases:async()=>netease}],signal:new AbortController().signal});
 };
 const links=await lookup();assert.equal(links.length,2);
 assert.ok(build([links[0]],qq[0],target));
 assert.ok(build([links[1]],net[0],target));
 assert.deepEqual(await lookup(renamed,[]),[]);
 assert.deepEqual(await lookup(renamed.map(s=>({...s,artist:'Yue Liu'}))),[]);
 assert.deepEqual(await lookup([...renamed,{...catalog[1],artist:'Someone Else'}]),[]);
 assert.deepEqual(await lookup(renamed.map(s=>({...s,duration:s.duration+.22}))),[]);
});
test('the artist on a near-identical cover still has to be the confirmed singer',async()=>{
 const links=await fixture().lookup();
 for(const [id,mid,name] of [['34560','001YVqTF03GDed','回音哥'],['36459079','003ABCdef45678','TTTTTeehom']]) {
  assert.equal(build(links,{...qq[0],artist:name,creditedArtistNames:[name],creditedArtistIDs:[id],creditedArtistMIDs:[mid]}),null);
 }
});
test('catalog timing upgrade can bridge a small duration difference only where words and time agree',async()=>{
 const base=Array.from({length:16},(_,i)=>({text:'今日星期'+i,timestamp:5+8*i}));
 const f=fixture(),links=await f.lookup(request,false,true);
 const provider={...qq[0],album:request.album,duration:208};
 const evidence=build(links,provider);assert.ok(evidence);
 const song={...provider,artistAliasEvidence:evidence};
 const selected={song:{duration:206.467},lyrics:{lines:base}};
 const candidate={song,lyrics:{lines:base}};
 assert.equal(build(await f.lookup(),provider),null);
 assert.ok(catalogUpgrade(selected,candidate,request));
 assert.ok(!catalogUpgrade(null,candidate,request));
 assert.ok(!catalogUpgrade(selected,{song,lyrics:{lines:base.map(l=>({...l,timestamp:l.timestamp+5}))}},request));
 assert.equal(build(links,{...provider,duration:210}),null);
});

test('ordinary karaoke needs no catalog calls and a divergent retry cannot displace a readable result',async()=>{
 const input={...recording,metadata:{...recording.metadata,album:'夜色'}};
 const plain=Array.from('水月山河清風明月落葉秋霜', (text,i)=>({text,timestamp:12+i*10}));
 for(const mode of ['already measured','equivalent','divergent','unavailable']) {
  let checked=0;
  const resolve=createCatalogArtistResolver({catalog:{search:async()=>catalog,localizedSongs:async()=>local}});
  const lrc={name:'LRCAPI',searchSong:async()=>({...request,id:'52',source:'lrclib',album:'夜色'}),getLyrics:async()=>({lines:plain})};
  const api={name:'QQMusicAPI',supportsVocalTiming:true,searchLyrics:async()=>qq,
   async searchSong(artist,title,context){
    if(mode==='already measured')return {...qq[0],artist,creditedArtistNames:[artist]};
    if(!context.artistSearchNames)return null;
    const s={...qq[0],duration:208};
    const ids=await context.resolveArtistIdentities({signal:context.signal});
    return {...s,artistAliasEvidence:build(ids,s,{artist,title,...context})};
   },
   async getLyrics(){
    const lines=plain.map(({text,timestamp},i)=>{
     const start=timestamp+(mode==='divergent'&&i===8?5:0),end=start+1;
     const cue={text,utf16Start:0,utf16Length:1,start,end};
     return {text,timestamp:start,vocalTiming:{end,segments:[{...cue,syllables:[cue]}]}};
    });
    return {source:'qq',songId:'400',durationResolution:1,lines,timingSource:{source:'qq:400:qrc',revision:'a'.repeat(64)}};
   }};
  const run=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>[api,lrc],hedgeDelayMs:0,logger:{info(){},error(){}},
   resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
   resolveCatalogArtistFn:(r,opts)=>{checked++;if(mode==='unavailable')throw new Error('offline');return resolve(r,opts)},
   detectLanguageFn:async()=> 'zh',getProcessorFn:()=>({romanize:async text=>({romanized:text})})});
  const res=createMockRes();
  await run(createMockReq({body:{recording:input,options:{lyric_sources_version:3}}}),res);
  assert.equal(res.statusCode,200,mode);
  assert.equal(checked,mode==='already measured'?0:1,mode);
  assert.equal(String(res.body.song.id),['already measured','equivalent'].includes(mode)?'400':'52',mode);
 }
});

const duetRequest={...request,album:'夜色'};
const duet={...qq[0],artist:'月光 & 小雨',creditedArtistNames:['月光','小雨'],creditedArtistIDs:['33','44'],
 creditedArtistMIDs:['003ABCdef45678','003ABCdef45679']};
const featured=[{...catalog[0],title:'星空 (feat. 小雨)',album:'夜色 - EP'},...catalog.slice(1)];
const releases=[duet,qq[1],{...qq[2],duration:209}];
const duetLinks=(row=duet,apple=featured,rows=releases,r=duetRequest)=>{
 const resolve=createCatalogArtistResolver({catalog:{async search(){return apple},async localizedSongs(){
  return apple.map(s=>({...s,artist_ids:['501'],artist_entities:[{id:'501',name:s.artist}]}));
 }}});
 return resolve(r,{duet:catalogDuet(row,r),apis:[{name:'QQMusicAPI',async searchLyrics(){return rows}}],signal:new AbortController().signal});
};
const buildDuet=(links,s=duet,r=duetRequest)=>buildArtistIdentityEvidence(s,s.creditedArtistNames.map((name,i)=>
 ({name,id:s.creditedArtistIDs[i],mid:s.creditedArtistMIDs[i]})),r,new Map(),links);
test('an omitted guest needs an exact independent featured credit and two other solo releases',async()=>{
 const links=await duetLinks();assert.equal(links.length,1);
 const evidence=buildDuet(links);assert.ok(evidence);
 const saved=JSON.parse(JSON.stringify({...duet,artistAliasEvidence:evidence}));
 assert.ok(recordingScore(saved,duetRequest)>=0);
 for(const change of [{creditedArtistNames:['月光','小星']},{creditedArtistIDs:['33','66']},{creditedArtistMIDs:['003ABCdef45678','003ABCdef45670']},
  {id:'412'},{album:'群星'},{duration:207},{title:'星空 (Live)'},{artist:'月光'}]) {
   assert.equal(recordingScore({...saved,...change},duetRequest),-1);
   assert.equal(buildDuet(links,{...duet,...change}),null);
 }
 assert.equal(buildDuet([...links,{spotifyArtistID:request.creditedArtistIDs[0],qqSingerMIDs:['003ABCdef45670']}]),null);
 assert.equal(recordingScore(saved,{...duetRequest,creditedArtistsComplete:true}),-1);
});
test('another guest, missing evidence, a clock mismatch or a competing singer cannot verify a duet',async()=>{
 for(const title of ['星空','星空 (feat. 夜雨)','星空 (Live) (feat. 小雨)','星空 (feat. 小雨 & 晴天)']) {
  assert.deepEqual(await duetLinks(duet,[{...featured[0],title},...featured.slice(1)]),[]);
 }
 for(const rows of [releases.slice(0,2),[...releases,other(releases[1])],[duet,releases[1],other(releases[2])],
  [duet,releases[1],{...releases[2],duration:210}]])assert.deepEqual(await duetLinks(duet,featured,rows),[]);
 for(const r of [{...duetRequest,creditedArtistsComplete:true},{...duetRequest,duration:206.61},
  {...duetRequest,album:'另一个版本'}])assert.deepEqual(await duetLinks(duet,featured,releases,r),[]);
});

test('a quick NetEase reply can suggest a search, but only fresh QQ IDs can verify it',async()=>{
 const song={...duet,source:'netease',duration:duetRequest.duration,creditedArtistNames:[request.artist,'小雨']};
 const hint=featuredSearchHint(song,duetRequest,'月光');
 assert.deepEqual(hint,{name:'月光',guest:'小雨'});
 for(const change of [{duration:216},{artist:'月光 & 小星'},{album:'群星'},{source:'qq'}])
  assert.equal(featuredSearchHint({...song,...change},duetRequest,'月光'),null);
 const localized=featured.map(s=>({...s,artist_ids:['501'],artist_entities:[{id:'501',name:s.artist}]}));
 const run=(id,rows=releases)=>{
  const duplicate={...localized[0],title:'星空 (feat. Rain)',artist_ids:[id],artist_entities:[{id,name:request.artist}]};
  const resolve=createCatalogArtistResolver({catalog:{search:async()=>featured,localizedSongs:async()=>[...localized,duplicate]}});
  return resolve(duetRequest,{duet:hint,apis:[{name:'QQMusicAPI',searchLyrics:async()=>rows}],signal:new AbortController().signal});
 };
 assert.ok(buildDuet(await run('501')));
 assert.deepEqual(await run('502'),[]);
 assert.deepEqual(await run('501',releases.slice(1)),[]);
 assert.deepEqual(await run('501',[...releases,{...duet,id:'405'}]),[]);
 assert.deepEqual(await run('501',[{...duet,creditedArtistIDs:['55','44']},...releases.slice(1)]),[]);
});
test('a verified guest can replace line timing but cannot displace a conflicting measured performance',async()=>{
 const song={...duet,artistAliasEvidence:buildDuet(await duetLinks())};
 const lines=Array.from('風吹落葉天高雲淡明月照海',(text,i)=>{
  const start=15+i*10,end=start+1,cue={text,utf16Start:0,utf16Length:1,start,end};
  return {text,timestamp:start,vocalTiming:{end,segments:[{...cue,syllables:[cue]}]}};
 });
 const timed={song,lyrics:{source:'qq',songId:song.id,durationResolution:1,lines,
  timingSource:{source:'qq:'+song.id+':qrc',revision:'a'.repeat(64)}}};
 const lineOnly={song,lyrics:{lines:rows}};
 assert.equal(catalogUpgrade(lineOnly,timed,duetRequest),true);
 assert.equal(catalogUpgrade(timed,timed,duetRequest),true);
 assert.equal(catalogUpgrade(null,lineOnly,duetRequest),false);
 const different=structuredClone(timed);
 different.lyrics.lines.reverse();
 assert.equal(catalogUpgrade(different,timed,duetRequest),false);
});
test('a fast NetEase duet can lead to QQ only after independent verification and sheet agreement',async()=>{
 const input={...recording,metadata:{...recording.metadata,album:'夜色'}};
 const sheet=(source,text)=>{
  const lines=Array.from(text,(text,i)=>{
   const start=15+i*10,end=start+1,cue={text,utf16Start:0,utf16Length:1,start,end};
   return {text,timestamp:start,vocalTiming:{end,segments:[{...cue,syllables:[cue]}]}};
  });
  const songId=source==='qq'?'400':'42',format=source==='qq'?'qrc':'yrc';
  return {source,songId,lines,timingSource:{source:source+':'+songId+':'+format,revision:'a'.repeat(64)}};
 };
 const text='風吹落葉天高雲淡明月照海';
 for(const words of [text,'秋風落葉天高雲淡明月照海','abcdefghijkl']){
  let hint;
  const api={name:'QQMusicAPI',supportsVocalTiming:true,searchLyrics:async()=>releases,
   async searchSong(artist,title,context){
    if(!context.artistSearchNames)return null;
    const links=await context.resolveArtistIdentities({signal:context.signal});
    return {...duet,artistAliasEvidence:buildDuet(links)};
   },getLyrics:async()=>sheet('qq',text)};
  const netease={name:'NeteaseAPI',supportsVocalTiming:true,async searchSong(artist,title,ctx){
   ctx.onVerifiedArtistCredits({names:['月光'],aliases:[artist]});
   return {...duet,source:'netease',id:'42',duration:duetRequest.duration,creditedArtistNames:[artist,'小雨']};
  },getLyrics:async()=>sheet('netease',words)};
  const resolver=createCatalogArtistResolver({catalog:{search:async()=>featured,localizedSongs:async()=>local}});
  const run=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>[netease,api],logger:{info(){},error(){}},
   resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
   resolveCatalogArtistFn:(r,opts)=>{hint=opts.duet;return resolver(r,opts)},
   detectLanguageFn:async()=> 'zh',getProcessorFn:()=>({romanize:async text=>({romanized:text})})});
  const res=createMockRes();
  await run(createMockReq({body:{recording:input,options:{lyric_sources_version:3}}}),res);
  assert.equal(res.statusCode,200);
  assert.deepEqual(hint,{name:'月光',guest:'小雨'});
  assert.equal(String(res.body.song.id),words===text?'400':'42',words);
 }
});

test('joined storefront title and album travel together for the target and two other releases',async()=>{
 const apple=catalog.map((s,i)=>({...s,title:['Stars','Morning','Breeze'][i],album:['Night','Sunrise','Wind'][i]}));
 const links=await fixture({apple}).lookup();
 assert.ok(build(links));
 assert.equal(links[0].catalog.anchor.title,'星空');
 assert.equal(build(links,{...qq[0],id:qq[1].id}),null);
 for(const change of [{isrc:'CN1232400009'},{duration:250},{title:'清晨 (Live)'},{artist_ids:['555']},
   {title:'清晨 (feat. 另一位)'},{album:'Another release'}]){
   const native=local.with(1,{...local[1],...change});
   assert.deepEqual(await fixture({apple,native}).lookup(),[]);
 }
 // No cross-storefront mixing, even though both labels belong to the same item.
 assert.deepEqual(await fixture({apple,rows:qq.with(2,{...qq[2],album:'Wind'})}).lookup(),[]);
 assert.deepEqual(await fixture({apple}).lookup({...request,album:'Night'}),[]);
 assert.deepEqual(await fixture({apple:apple.with(0,{...apple[0],title:'Stars (Live)'})}).lookup(),[]);
 assert.deepEqual(await fixture({apple:apple.with(0,{...apple[0],title:'另一首歌'})}).lookup(),[]);
 assert.deepEqual(await fixture({apple:apple.with(0,{...apple[0],artist:'Someone Else'})}).lookup(),[]);
 assert.deepEqual(await fixture({apple:apple.with(0,{...apple[0],artist_ids:['777']})}).lookup(),[]);
 assert.deepEqual(await fixture({apple:apple.with(0,{...apple[0],content_rating:'clean'}),
    native:local.with(0,{...local[0],content_rating:'explicit'})}).lookup(),[]);
});
test('a translation cannot turn the target or a repeated release into an independent vote',async()=>{
 const apple=catalog.map((s,i)=>({...s,title:['Stars','Morning','Breeze'][i]}));
 for(const title of ['星空','清晨','星空 (《某劇》電視劇插曲)']){
   const native=local.with(2,{...local[2],title}),rows=qq.with(2,{...qq[2],title});
   assert.deepEqual(await fixture({apple,native,rows}).lookup(),[]);
 }
 const extra={...catalog[0],catalog_id:'900',title:'Another translation'};
 assert.deepEqual(await fixture({apple:[...apple,extra],native:[...local,{...local[0],catalog_id:'900'}]}).lookup(),[]);
});
test('a named TV song can use the bare QQ listing on the same soundtrack and clock',async()=>{
 const works=['山河','故鄉','冬日'];
 const apple=catalog.map((s,i)=>({...s,title:s.title+' (電視劇《'+works[i]+'》插曲)',album:'《'+works[i]+'》影視原聲大碟 - EP'}));
 const rows=qq.map((s,i)=>({...s,album:works[i]+' 电视剧原声带'}));
 const r={...request,title:'星空 - 电视剧《山河》插曲',album:'《山河》影视原声大碟'};
 const native=local.map((s,i)=>({...s,title:apple[i].title,album:apple[i].album}));
 const links=await fixture({apple,native,rows}).lookup(r,false,true);
 const evidence=build(links,rows[0],r);
 assert.ok(evidence);
 const reopened=JSON.parse(JSON.stringify({...rows[0],artistAliasEvidence:evidence}));
 assert.ok(recordingScore(reopened,r)>=0);
 for(const change of [{album:'山河 电影原声带'},{album:'另一部 电视剧原声带'},{title:'星空 (Live)'},
  {title:'星空 (feat. 另一位)'},{title:'星空 (电视剧《别的》插曲)'},{duration:207},{creditedArtistIDs:['55']}]){
   assert.equal(build(links,{...rows[0],...change},r),null);
   assert.equal(recordingScore({...reopened,...change},r),-1);
 }
 for(const change of [{album:'故鄉 电影原声带'},{title:'清晨 (Live)'},{album:'另外 电视剧原声带'}])
   assert.deepEqual(await fixture({apple,native,rows:rows.with(1,{...rows[1],...change})}).lookup(r),[]);
});

const exactRequest={...request,album:catalog[0].album};
const english={...catalog[0],artist_ids:['501'],artist_entities:[{id:'501',name:request.artist}]};
async function creditFor({us=[catalog[0]],tw=[english,local[0]],r=exactRequest,identities=[],compareAlbums=false}={}) {
 let credit;
 const resolve=createCatalogArtistResolver({catalog:{search:async()=>us,localizedSongs:async()=>tw}});
 await resolve(r,{apis:[{name:'QQMusicAPI'}],signal:AbortSignal.timeout(1000),identities,compareAlbums,onLocalizedCredit:v=>{credit=v;}});
 return credit;
}
test('two labels for one solo recording supply a native query without an artist-wide link',async()=>{
 const credit=await creditFor();
 assert.equal(credit?.nativeName,'月光');
 for(const source of [qq[0],{...net[0],id:400}]){
  const proof=build([credit],source,exactRequest);
  assert.ok(proof);
  const stored=JSON.parse(JSON.stringify({...source,artistAliasEvidence:proof}));
  assert.ok(recordingScore(stored,exactRequest)>=0);
  for(const change of [{creditedArtistIDs:['79']},{artist:'他人'},{album:'夜色2'},{title:'星空 (Live)'},{duration:205}])
   assert.equal(recordingScore({...stored,...change},exactRequest),-1);
  for(const change of [{recordingItemID:'1234567890123456789012'},{creditedArtistIDs:['123456789ABCDEFGHIJKLM']},{creditedArtistsComplete:true}])
   assert.equal(recordingScore(stored,{...exactRequest,...change}),-1);
  stored.artistAliasEvidence.catalog.nativeName='他人';
  assert.equal(recordingScore(stored,exactRequest),-1);
 }
 for(const change of [{artist:'他人',creditedArtistNames:['他人']},{duration:207},{album:'夜色2'},{isrc:'GB1232400001'},{creditedArtistMIDs:[]}])
  assert.equal(build([credit],{...qq[0],...change},exactRequest),null);
 assert.equal(build([credit,{spotifyArtistID:request.creditedArtistIDs[0],qqSingerMIDs:['003ABCdef45679']}],qq[0],exactRequest),null);
});
test('a same-reading title spelling stands for the played title only on the played release and clock',async()=>{
 // Spotify 7qvKev82EYzkOsqJgvM4ea prints 飄洋過海來看你; QQ 108785412 prints 漂洋过海来看你.
 const played='飄洋過海',r={...exactRequest,title:played},label=s=>({...s,title:played});
 const row={...qq[0],title:'漂洋过海'};
 const changes=[{album:'夜色2'},{duration:205},{title:'漂羊过海'},{title:'漂洋过湖'},{title:'飄洋過湖'},{title:'漂洋过海 (Live)'}];
 const credit=await creditFor({us:[label(catalog[0])],tw:[label(english),label(local[0])],r});
 assert.equal(credit?.nativeName,'月光');
 const apple=catalog.with(0,label(catalog[0])),native=local.with(0,label(local[0]));
 const links=await fixture({apple,native}).lookup(r);
 assert.equal(links.length,1);
 for(const evidence of [[credit],links]){
  const proof=build(evidence,row,r);
  assert.ok(proof);
  assert.ok(recordingScore(JSON.parse(JSON.stringify({...row,artistAliasEvidence:proof})),r)>=0);
  for(const change of changes){
   assert.equal(build(evidence,{...row,...change},r),null,JSON.stringify(change));
   assert.equal(recordingScore({...row,...change,artistAliasEvidence:proof},r),-1,JSON.stringify(change));
  }
 }
 // Without a performer proof the spelling admits nothing.
 assert.equal(recordingScore(row,r),-1);
});
test('ambiguous localized artists, editions, guests and incompatible releases cannot bridge a credit',async()=>{
 const alternative={...local[0],catalog_id:'319',artist:'另人',artist_ids:['999'],artist_entities:[{id:'999',name:'另人'}]};
 const duplicate={...catalog[0],catalog_id:'319'};
 assert.ok(await creditFor({us:[catalog[0],duplicate],tw:[english,local[0],{...english,catalog_id:'319'},{...local[0],catalog_id:'319'}]}));
 for(const patch of [{artist_ids:['88']},{artist_entities:[]},{title:'星空 (Live)'},{title:'星空 (feat. 日光)'},{album:'白天'},
   {isrc:'GB1232400001'},{content_rating:'explicit'},{duration:206.6},{catalog_id:'111'}])
  assert.equal(await creditFor({tw:[english,{...local[0],...patch}],r:{...exactRequest,explicit:false}}),undefined);
 for(const tw of [[local[0]],[english,local[0],alternative,{...english,catalog_id:'319',artist_ids:['999'],artist_entities:[{id:'999',name:english.artist}]}],
  [english,local[0],{...alternative,catalog_id:'32'}]])
  assert.equal(await creditFor({us:[catalog[0],duplicate],tw}),undefined);
 for(const r of [{...exactRequest,artist:'Other Ray',creditedArtistNames:['Other Ray']},request])
  assert.equal(await creditFor({r}),undefined);
});
test('localized name order requires a matching recording and two whole names',async()=>{
 const r={...exactRequest,artist:'Ray Moon',creditedArtistNames:['Ray Moon']};
 assert.ok(await creditFor({r}));
 assert.equal(await creditFor({r:{...r,duration:r.duration+.1}}),undefined);
 assert.equal(await creditFor({r:{...r,artist:'R Moon',creditedArtistNames:['R Moon']}}),undefined);
});
async function catalogTrial({kind='headings',format,nominate=false,apple}={}) {
 const input={...recording,metadata:{...recording.metadata,album:'夜色'}};
 const resolve=createCatalogArtistResolver({catalog:apple??{search:async()=>[catalog[0]],localizedSongs:async()=>[english,local[0]]}});
 const {extra,ref,witness}=comparisonFixture(),seen=[],sheets=[];
 ref[2].text=ref[2].text.replace('春','冬');
 if(kind==='headings')addHeadings(ref);
 if(kind==='repeat')ref[5].text='星空明月'+ref[5].text;
 const provider=(name,{song,lyrics})=>({name,supportsVocalTiming:true,async searchSong(artist,title,ctx){
  if(name==='QQMusicAPI')seen.push([artist,ctx.artistSearchNames]);
  if(!ctx.artistSearchNames){
   if(nominate)ctx.onUnmatchedDuet(duet);
   return null;
  }
  const ids=await ctx.resolveArtistIdentities({signal:ctx.signal});
  return {...song,artistAliasEvidence:build(ids,song,{...ctx,artist,title})};
 },getLyrics:async()=>{sheets.push(name);return lyrics;}});
 const lrc={name:'LRCAPI',searchSong:async(artist,title,ctx)=>{
  assert.equal(ctx.artistSearchNames,undefined);return {...exactRequest,id:'22',source:'lrclib',artist,title};
 },getLyrics:async()=>({source:'lrclib',lines:ref})};
 const apis=[provider('QQMusicAPI',extra),lrc];
 if(kind==='repeat')apis.push(provider('NeteaseAPI',witness));
 let formatted=false,duetHint;
 const run=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>apis,logger:{info(){},error(){}},
  resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
  resolveCatalogArtistFn:async(r,opts)=>{
   if(!nominate)return resolve(r,opts);
   duetHint=opts.duet;
   opts.onLocalizedCredit(await creditFor());
   return [];
  },
  detectLanguageFn:async()=> 'zh',getProcessorFn:()=>({romanize:async text=>{
   if(text==='月光'){formatted=true;if(format)return {romanized:await format()};}
   return {romanized:text};
  }})});
 const res=createMockRes();
 await run(createMockReq({body:{recording:input,options:{lyric_sources_version:3}}}),res);
 assert.equal(res.statusCode,200);
 return {body:res.body,seen,sheets,ref,timed:extra.lyrics,formatted,duetHint};
}

test('Spotify can search a verified native name with the observed ID and take measured words over an imprecise line sheet',async()=>{
 const {seen,body,ref,timed}=await catalogTrial({kind:'ordinary'});
 assert.deepEqual(seen,[[request.artist,undefined],[request.artist,['月光']]]);
 assert.equal(body.song_details.source_id,'400');
 assert.ok(!JSON.stringify(body).includes(english.isrc));
 const credit=await creditFor(),extra={song:qq[0],lyrics:timed};
 assert.equal(catalogUpgrade({lyrics:{lines:ref}},extra,exactRequest,credit),true);
 assert.equal(catalogUpgrade({lyrics:{lines:ref}},extra,exactRequest),false);
 assert.equal(catalogUpgrade({lyrics:{lines:ref.slice().reverse()}},extra,exactRequest,credit),false);
 assert.equal(catalogUpgrade({lyrics:{lines:ref.map(l=>({...l,timestamp:l.timestamp+4}))}},extra,exactRequest,credit),false);
 assert.equal(catalogUpgrade({song:qq[0],lyrics:timed},{song:qq[0],lyrics:{...timed,lines:timed.lines.slice().reverse()}},exactRequest,credit),false);
});

import {NeteaseAPI} from '../../api/music-apis/netease.js';
import {fixtureAPI} from '../helpers/artist-alias-recovery.js';
test('a missing NetEase profile on another album cannot veto the exact localized recording or excuse a same-album tie',async()=>{
 const credit=await creditFor();
 const track={id:401,name:'星空',album:{name:'夜色'},artists:[{name:'月光',id:100}],duration:206467};
 for(const [album,grant,ok] of [['冬夜',credit,true],['冬夜',undefined,false],['冬夜',{},false],['夜色',credit,false]]){
  const cover={...track,id:402,artists:[{name:'余音',id:101}],album:{name:album}};
  const {api}=fixtureAPI(NeteaseAPI,{songs:[track,cover],profiles:{100:track.artists[0]}});
  const context={...exactRequest,artistSearchNames:['月光'],localizedCredit:grant,resolveArtistIdentities:async()=>[credit]};
  const song=await api.searchSong(request.artist,request.title,context).catch(error=>{
   assert.equal(error.code,'recording_mismatch');return null;
  });
  assert.equal(song?.id??null,ok?401:null,album+': '+JSON.stringify(grant)?.slice(0,12));
 }
});
test('a numeric NetEase ID cannot vote for the target under its string spelling',async()=>{
 const resolve=createCatalogArtistResolver({catalog:{search:async()=>catalog,localizedSongs:async()=>local}});
 const links=await resolve(request,{apis:[{name:'NeteaseAPI',searchArtistReleases:async()=>net}],signal:AbortSignal.timeout(1000)});
 assert.equal(links.length,1);
 assert.equal(build(links,{...net[0],id:Number(net[1].id)}),null);
});

import {createArtistIdentityResolver} from '../../api/utils/artist-identities.js';
import {artistIDs,identityFixture} from '../helpers/artist-identities.js';
test('a third romanization must belong to the observed public Spotify artist',async()=>{
 const r={...exactRequest,artist:'Zhang Yusheng',creditedArtistIDs:[artistIDs[0]],creditedArtistNames:['Zhang Yusheng']};
 const identities=await createArtistIdentityResolver(identityFixture())([artistIDs[0]]);
 const artist='Tom Chang',us=[{...catalog[0],artist}];
 const tw=[{...english,artist,artist_entities:[{id:'501',name:artist}]},
  {...local[0],artist:'張雨生',artist_entities:[{id:'501',name:'張雨生'}]}];
 assert.equal(await creditFor({r,us,tw}),undefined);
 assert.ok(await creditFor({r,us,tw,identities}));
 assert.equal(await creditFor({r,us,tw,identities:[{...identities[0],spotifyArtistID:artistIDs[1]}]}),undefined);
});
test('line-only uncertainty permits one outlying start in twenty but never a shifted passage',()=>{
 const lines=Array.from({length:20},(_,i)=>({text:'春來了'+i,timestamp:5*i}));
 const shift=n=>lines.map((l,i)=>({...l,timestamp:l.timestamp+(i>9&&i<=9+n?4:0)}));
 assert.ok(!agreesWithTimedWords(lines,shift(1)));
 assert.ok(agreesWithTimedWords(lines,shift(1),{lineReference:true}));
 assert.ok(!agreesWithTimedWords(lines,shift(2),{lineReference:true}));
});

import {createArtistDiscoveryResolver} from '../../api/utils/artist-discovery.js';
import {discoveryFixture,recording as discoveredTrack} from '../helpers/artist-discovery.js';
test('the catalog retry retains a conflicting QQ singer MID learned through MusicBrainz',async()=>{
 const f=discoveryFixture();
 f.entity.claims.P10410=[{rank:'normal',mainsnak:{snaktype:'value',datavalue:{value:'001123456789AB'}}}];
 const {title,album,artists:[artist]}=discoveredTrack.metadata;
 const us={...catalog[0],title,album,artist,duration:207.84};
 const tw=[artist,'陳芳語'].map(name=>({...us,artist:name,artist_ids:['501'],artist_entities:[{id:'501',name}]}));
 const seen=[];
 const api={name:'QQMusicAPI',supportsVocalTiming:true,async searchSong(artist,title,context){
  if(!context.localizedCredit)return null;
  const ids=await context.resolveArtistIdentities();
  const row={...qq[0],title,album,duration:207,artist:'陳芳語',creditedArtistNames:['陳芳語']};
  seen.push(build(ids,row,{artist,title,...context}));
  return null;
 }};
 const svc=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>[api],logger:{info(){},error(){}},
  resolveArtistIdentitiesFn:async()=>[],detectLanguageFn:async()=>'zh',
  resolveArtistDiscoveryFn:createArtistDiscoveryResolver({fetchFn:f.fetchFn,rateGate:async()=>{},appleCatalog:null}),
  resolveCatalogArtistFn:createCatalogArtistResolver({catalog:{search:async()=>[us],localizedSongs:async()=>tw}})});
 await svc(createMockReq({body:{recording:discoveredTrack,options:{lyric_sources_version:3}}}),createMockRes());
 assert.deepEqual(seen,[null]);
});

import {makeDocument} from '../../api/utils/song-library/document.js';
import {spotifyMatchEvidence,validSpotifyCandidate} from '../../api/utils/song-library/spotify-recording.js';

async function releaseTrial({referenceLines,lineCount=12,detailCover,playbackTitle=recording.metadata.title,catalogAlbum,playbackAlbum='夜色',ordinaryHit=false,pronoun=false,provider='netease',change={},shift=0,words=false,plain=false,conflict=false,
  outage=false,ambiguous=false,noReference=false,drift=false,withLink=false,otherReleases=[],otherDuration=undefined,afterSearch=()=>{},midDrift=false,hang,slowFormat}={}) {
 const input={...recording,metadata:{...recording.metadata,title:playbackTitle,album:playbackAlbum}};
 const lines=Array.from({length:lineCount},(_,i)=>{
  const text=(pronoun?'你':'星')+'空明月春夏秋冬日'+(i%10),start=15+i*(lineCount===12?13:8);
  return {text,timestamp:start};
 });
 const ref={source:'lrclib',lines:referenceLines?.(lines)??lines};
 const base=provider==='kugou'?{source:provider,artist:'月光',title:'星空',duration:206.467}:provider==='qq'?{...qq[0],qqMID:'00000000000400'}:net[0];
 const row={...base,id:'400',...(provider==='kugou'?{}:{album:'夜色 (精選)'}),...change};
 const observed=[],reads=[];
 const timed=id=>({source:provider,songId:id,timingSource:{source:provider+':'+id+':'+({qq:'qrc',netease:'yrc',kugou:'krc'})[provider],revision:'a'.repeat(64)},
  lines:lines.map((line,i)=>{
   const text=words?line.text.replace('星空','大海'):line.text,start=line.timestamp+shift;
   const cues=Array.from(text,(text,j)=>({text,utf16Start:j,utf16Length:1,start:start+j*.1,end:start+(j+1)*.1}));
   return {text,timestamp:start,vocalTiming:{end:start+1,segments:cues.map(c=>({...c,syllables:[c]}))}};
  })});
 const api={name:({qq:'QQMusicAPI',netease:'NeteaseAPI',kugou:'KugouAPI'})[provider],supportsVocalTiming:true,
  async searchSong(artist,title,ctx) {
   observed.push(artist);
   if(provider==='kugou')return artist==='月光'?row:null;
   if(ctx.onAlternateReleases){
    ctx.onAlternateReleases([...otherReleases.map(album=>({...row,album,duration:otherDuration??row.duration,id:'8'+otherReleases.indexOf(album)})),row,{...row,id:'401',...(ambiguous?{creditedArtistIDs:['999']}:{})}]);
    afterSearch();
    if(ordinaryHit)return {...row,creditedArtistNames:exactRequest.creditedArtistNames};
   }
   return null;
  },
  async getRecording(id,context) {
   const {signal}=context;
   reads.push(id);
   if(detailCover!==undefined) {
    const detail={id:+id,name:row.title,ar:[{id:100,name:row.artist}],al:{name:row.album},dt:row.duration*1000,originCoverType:detailCover};
    const adapter=new NeteaseAPI();
    adapter.getLyrics=async()=>timed(id);
    return adapter.getRecording(id,{...context,fetchFn:async()=>new Response(JSON.stringify({code:200,songs:[detail]}))});
   }
   if(hang)return new Promise((_,reject)=>signal.addEventListener('abort',()=>{hang(id);reject(signal.reason);},{once:true}));
   if(outage)throw Error('offline');
   const album=id.startsWith('8')?otherReleases[Number(id.slice(1))]:row.album;
   return {song:{...row,id,album,duration:id.startsWith('8')&&otherDuration!==undefined?otherDuration:row.duration,...(midDrift?{qqMID:'00000000000999'}:{}),...(drift?{creditedArtistIDs:['500']}: {})},
    lyrics:plain||id!=='400'?{source:provider,lines}:timed(id)};
  },getLyrics:async id=>timed(id)};
 const lrc={name:'LRCAPI',searchSong:async(artist,title)=>noReference?null:{...exactRequest,id:'22',source:'lrclib',artist,title,album:playbackAlbum},
  getLyrics:async()=>ref};
 const apis=[api,lrc];
 if(provider==='kugou')apis.push({name:'QQMusicAPI',supportsVocalTiming:true,searchSong:async()=>null});
 const svc=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>apis,hedgeDelayMs:0,providerTimeoutMs:hang||slowFormat?75:6000,logger:{info(){},error(){}},
  resolveArtistIdentitiesFn:async()=>conflict?[{spotifyArtistID:request.creditedArtistIDs[0],neteaseArtistIDs:['900']}]:[],
  resolveArtistDiscoveryFn:async()=>null,resolveCatalogArtistFn:async(r,opts)=>{
   if(catalogAlbum) {
    const edition=x=>({...x,title:playbackTitle,album:catalogAlbum});
    return createCatalogArtistResolver({catalog:{search:async()=>[edition(english)],localizedSongs:async()=>[edition(local[0]),edition(english)]}})(r,opts);
   }
   opts.onLocalizedCredit(await creditFor());
   return withLink?fixture().lookup(exactRequest):[];
  },detectLanguageFn:async()=>'zh',getProcessorFn:()=>({romanize:async text=>{
   if(slowFormat&&text==='月光'){slowFormat.called=true;await slowFormat.promise;}
   return {romanized:text};
  }})});
 const open=async()=>{const res=createMockRes();await svc(createMockReq({body:{recording:input,options:{lyric_sources_version:3}}}),res);return res.body;};
 const body=await open(),again=await open();
 return {body,again,observed,reads,input,proof:JSON.parse(JSON.stringify(spotifyMatchEvidence(body)))};
}

test('a compared native release can break a duplicate tie and reopen only on its original Spotify observation',async()=>{
 for(const provider of ['netease','qq','kugou']){
  const {body,again,input,proof,observed,reads}=await releaseTrial({provider});
  assert.equal(body.song_details.source_id,'400',provider);
  assert.equal(again.song_details.source_id,'400');
  assert.equal(body.song_details.source,provider);
  assert.ok(body.metadata.lyric_timing);
  assert.equal(JSON.stringify(body).includes(english.isrc),false);
  if(provider==='kugou')assert.deepEqual(observed,['Moon Ray','月光']);
  else assert.deepEqual(reads.sort(),['400','401']);
  assert.ok(validSpotifyCandidate(proof,input,body));
  const doc=JSON.parse(JSON.stringify(makeDocument(input,body,body.metadata.selection_revision)));
  assert.ok(validSpotifyCandidate(doc.requestEvidence.candidate,input,doc.response));
  const changed=structuredClone(doc.response);
  changed.song.album='Another album';
  assert.equal(validSpotifyCandidate(proof,input,changed),false);
  delete doc.response.metadata.lyric_timing;
  assert.equal(validSpotifyCandidate(proof,input,doc.response),false);
  for(const change of [{artist:'他人'},{id:'928'},{album:'偽造'},{creditedArtistIDs:['600']},{duration:201}])
   assert.equal(validSpotifyCandidate({...proof,...change},input,body),false);
  assert.equal(validSpotifyCandidate(proof,{...input,item_id:'223456789ABCDEFGHIJKLM'},body),false);
  proof.artistAliasEvidence.catalog.nativeName='他人';
  assert.equal(validSpotifyCandidate(proof,input,body),false);
 }
});
test('equivalent new-songs compilation captions permit sheet comparison only on the same release',async()=>{
 const playbackAlbum='Live Like 42 (新曲+精選)';
 for(const [provider,playback,album] of [
  ['qq',playbackAlbum,'Live Like 42 新歌+精选'],
  ['netease','星河 新歌 + 精选','星河（新曲＋精選）'],
  ['qq','星河 - 新曲 + 精選','星河 [新歌+精选]']
 ]){
  const {body,proof,input}=await releaseTrial({provider,playbackAlbum:playback,catalogAlbum:playback,change:{album}});
  assert.equal(body.song_details.source_id,'400',album);
  assert.ok(body.metadata.lyric_timing);
  const saved=JSON.parse(JSON.stringify(makeDocument(input,body,body.metadata.selection_revision)));
  assert.ok(validSpotifyCandidate(saved.requestEvidence.candidate,input,saved.response));
  assert.equal(validSpotifyCandidate({...proof,album:album+' (Live)'},input,body),false);
 }
 for(const [playback,album,opts] of [
  [playbackAlbum,'Other 新歌+精选'],[playbackAlbum,'Live Like 42'],[playbackAlbum,'Live Like 42 新歌+2000~2008精选'],
  [playbackAlbum,'Live Like 42 (新歌+精选 Remastered)'],[playbackAlbum,'Live Like 42 現場 新歌+精选'],
  [playbackAlbum,'Live Like 42 (Radio Edit) 新歌+精选'],['星河 (唱片40系列)','星河'],
  [playbackAlbum,'Live Like 42 新歌+精选',{words:true}],[playbackAlbum,'Live Like 42 新歌+精选',{shift:4}],
  [playbackAlbum,'Live Like 42 新歌+精选',{drift:true}],[playbackAlbum,'Live Like 42 新歌+精选',{midDrift:true}]
 ]){
  const {body}=await releaseTrial({provider:'qq',playbackAlbum:playback,catalogAlbum:playback,change:{album},...opts});
  assert.equal(body.song_details.source_id,'22',album);
 }
});

test('a verified QQ reissue keeps its original measured sheet across small transcription edits',async()=>{
 const referenceLines=lines=>lines.map((l,i)=>({...l,text:'妳'+l.text.slice(1)+(i===3?'啊啊':'')}));
 const {body,proof,input}=await releaseTrial({provider:'qq',referenceLines,pronoun:true});
 assert.equal(body.song_details.source_id,'400');
 assert.ok(body.lines.every(l=>l.original.startsWith('你')&&!l.original.includes('啊')));
 assert.ok(validSpotifyCandidate(proof,input,body));
 assert.equal((await releaseTrial({provider:'qq',pronoun:true,referenceLines,shift:4})).body.song_details.source_id,'22');
});

test('comparisons leave the original line sheet intact on disagreement, ambiguous performers or unavailable reads',async()=>{
 for(const opts of [{shift:2},{words:true},{plain:true},{outage:true},{conflict:true},{ambiguous:true},{drift:true},
   {change:{artist:'他人'}},{change:{duration:205.7}},{change:{title:'星空 (Live)'}},{change:{album:'夜色 (Sped Up)'}},{change:{album:'夜色 (重錄版)'}},{change:{isrc:'GB1232400001'}},
   {change:{creditedArtistNames:['月光','星光']}},{provider:'qq',withLink:true,change:{creditedArtistMIDs:['003ABCdef45679']}},
   {provider:'kugou',change:{artist:'月光 & 星光'}},{provider:'kugou',shift:3}]) {
  const {body}=await releaseTrial(opts);
  assert.equal(body.song_details.source_id,'22',JSON.stringify(opts));
 }
 const {reads,body}=await releaseTrial({noReference:true});
 assert.equal(body.song_details,undefined);assert.deepEqual(reads,[]);
});

import {qqIdentityFixture} from '../helpers/qq-artist-identity.js';
test('a completed native search offers alternate release IDs while the normal artist admission still refuses',async()=>{
 const credit=await creditFor(),song={id:401,name:'星空',album:{name:'夜色 (精選)'},artists:[{name:'月光',id:100}],duration:206467};
 const ne=fixtureAPI(NeteaseAPI,{songs:[song,{...song,id:402,originCoverType:2}],profiles:{100:song.artists[0]}}).api;
 const f=qqIdentityFixture();f.legacyOnly();
 Object.assign(f.detail,{name:'星空',title:'星空',interval:206,singer:[{id:33,mid:qq[0].creditedArtistMIDs[0],name:'月光'}]});
 f.detail.album.name='夜色 (精選)';
 for(const [api,expected] of [[ne,['401']],[f.api,['123']]]){
  let seen;
  const ctx={...exactRequest,artistSearchNames:['月光'],localizedCredit:credit,resolveArtistIdentities:async()=>[credit],
    onAlternateReleases:rows=>{seen=rows.map(r=>String(r.id));}};
  const result=await api.searchSong(request.artist,request.title,ctx).catch(e=>{assert.equal(e.code,'recording_mismatch');return null;});
  assert.equal(result,null);
  assert.deepEqual(seen,expected);
 }
});
test('a large reissue family ranks close labels before a bounded comparison, never truncating a performer conflict',async()=>{
 const otherReleases=['春','夏','秋','冬'];
 const {body,reads}=await releaseTrial({otherReleases});
 assert.equal(body.song_details.source_id,'400');
 assert.equal(reads.length,3);
 const refused=await releaseTrial({otherReleases,ambiguous:true});
 assert.equal(refused.body.song_details.source_id,'22');
 assert.deepEqual(refused.reads,[]);
});

test('an optional comparison must leave time to return the original line sheet',async t=>{
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 const {body,reads}=await releaseTrial({afterSearch:()=>{now+=15_500;}});
 assert.deepEqual(reads,[]);
 assert.equal(body.song_details.source_id,'22');
});

test('a refused QQ song MID or a material release label cannot be revived by a lyric match',async()=>{
 for(const opts of [{midDrift:true},...['Example Monophonic','Example Stereophonic','Example SpedUp 1.2x','Example - Unknown'].map(album=>({change:{album}}))]){
  const {body}=await releaseTrial({provider:'qq',...opts});
  assert.equal(body.song_details.source_id,'22',JSON.stringify(opts));
 }
});
test('a conflicting QQ Smartbox and legacy song MID is excluded from alternate releases',async()=>{
 const f=qqIdentityFixture({legacyMID:'00000000000999'}),credit=await creditFor(),seen=[];
 Object.assign(f.detail,{name:'星空',title:'星空',interval:206,singer:[{id:33,mid:qq[0].creditedArtistMIDs[0],name:'月光'}]});
 f.detail.album.name='夜色 (精選)';
 const ctx={...exactRequest,artistSearchNames:['月光'],localizedCredit:credit,resolveArtistIdentities:async()=>[credit],
   onAlternateReleases:rows=>seen.push(...rows.map(x=>x.id))};
 await f.api.searchSong(request.artist,request.title,ctx).catch(e=>assert.equal(e.code,'recording_mismatch'));
 assert.deepEqual(seen,[]);
});
test('delivery retains the formatted line sheet when alternate reads or formatting hang',async()=>{
 const stopped=[],start=performance.now();
 const {body}=await releaseTrial({hang:id=>stopped.push(id)});
 assert.equal(body.song_details.source_id,'22');
 assert.deepEqual(stopped.sort(),['400','401']);
 assert.ok(performance.now()-start<2000);
 const slow=Promise.withResolvers();
 try {
  const result=await Promise.race([releaseTrial({slowFormat:slow}),new Promise(resolve=>setTimeout(()=>resolve(null),1500).unref())]);
  assert.equal(slow.called,true);
  assert.equal(result?.body.song_details.source_id,'22');
 }finally{slow.resolve();}
});

test('a bilingual listing on another album can only nominate its own release for a line comparison',async()=>{
 const catalogAlbum='另一張唱片',opts={catalogAlbum,change:{album:catalogAlbum}};
 for(const provider of ['qq','netease']){
  const {body,again,proof,input}=await releaseTrial({...opts,provider});
  assert.equal(body.song_details.source_id,'400');
  assert.equal(again.song_details.source_id,'400');
  assert.ok(validSpotifyCandidate(proof,input,body));
  assert.equal(build([proof.artistAliasEvidence],proof,exactRequest),null);
  assert.equal(recordingScore({...proof,album:'陌生唱片'},exactRequest),-1);
  const changed=structuredClone(proof);
  changed.artistAliasEvidence.catalog.native.album='其他';
  assert.equal(recordingScore(changed,exactRequest),-1);
 }
 for(const change of [{ordinaryHit:true,change:{album:'陌生唱片'}},{change:{album:'陌生唱片'}},{shift:4},{words:true},{ambiguous:true},
  {provider:'kugou'},{conflict:true},{plain:true},{catalogAlbum:'另一張唱片 (Remix)',change:{album:'另一張唱片 (Remix)'}}]){
  const {body}=await releaseTrial({...opts,...change});
  assert.equal(body.song_details.source_id,'22',JSON.stringify(change));
 }
 assert.deepEqual((await releaseTrial({...opts,noReference:true})).reads,[]);
 for(const [playbackAlbum,id] of [['「月光」數位專輯','400'],['「月光 (Remix)」數位專輯','22'],
  ['「月光」現場專輯','22'],['「月光」數位專輯 (Live)','22'],['「月光 Live」數位專輯','22']]){
  assert.equal((await releaseTrial({...opts,playbackAlbum})).body.song_details.source_id,id,playbackAlbum);
 }
});

test('localized QQ release binds the exact work and role across title, single and subtitle',async()=>{
 for(const [title,album,providerAlbum,subtitle] of [
  ['星空 (劇集《山河》片尾曲)','星空 (劇集 "山河" 片尾曲)','星空','《山河》 电视剧片尾曲'],
  ['星空 - 電視劇《山河》主題曲','電視劇《山河》影視原聲帶','山河 电视剧影视原声带','《山河》电视剧主题曲'],
  ['星空 (《山河》電影插曲)','星空 (《山河》電影插曲)','星空','《山河》电影插曲']
 ]) {
  const r={...exactRequest,title,album};
  const label=s=>({...s,title,album:album+' - Single'});
  const credit=await creditFor({us:[label(english)],tw:[label(english),label(local[0])],r});
  assert.ok(credit);
  const row={...qq[0],album:providerAlbum,subtitle};
  const admit=s=>build([credit],s,{...r,localizedCredit:credit});
  const proof=admit(row);
  assert.ok(proof,title);
  assert.equal(proof.source.subtitle,subtitle);
  const cached=JSON.parse(JSON.stringify({...row,artistAliasEvidence:proof}));
  assert.ok(recordingScore(cached,r)>=0);
  assert.equal(build([],row,r),null);
  for(const change of [{subtitle:undefined},{subtitle:subtitle.replace('山河','山河2')},
    {subtitle:subtitle.replace(/(电视剧|电影)/,x=>x==='电影'?'电视剧':'电影')},
    {subtitle:subtitle.replace(/(片尾曲|主题曲|插曲)/,'片头曲')},{subtitle:subtitle+' (Live)'},
    {album:'星空 (Live)'},{album:'山河2 电视剧影视原声带'},{album:'山河 电影影视原声带'},
    {title:'星空 (Live)'},{duration:207},{artist:'同名',creditedArtistNames:['同名']},{source:'netease'}]){
   assert.equal(admit({...row,...change}),null,JSON.stringify(change));
   assert.equal(recordingScore({...cached,...change},r),-1,JSON.stringify(change));
  }
  assert.equal(recordingScore({...cached,subtitle:' '+subtitle},r),-1);
 }
});

test('a localized QQ release can number its episode, place its medium or file its single differently',async()=>{
 for(const {title,album,row,changes,subtitle} of [
  // A live episode: Han or Arabic episode numbers and a repeated live marker.
  {title:'星空 - Live',album:'星夜音乐会.老友记 (第十期 live)',row:{title:'星空 (Live)',album:'星夜音乐会·老友记 第10期'},
   changes:[{album:'星夜音乐会·老友记 第11期'},{album:'星夜音乐会·老友记 第1期'},{album:'星夜音乐会 第10期'},{title:'星空'},{album:'星夜音乐会·老友记 第10集'}]},
  // The medium before the quoted work on Spotify, after the work on QQ.
  {title:'星空',album:'电视剧《山河》原声带',row:{title:'星空',album:'山河 电视剧原声带',subtitle:'《山河》电视剧插曲'},
   changes:[{album:'山河 电影原声带'},{album:'山河2 电视剧原声带'},{album:'山河 电视剧原声大碟'},{title:'星空 (Live)'}]},
  // A self-titled single on Spotify, filed on the soundtrack with the description as QQ's subtitle.
  {title:'星空 (《山河》影视剧角色主题曲)',album:'星空 (《山河》影视剧角色主题曲)',subtitle:'《山河》影视剧角色主题曲',
   row:{title:'星空',album:'山河 影视原声带',subtitle:'《山河》影视剧角色主题曲'},
   changes:[{subtitle:undefined},{subtitle:'《山河》影视剧插曲'},{subtitle:'《山河2》影视剧角色主题曲'},{album:'山河2 影视原声带'},{album:'山河'},{title:'星空 (Live)'}]}
 ]) {
  const r={...exactRequest,title,album};
  const label=s=>({...s,title,album:album===title?album+' - Single':album});
  const credit=await creditFor({us:[label(english)],tw:[label(english),label(local[0])],r});
  assert.ok(credit,title);
  const source={...qq[0],...row},admit=s=>build([credit],s,{...r,localizedCredit:credit});
  const proof=admit(source);
  assert.ok(proof,title);
  assert.equal(proof.source.subtitle,subtitle);
  const cached=JSON.parse(JSON.stringify({...source,artistAliasEvidence:proof}));
  assert.ok(recordingScore(cached,r)>=0,title);
  assert.equal(build([],source,r),null);
  for(const change of [...changes,{duration:207},{artist:'同名',creditedArtistNames:['同名']}]) {
   assert.equal(admit({...source,...change}),null,title+' '+JSON.stringify(change));
   assert.equal(recordingScore({...cached,...change},r),-1,title+' '+JSON.stringify(change));
  }
 }
});

test('a second soundtrack description cannot be hidden by repeating the same work',async()=>{
 const title='星空 (劇集《山河》片尾曲)(《山河》電影插曲)';
 const r={...exactRequest,title,album:title},label=s=>({...s,title,album:title});
 const credit=await creditFor({us:[label(english)],tw:[label(english),label(local[0])],r});
 assert.ok(credit);
 const row={...qq[0],album:'星空',subtitle:'《山河》电视剧片尾曲'};
 assert.equal(build([credit],row,{...r,localizedCredit:credit}),null);
});

test('only fresh QQ details can confirm a theme single omitted from the search row',async()=>{
 const r={...exactRequest,title:'Synthetic (劇集《山河》片尾曲)',album:'Synthetic (劇集 "山河” 片尾曲)'};
 const label=s=>({...s,title:r.title,album:r.album});
 const credit=await creditFor({us:[label(english)],tw:[label(english),label(local[0])],r});
 const lookup=async subtitle=>{
  const f=qqIdentityFixture();
  f.legacyOnly();
  Object.assign(f.detail,{title:'Synthetic',name:'Synthetic',interval:206,subtitle});
  f.detail.singer[0].name='月光';
  f.detail.singer[0].title='Test';
  f.detail.album.name='Synthetic';
  f.echoSongName('Synthetic');
  return f.api.searchSong(r.artist,r.title,{...r,localizedCredit:credit,artistSearchNames:['月光'],resolveArtistIdentities:async()=>[credit]});
 };
 const selected=await lookup('《山河》电视剧片尾曲');
 assert.equal(selected.artistAliasEvidence.source.subtitle,'《山河》电视剧片尾曲');
 for(const subtitle of [undefined,'《山河》电影片尾曲','《山河》电视剧片头曲','《山河2》电视剧片尾曲']){
  await assert.rejects(lookup(subtitle),{code:'recording_mismatch'});
 }
});

test('an ID-verified QQ theme retains the work, role and medium after a stored reopen',async()=>{
 const f=qqIdentityFixture();
 f.detail.subtitle='《山河》电视剧主题曲';
 f.detail.album.name='山河 电视剧影视原声带';
 const r={...spotifySearchRequest(f.recording),title:'Synthetic - 電視劇《山河》主題曲',album:'電視劇《山河》影視原聲帶'};
 const song=await f.api.searchSong(r.artist,r.title,{...r,resolveArtistIdentities:()=>f.resolve(r.creditedArtistIDs)});
 const cached=JSON.parse(JSON.stringify(song));
 assert.ok(recordingScore(cached,r)>=0);
 for(const change of [{subtitle:undefined},{subtitle:'《山河》电视剧插曲'},{album:'山河2 电视剧影视原声带'},{duration:121}]){
  assert.equal(recordingScore({...cached,...change},r),-1);
 }
});

test('catalog singer votes still require a matching QQ subtitle for a self-titled single',async()=>{
 const r={...request,title:'星空 (劇集《山河》片尾曲)',album:'星空 (劇集《山河》片尾曲)'};
 const lead=s=>({...s,title:r.title,album:r.album});
 const apple=[lead(catalog[0]),...catalog.slice(1)],native=[lead(local[0]),...local.slice(1)];
 const links=await fixture({apple,native}).lookup(r);
 assert.equal(links[0]?.qqID,'33');
 assert.ok(links[0].catalog.anchor);
 const row={...qq[0],album:'星空',subtitle:'《山河》电视剧片尾曲'};
 const proof=build(links,row,r);
 assert.equal(proof?.source.subtitle,row.subtitle);
 const saved=JSON.parse(JSON.stringify({...row,artistAliasEvidence:proof}));
 assert.ok(recordingScore(saved,r)>=0);
 for(const change of [{subtitle:'《山河》电视剧插曲'},{subtitle:undefined},{creditedArtistIDs:['55']},{album:'另一张'}]){
  assert.equal(build(links,{...row,...change},r),null);
  assert.equal(recordingScore({...saved,...change},r),-1);
 }
});

test('the compilation comparison refreshes only eligible album responses',async()=>{
 const keys=[];
 const run=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>[],logger:{info(){},error(){}},
  resolveArtistIdentitiesFn:async()=>[],resolveCatalogArtistFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
  observeResponseKeyFn:key=>keys.push(key)});
 for(const [album,artist] of [['星河 (新曲+精選)','Moon Ray'],['星河 新歌 + 精选','Moon Ray'],
  ['「星河 (新曲+精選)」數位專輯','Moon Ray'],['星河 (新曲+精選)','月光'],['星河','Moon Ray'],['星河 (新曲+精選 Remix)','Moon Ray']]){
  const input={...recording,metadata:{...recording.metadata,artists:[artist],album}};
  await run(createMockReq({body:{recording:input}}),createMockRes());
 }
 assert.deepEqual(keys.map(key=>key.includes(':compilation-1')),[true,true,true,false,false,false]);
});

test('Spotify refreshes theme response keys for ID-only and localized credits',async()=>{
 const keys=[];
 const run=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>[],logger:{info(){},error(){}},
  resolveArtistIdentitiesFn:async()=>[],resolveCatalogArtistFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,
  observeResponseKeyFn:key=>keys.push(key)});
 for(const [artist,title] of [['月光','星空 (劇集《山河》片尾曲)'],['Moon Ray','星空 - 电视剧《山河》插曲'],['Moon Ray','星空']]){
  const input={...recording,metadata:{...recording.metadata,artists:[artist],title}};
  await run(createMockReq({body:{recording:input}}),createMockRes());
 }
 assert.deepEqual(keys.map(key=>key.includes(':qq-theme-1')),[true,true,false]);
 assert.deepEqual(keys.map(key=>key.includes(':catalog-artist-9')),[false,true,true]);
});

test('only the verified named soundtrack can connect a generic soundtrack caption to a bare QQ song',async()=>{
 const r={...exactRequest,title:'星空 (《山河》電視劇插曲)',album:'《山河》原聲大碟'};
 const label=s=>({...s,title:r.title,album:r.album+' - EP'});
 const credit=await creditFor({us:[label(english)],tw:[label(english),label(local[0])],r});
 assert.ok(credit);
 const row={...qq[0],album:'山河 电视剧原声带'};
 const proof=build([credit],row,{...r,localizedCredit:credit});
 assert.ok(proof);
 assert.ok(recordingScore({...row,artistAliasEvidence:JSON.parse(JSON.stringify(proof))},r)>=0);
 for(const change of [{album:'山河 原声大碟'},{album:'另一部 电视剧原声带'},{album:'山河 电影原声带'},{title:'星空 (Live)'},
   {duration:207},{title:'星空 (feat. 另一位)'},{album:'山河 电视剧原声带 (特别版)'},{artist:'另一人',creditedArtistNames:['另一人']}]){
  assert.equal(build([credit],{...row,...change},{...r,localizedCredit:credit}),null);
  assert.equal(recordingScore({...row,...change,artistAliasEvidence:proof},r),-1);
 }
 assert.equal(build([],row,r),null);
});

test('another release requires one unambiguous item across storefronts and never overrides the played album',async()=>{
 const edition=(item,change={})=>({...item,album:'第二張',catalog_id:'400',...change});
 const us=[edition(english)],tw=[edition(english),edition(local[0])],opts={us,tw,compareAlbums:true};
 const lead=await creditFor(opts);
 assert.equal(lead?.catalog.kind,'comparison-recording');
 const {ref,reference,extra}=comparisonFixture();
 addHeadings(ref);
 assert.equal(recover(reference,[extra],exactRequest,lead),null);
 assert.equal(await creditFor({us,tw}),undefined);
 for(const change of [{album:'第三張'},{isrc:'CN1232400888'},{duration:207},{artist_ids:['502']},{title:'星空 (Live)'}]){
  assert.equal(await creditFor({...opts,tw:[tw[0],{...tw[1],...change}]}),undefined);
 }
 const other={catalog_id:'401',isrc:'CN1232400999'};
 assert.equal(await creditFor({...opts,us:[...us,edition(english,other)],tw:[...tw,edition(english,other),edition(local[0],other)]}),undefined);
 const primary=await creditFor({...opts,us:[...us,english],tw:[...tw,english,local[0]]});
 assert.equal(primary.catalog.kind,'localized-recording');
 assert.equal(primary.catalog.native.id,english.catalog_id);
});

function comparisonFixture(){
 const lines=Array.from({length:32},(_,i)=>{
  const text='星空明月春夏秋冬'+String(i).padStart(2,'0'),start=5+5*i;
  const cues=Array.from(text,(text,j)=>({text,utf16Start:j,utf16Length:1,start:start+j*.1,end:start+(j+1)*.1}));
  return {text,timestamp:start,vocalTiming:{end:start+1,segments:cues.map(c=>({...c,syllables:[c]}))}};
 });
 const ref=lines.map(({text,timestamp})=>({text,timestamp}));
 const extra={song:qq[0],lyrics:{source:'qq',songId:'400',lines,timingSource:{source:'qq:400:qrc',revision:'a'.repeat(64)}}};
 const witness={song:net[0],lyrics:{source:'netease',lines:structuredClone(ref)}};
 const reference={song:{source:'lrclib'},lyrics:{lines:ref}};
 return {reference,ref,extra,witness};
}
const insert=(rows,i,text)=>rows.splice(i,0,{timestamp:rows[i-1].timestamp+1,text});
function addHeadings(ref){
 for(const [i,label] of [[30,'Eden＋曉光：'],[20,'Eden+曉光:'],[10,'Eden:'],[1,'曉光：']])insert(ref,i,label);
}
test('the catalog hedge delivers only QQ words and timing, even when NetEase confirms the repeat last',async()=>{
 for(const kind of ['headings','repeat']){
  const {body,sheets,timed}=await catalogTrial({kind});
  assert.deepEqual(sheets,kind==='repeat'?['QQMusicAPI','NeteaseAPI']:['QQMusicAPI']);
  assert.equal(body.song_details.source,'qq');
  assert.equal(body.metadata.lyric_timing.source,'qq:400:qrc');
  assert.deepEqual(body.lines.map(l=>l.original),timed.lines.map(l=>l.text));
 }
});
test('a duet nomination or a format that drops or delays timing leaves the line reference intact',async()=>{
 const {body,duetHint,formatted,sheets}=await catalogTrial({nominate:true});
 assert.ok(duetHint);
 assert.deepEqual(sheets,['QQMusicAPI']);
 assert.equal(formatted,false);
 assert.equal(body.song_details.source_id,'22');
 const slow=Promise.withResolvers();
 try {
  for(const format of [()=> 'x'.repeat(161000),()=>slow.promise]){
   const trial=await catalogTrial({format});
   assert.equal(trial.formatted,true);
   assert.equal(trial.body.song_details.source_id,'22');
   assert.equal(trial.body.metadata.lyric_timing,undefined);
  }
 }finally{slow.resolve('moon');}
});
test('a pair of recurring singer headings may be omitted only by the exact catalog recording',async()=>{
 const {reference,ref,extra,witness}=comparisonFixture(),credit=await creditFor();
 addHeadings(ref);
 const original=structuredClone([reference,extra]);
 assert.equal(agreesWithTimedWords(ref,extra.lyrics.lines,{lineReference:true}),false);
 const match=(c=extra,r=reference,v=credit)=>recover(r,[c],exactRequest,v);
 assert.equal(match(),extra);
 assert.deepEqual([reference,extra],original);
 assert.equal(match(extra,reference,null),null);
 assert.equal(match({...extra,song:{...extra.song,artistAliasEvidence:{catalog:{duet:true}}}}),null);
 assert.equal(match({...extra,lyrics:{...extra.lyrics,timingSource:{...extra.lyrics.timingSource,corroboration:{}}}}),null);
 const second={song:witness.song,lyrics:{...extra.lyrics,source:'netease',timingSource:{...extra.lyrics.timingSource,source:'netease:400:yrc'}}};
 assert.equal(match(second),second);
 assert.equal(recover(reference,[extra,second],exactRequest,credit),null);
 const mixed=structuredClone(reference);
 mixed.lyrics.lines[3].text='星空明月'+mixed.lyrics.lines[3].text;
 assert.equal(recover(mixed,[extra,witness],exactRequest,credit),null);
 mixed.lyrics.lines[3].text=ref[3].text;
 insert(mixed.lyrics.lines,6,'Yeah yeah');
 assert.equal(match(extra,mixed),null);
 assert.equal(match({...extra,song:{...extra.song,duration:205}}),null);
 assert.equal(match({...extra,song:{...extra.song,album:'清晨'}}),null);
 assert.equal(match({...extra,lyrics:{...extra.lyrics,partial:true}}),null);
 assert.equal(match({...extra,lyrics:{...extra.lyrics,timingSource:null}}),null);
 assert.equal(match(extra,{...reference,song:net[0]}),null);
 ref[0].vocalTiming=extra.lyrics.lines[0].vocalTiming;
 assert.equal(match(),null);
 delete ref[0].vocalTiming;
 for(const change of ['曉光','明月：','曉光：春夏']){ref[1].text=change;assert.equal(match(),null,change)}
 ref[1].text='曉光：';
 for(let i=0;i<4;i++)insert(ref,15,'Eden:');
 assert.equal(match(),null);
});
test('only a tightly timed single in-line repeat confirmed independently can be collapsed',async()=>{
 const {reference,ref,extra,witness}=comparisonFixture(),credit=await creditFor();
 ref[5].text='星空明月'+ref[5].text;
 ref[15].text=ref[15].text.replace('星','天');
 const match=(other=witness)=>recover(reference,[extra,other],exactRequest,credit);
 assert.equal(match(),extra);
 assert.equal(recover(reference,[witness,extra],exactRequest,credit),extra);
 assert.equal(recover(reference,[extra],exactRequest,credit),null);
 assert.equal(match({...witness,song:qq[0]}),null);
 assert.equal(match({...witness,lyrics:{...witness.lyrics,partial:true}}),null);
 assert.equal(match({...witness,song:{...net[0],artist:'別人'}}),null);
 witness.lyrics.lines[5].timestamp+=4;
 assert.equal(match(),null);
 witness.lyrics.lines[5].timestamp-=4;
 witness.lyrics.lines[5].text=ref[5].text;
 assert.equal(match(),null);
 witness.lyrics.lines[5].text=extra.lyrics.lines[5].text;
 ref[4].timestamp+=2;
 assert.equal(match(),null);
 ref[4].timestamp-=2;
 ref[8].text='星空明月'+ref[8].text;
 assert.equal(match(),null);
 ref[8].text=extra.lyrics.lines[8].text;
 ref[5].text='天空明月'+extra.lyrics.lines[5].text;
 assert.equal(match(),null);
 ref.splice(5,1,ref[6],ref[6]);
 assert.equal(match(),null);
});
test('omitted vocal sounds require all remaining words and clocks, and never excuse a missing refrain',async()=>{
 const {reference,ref,extra}=comparisonFixture(),credit=await creditFor();
 for(const word of ['Oh oh oh','yeah yeah','ooh whoo','OH','yeah','oh'])insert(ref,ref.length,word);
 const match=()=>recover(reference,[extra],exactRequest,credit);
 assert.equal(match(),extra);
 const split=extra.lyrics.lines.flatMap((l,i)=>i!==4?l:[{text:l.text.slice(0,4),timestamp:l.timestamp},{text:l.text.slice(4),timestamp:l.timestamp+.4}]);
 assert.equal(agreesAfterReferenceCheck(ref,split),true);
 ref[8].text=ref[8].text.replace('星','天');
 assert.equal(match(),null);
 ref[8].text=extra.lyrics.lines[8].text;
 ref[17].timestamp+=3;
 assert.equal(match(),null);
 ref[17].timestamp-=3;
 for(const word of ['who','oh dear','yeah 好','星空明月春夏秋冬31']){
  ref.at(-1).text=word;assert.equal(match(),null,word);
 }
 ref.at(-1).text='oh';
 for(let i=0;i<4;i++)insert(ref,ref.length,'oh');
 assert.equal(match(),null);
});

test('an exact bilingual recording can verify the public native credit when one Latin spelling is missing',async()=>{
 const f=identityFixture(),id=artistIDs[0];
 f.entities.Q101.aliases.en.push({language:'en',value:'Tom'});
 Object.assign(f.entities.Q102,{labels:f.entities.Q101.labels,aliases:f.entities.Q101.aliases});
 const otherID=await createArtistIdentityResolver(f)([artistIDs[1]]);
 assert.equal(otherID[0].spotifyArtistID,artistIDs[1]);
 const identities=await createArtistIdentityResolver(f)([id]);
 assert.deepEqual(otherID[0].names,identities[0].names);
 // Keep both signatures valid when testing the native-name check on reopen.
 delete f.entities.Q101.labels.zh;
 const [withoutNative]=await createArtistIdentityResolver(f)([id]);
 assert.deepEqual(withoutNative.names,identities[0].names.filter(n=>n!=='张雨生'));
 const fingerprint=proof=>createHash('sha256').update(JSON.stringify(proof,(_,v)=>
  v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
 const native={...local[0],artist:'張雨生',artist_entities:[{id:'501',name:'張雨生'}]};
 const check=(spotify,artist,changes={})=>{
  const r={...exactRequest,artist:spotify,creditedArtistNames:[spotify],creditedArtistIDs:[id]};
  const us=[{...catalog[0],artist}],tw=[{...english,artist,artist_entities:[{id:'501',name:artist}]},native];
  return creditFor({r,us,tw,identities,...changes});
 };
 const source={...qq[0],artist:native.artist,creditedArtistNames:[native.artist]};
 for(const [spotify,artist] of [['Tom Chang','Chang Yu Sheng'],['Tom Zhang','Tom']]){
  const r={...exactRequest,artist:spotify,creditedArtistNames:[spotify],creditedArtistIDs:[id]};
  const grant=await check(spotify,artist);
  assert.equal(grant?.nativeName,native.artist);
  assert.equal(build([grant,{spotifyArtistID:id,qqSingerMIDs:['003ABCdef45679']}],source,r),null);
  const proof=build([grant],source,r);
  assert.ok(proof);
  const saved=JSON.parse(JSON.stringify({...source,artistAliasEvidence:proof}));
  assert.ok(recordingScore(saved,r)>=0);
  assert.equal(recordingScore(saved,{...r,creditedArtistIDs:[artistIDs[1]]}),-1);
  const e=saved.artistAliasEvidence;
  assert.equal(fingerprint(e.catalog),e.fingerprint);
  e.catalog.identity=withoutNative;
  e.fingerprint=fingerprint(e.catalog);
  assert.equal(recordingScore(saved,r),-1);
  const second=s=>({...s,catalog_id:'399',isrc:'CN1232400099'});
  const row={...english,artist,artist_entities:[{id:'501',name:artist}]};
  const both={us:[row,second(row)],tw:[row,native,second(row),second(native)]};
  assert.ok(await check(spotify,artist,{us:both.us.slice(1),tw:both.tw.slice(2)}));
  assert.equal(await check(spotify,artist,both),undefined);
  for(const changes of [{identities:[]},{identities:otherID},
    {r:{...r,duration:r.duration+.1}},{r:{...r,album:'另一个版本'},compareAlbums:true},
    {tw:[{...english,artist,artist_entities:[{id:'501',name:artist}]},local[0]]},
    {us:[{...catalog[0],artist,artist_ids:['999']}]}])
   assert.equal(await check(spotify,artist,changes),undefined);
 }
 for(const [spotify,artist] of [['Another Singer','Tom'],['Another Tom','Tom'],['Thomas Lee','Tom'],['Tom Lee','Thom'],['Tom Jackson','Tom'],['Tom Zhang','To M']])
  assert.equal(await check(spotify,artist),undefined);
});

test('a translated album alone on the same bilingual item can verify the artist',async()=>{
 const r=exactRequest;
 const labels=(album='Shades of Night - EP')=>({us:[{...catalog[0],album}],tw:[{...english,album},local[0]]});
 const credit=await creditFor(labels());
 assert.equal(credit?.nativeName,'月光');
 const saved=JSON.parse(JSON.stringify({...qq[0],artistAliasEvidence:build([credit],qq[0],r)}));
 assert.ok(saved.artistAliasEvidence);
 assert.ok(recordingScore(saved,r)>=0);
 assert.equal(recordingScore({...saved,album:'另一张专辑'},r),-1);
 for(const album of ['另一张专辑','Shades of Night (Live)','Shades of Night (Remix)'])
  assert.equal(await creditFor(labels(album)),undefined);
 for(const change of [{album:'别的专辑'},{title:'另一首歌'},{artist_ids:['502']},{duration:206.8},{isrc:'CN1232400002'}])
  assert.equal(await creditFor({...labels(),tw:[labels().tw[0],{...local[0],...change}]}),undefined);
 assert.equal(await creditFor({...labels(),tw:[english,local[0]]}),undefined);
 assert.equal(await creditFor({...labels(),r:{...r,album:'Another Album'},compareAlbums:true}),undefined);
});


test('NetEase preserves native credits for comparison after a profile resolves the ordinary search',async()=>{
 const artist={name:'月光',id:100},song={id:401,name:'星空',album:{name:'新歌精选'},artists:[artist],duration:206467};
 const {api}=fixtureAPI(NeteaseAPI,{songs:[song,{...song,id:402,originCoverType:2}],profiles:{100:{...artist,alias:['Moon Ray']}}});
 let nominated;
 const primary=await api.searchSong(request.artist,request.title,{...exactRequest,artistSearchNames:['月光'],
   onAlternateReleases:rows=>{nominated=rows;}});
 assert.deepEqual(primary.creditedArtistNames,['Moon Ray']);
 assert.deepEqual(nominated.map(s=>[s.id,s.creditedArtistNames,s.creditedArtistIDs]),[[401,['月光'],['100']]]);
 assert.notEqual(primary,nominated[0]);
 const credit=await creditFor();
 assert.ok(comparedReleaseEvidence(nominated[0],exactRequest,credit));
 const different={...nominated[0],artist:'另一位',creditedArtistNames:['另一位']};
 assert.equal(comparedReleaseEvidence(different,exactRequest,credit),null);
});

test('a catalog single links its promotional release to the same soundtrack only with identical timed words',async()=>{
 const opts={provider:'qq',catalogAlbum:'星空 - Single',playbackAlbum:'星空 (动画电影《山河》推广曲)',
  change:{album:'山河 电影原声音乐大碟',subtitle:'《山河》电影概念曲'}};
 const {body,again,input,proof}=await releaseTrial(opts);
 assert.equal(body.song_details.source_id,'400');
 assert.equal(again.song_details.source_id,'400');
 assert.ok(validSpotifyCandidate(proof,input,body));
 for(const [album,id] of [['山河 电影原声带','400'],['山河 电视剧原声带','22']]){
  const netease=await releaseTrial({...opts,provider:'netease',change:{album}});
  assert.equal(netease.body.song_details.source_id,id);
 }
 for(const change of [{subtitle:'《山河》电视剧概念曲'},{subtitle:'《黄昏》电影概念曲'},{subtitle:undefined},
   {album:'山河 电视剧原声带'},{album:'山河 电影原声带 (Live)'},{artist:'另一位'}])
   assert.equal(recordingScore({...proof,...change},spotifySearchRequest(input)),-1);
 for(const change of [{referenceLines:ls=>ls.map((l,i)=>i?l:{...l,text:l.text.replace('星','雪')})},
   {shift:4},{noReference:true},{ambiguous:true},{drift:true},{midDrift:true},{plain:true},
   {playbackAlbum:'北方 (电影《山河》推广曲)'},{playbackAlbum:'星空 (电影《山河》推广曲)(电影《星空》插曲)'},
   {catalogAlbum:'夜色'},{change:{album:'陌生唱片'}},{change:{album:'山河 原声带'}},{change:{album:'山河 电视剧原声带'}},
   {change:{album:'山河 电影原声带',subtitle:'《黄昏》电影概念曲'}}]){
  const v=await releaseTrial({...opts,...change});
  assert.notEqual(v.body.song_details?.source_id,'400',JSON.stringify(change));
 }
});

test('a soundtrack on the alternate catalog album can carry the work in the album rather than the song title',async()=>{
 const opts={provider:'qq',playbackTitle:'星空 - 电视剧《山河》片尾主题曲',playbackAlbum:'电视剧《山河》原声带',
  catalogAlbum:'《山河》影视原声带',change:{album:'山河 影视原声带'}};
 const {body,input,proof}=await releaseTrial(opts);
 assert.equal(body.song_details.source_id,'400');
 assert.ok(validSpotifyCandidate(proof,input,body));
 const labeled=await releaseTrial({...opts,change:{...opts.change,subtitle:'《山河》电视剧片尾主题曲'}});
 assert.equal(labeled.body.song_details.source_id,'400');
 assert.ok(validSpotifyCandidate(labeled.proof,input,labeled.body));
 for(const change of [{album:'黄昏 影视原声带'},{subtitle:'《山河》电视剧片头曲'},{subtitle:undefined}])
  assert.equal(recordingScore({...labeled.proof,...change},spotifySearchRequest(input)),-1);
 for(const change of [{words:true},{shift:4},{change:{album:'山河 电影原声带'}},{change:{album:'黄昏 影视原声带'}},
  {change:{...opts.change,subtitle:'《山河》电视剧片头曲'}},{change:{...opts.change,subtitle:'《山河》电影片尾主题曲'}},
  {catalogAlbum:'《黄昏》影视原声带',change:{album:'黄昏 影视原声带'}},{playbackTitle:'星空 (Live)'}])
   assert.equal((await releaseTrial({...opts,...change})).body.song_details.source_id,'22',JSON.stringify(change));
});

test('three duplicate release clocks leave a read for another close clock of the same rank',async()=>{
 const family={otherReleases:['春','夏','秋'],otherDuration:206.45,change:{album:'秋月',duration:206.08}};
 const {body,reads}=await releaseTrial(family);
 assert.equal(body.song_details.source_id,'400');
 assert.deepEqual(reads,['80','81','400']);
 assert.deepEqual((await releaseTrial({...family,ambiguous:true})).reads,[]);
 assert.equal((await releaseTrial({...family,shift:4})).body.song_details.source_id,'22');
 const preferred=await releaseTrial({...family,otherReleases:['夜色 (精选)','夜色 (特别版)','夜色 (新歌+精选)']});
 assert.deepEqual(preferred.reads,['80','81','82']);
});

test('a fresh NetEase detail that identifies a cover disqualifies that release',async()=>{
 assert.equal((await releaseTrial({detailCover:1})).body.song_details.source_id,'400');
 assert.equal((await releaseTrial({detailCover:2})).body.song_details.source_id,'22');
});

test('a soundtrack outside the catalog album cannot use the usual line clock outlier allowance',async()=>{
 const opts={provider:'qq',lineCount:20,referenceLines:lines=>lines.map((l,i)=>i===10?{...l,timestamp:l.timestamp+3}:l)};
 assert.equal((await releaseTrial(opts)).body.song_details.source_id,'400');
 const promo={...opts,catalogAlbum:'星空 - Single',playbackAlbum:'星空 (动画电影《山河》推广曲)',
  change:{album:'山河 电影原声音乐大碟',subtitle:'《山河》电影概念曲'}};
 assert.equal((await releaseTrial({...promo,referenceLines:undefined})).body.song_details.source_id,'400');
 assert.equal((await releaseTrial(promo)).body.song_details.source_id,'22');
});

async function missingTrial({netease=false,discovery,detail={},second,publicIDs=[],ordinary=false,includeCredit=true,
 title='星空 (劇集《山河》片尾曲)',subtitle='《山河》电视剧片尾曲',page={},hang=false,album='夜色'}={}) {
 const input={...recording,metadata:{...recording.metadata,title,album}};
 const r=spotifySearchRequest(input),queries=[],reads=[];
 const credit=await creditFor({us:[{...catalog[0],title,album}],tw:[{...english,title,album},{...local[0],title,album}],r});
 assert.ok(credit);
 const row=netease?{...qq[0],source:'netease',creditedArtistMIDs:undefined,duration:206.467}:{...qq[0],qqMID:'003QDEZ019gV1b'};
 const search=async query=>{
  queries.push(query);
  if(query==='清晨 月光')return [{...row,id:'401',title:'清晨'}];
  return [{...row,...page},...second?[{...row,...second}]:[]];
 };
 const api={name:netease?'NeteaseAPI':'QQMusicAPI',supportsVocalTiming:true,
  async searchSong(){return null},searchLyrics:search,searchArtistReleases:search,
  async getRecording(id,ctx){
   reads.push([id,ctx.excludeCovers]);
   if(id==='401')return {song:{...row,id,title:'清晨'},lyrics:{lines:rows}};
   if(hang)return new Promise((_,reject)=>ctx.signal.addEventListener('abort',()=>reject(ctx.signal.reason)));
   return {song:{...row,...netease?{}:{subtitle},...detail},lyrics:{lines:rows}};
  }};
 const apis=[api];
 if(ordinary)apis.push({name:'LRCAPI',async searchSong(){return {id:'99',source:'lrclib',artist:r.artist,title,album:r.album,duration:r.duration}},async getLyrics(){return {lines:rows}}});
 const run=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>apis,logger:{info(){},error(){}},
  providerTimeoutMs:hang?60:1000,resolveArtistIdentitiesFn:async()=>publicIDs,resolveArtistDiscoveryFn:discovery??(async()=>null),
  resolveCatalogArtistFn:async(_,opts)=>{if(includeCredit&&_.recordingItemID===input.item_id)opts.onLocalizedCredit(credit);return []},
  detectLanguageFn:async()=> 'zh',getProcessorFn:()=>({romanize:async text=>({romanized:text})})});
 const open=async(input)=>{const res=createMockRes();await run(createMockReq({body:{recording:input,options:{lyric_sources_version:3}}}),res);return res;};
 return {res:await open(input),queries,reads,r,input,open};
}
test('a final search reads a QQ episode or soundtrack medium printed differently; NetEase keeps the exact album',async()=>{
 for(const [title,album,providerTitle,providerAlbum,otherAlbum] of [
  ['星空 - Live','星夜音乐会.老友记 (第十期 live)','星空 (Live)','星夜音乐会·老友记 第10期','星夜音乐会·老友记 第11期'],
  ['星空','电视剧《山河》原声带','星空','山河 电视剧原声带','山河 电影原声带']]) {
  const listing=release=>({title:providerTitle,album:release}),trial=(release,opts={})=>
   missingTrial({title,album,subtitle:undefined,page:listing(release),detail:listing(release),...opts});
  const qq=await trial(providerAlbum);
  assert.equal(qq.res.statusCode,200,title);assert.deepEqual(qq.reads,[['400',true]]);
  const song=JSON.parse(JSON.stringify(spotifyMatchEvidence(qq.res.body)));
  assert.equal(song.album,providerAlbum);assert.ok(recordingScore(song,qq.r)>=0);
  assert.equal(recordingScore({...song,album:otherAlbum},qq.r),-1);
  assert.notEqual((await trial(otherAlbum)).res.statusCode,200,otherAlbum);
  assert.notEqual((await trial(providerAlbum,{netease:true})).res.statusCode,200,'NetEase '+title);
 }
});
test('a final search verifies the fresh provider listing and persists the soundtrack evidence',async()=>{
 for(const opts of [{},{netease:true},{detail:{title:'星空 (劇集《山河》片尾曲)'}}]){
  const {res,queries,reads,r}=await missingTrial(opts);
  assert.equal(res.statusCode,200);assert.deepEqual(queries,['星空 月光']);assert.deepEqual(reads,[['400',true]]);
  const song=JSON.parse(JSON.stringify(spotifyMatchEvidence(res.body)));
  assert.ok(recordingScore(song,r)>=0);
  assert.equal(recordingScore({...song,album:'别的'},r),-1);
  if(!opts.netease){
   assert.equal(recordingScore({...song,subtitle:'《山河》电影片尾曲'},r),-1);
   assert.equal(recordingScore({...song,qqMID:'003QDEZ019gV1c'},r),-1);
  }
 }
});
test('missing lyrics never authorize a stale, conflicting or alternate recording',async()=>{
 const conflicts=[{second:{id:'401',creditedArtistIDs:['77']}},{page:{title:'星空 (Live)'}},{subtitle:'《山河》电影片尾曲'},
  {detail:{title:'星空 (Live)'}},{detail:{artist:'同名'}},{detail:{duration:207}},{detail:{album:'别的'}},
  {detail:{qqMID:'003QDEZ019gV1c'}},{detail:{creditedArtistIDs:['55']}},{detail:{id:'401'}},{detail:{creditedArtistMIDs:['003ABCdef45679']}},
  {publicIDs:[{spotifyArtistID:request.creditedArtistIDs[0],qqSingerMIDs:['003ABCdef45679']}]},{includeCredit:false},{hang:true}];
 for(const opts of conflicts)assert.notEqual((await missingTrial(opts)).res.statusCode,200,JSON.stringify(opts));
 const {res,queries}=await missingTrial({ordinary:true});assert.equal(res.statusCode,200);assert.deepEqual(queries,[]);
});
test('a shorter search listing needs the complete unfamiliar soundtrack label on fresh QQ detail',async()=>{
 const title='星空（《山河》影视剧回响曲）',subtitle='《山河》影视剧回响曲';
 const {res,queries}=await missingTrial({title,detail:{title},subtitle});
 assert.equal(res.statusCode,200);assert.deepEqual(queries,['星空 月光']);
 assert.notEqual((await missingTrial({title,subtitle})).res.statusCode,200);
 assert.notEqual((await missingTrial({title,detail:{title},subtitle:'《别的》影视剧回响曲'})).res.statusCode,200);
});
test('an earlier verified artist spelling can search another track but cannot authorize it',async()=>{
 const publicIDs=[];
 const {res,open,input,queries,reads}=await missingTrial({publicIDs});
 assert.equal(res.statusCode,200);
 const next={...input,item_id:'222456789ABCDEFGHIJKLM',metadata:{...input.metadata,title:'清晨'}};
 assert.notEqual((await open(next)).statusCode,200);
 assert.deepEqual(queries,['星空 月光','清晨 月光']);assert.equal(reads.length,1);
 await open({...next,metadata:{...next.metadata,artist_ids:['2234567890123456789012']}});
 assert.equal(queries.length,2);
 // A newly verified public provider ID on the same request can admit it.
 const f=identityFixture(),id=input.metadata.artist_ids[0];
 f.rows[0].spotify.value=f.entities.Q101.claims.P1902[0].mainsnak.datavalue.value=id;
 f.entities.Q101.claims.P10410=[{rank:'normal',mainsnak:{snaktype:'value',datavalue:{value:qq[0].creditedArtistMIDs[0]}}}];
 f.entities.Q101.labels.en.value='Moon Ray';f.entities.Q101.labels.zh.value='月光';
 publicIDs.push(...await createArtistIdentityResolver(f)([id]));
 assert.equal((await open(next)).body.song_details.source_id,'401');
 assert.deepEqual(reads,[['400',true],['401',true]]);
});

test('the last search retains QQ and NetEase conflicts discovered through MusicBrainz',async()=>{
 for(const netease of [false,true]){
  const f=discoveryFixture();
  f.reverse.resource=f.artist.relations[0].url.resource='https://open.spotify.com/artist/'+request.creditedArtistIDs[0];
  f.artist.name=f.reverse.relations[0].artist.name=f.entity.labels.zh.value='月光';
  f.entity.labels.en.value='Moon Ray';f.artist.aliases=[];
  const value=netease?'8321':'001123456789AB';
  f.entity.claims[netease?'P10445':'P10410']=[{rank:'normal',mainsnak:{snaktype:'value',datavalue:{value}}}];
  const discovery=createArtistDiscoveryResolver({fetchFn:f.fetchFn,rateGate:async()=>{},appleCatalog:null});
  const {res,reads}=await missingTrial({netease,discovery});
  assert.deepEqual(reads,[['400',true]]);
  assert.notEqual(res.statusCode,200);
 }
});

test('a Taiwan release missing from US search verifies one recording through both local labels',async()=>{
 const native={...local[0],catalog_id:'999'},translated={...english,catalog_id:'999',title:'Starlight',album:'Night'};
 const hit={...native,artist_ids:[],artist_entities:[]};
 async function attempt({us=[],results=[hit],details=[native,translated],other=[],r=exactRequest,duet=null}={}){
  let proof;const calls=[];
  const resolve=createCatalogArtistResolver({catalog:{
   search:async(query,region)=>{
    if(region==='us')return us;
    calls.push([query,region]);return results;
   },
   localizedSongs:async(ids,region)=>{
    if(!ids.includes('999'))return other;
    calls.push([ids,region]);return details;
   }
  }});
  const links=await resolve(r,{apis:[{name:'QQMusicAPI'}],signal:AbortSignal.timeout(1000),duet,compareAlbums:true,
   onLocalizedCredit:v=>{proof=v}});
  assert.deepEqual(links,[]);
  return {proof,calls};
 }
 const {proof,calls}=await attempt();
 assert.deepEqual(calls,[['星空 Moon Ray','tw'],[['999'],'tw']]);
 assert.equal(proof?.catalog.kind,'localized-recording');
 assert.equal(proof.catalog.english.id,'999');
 const saved=JSON.parse(JSON.stringify({...qq[0],artistAliasEvidence:build([proof],qq[0],exactRequest)}));
 assert.ok(saved.artistAliasEvidence);
 assert.ok(recordingScore(saved,exactRequest)>=0);
 assert.equal(recordingScore({...saved,creditedArtistIDs:['99']},exactRequest),-1);
 assert.equal(recordingScore(saved,{...exactRequest,album:'其他'}),-1);
 assert.equal(build([proof],{...qq[0],duration:210},exactRequest),null);
 assert.equal(build([proof,{spotifyArtistID:request.creditedArtistIDs[0],qqSingerMIDs:['003ABCdef45679']}],qq[0],exactRequest),null);
 // An unavailable US identifier can differ. Never ignore a conflicting exact hit.
 assert.ok((await attempt({us:[catalog[0]]})).proof);
 assert.equal((await attempt({us:[{...catalog[0],content_rating:'explicit'}],r:{...exactRequest,explicit:false}})).proof,undefined);
 for(const patch of [{isrc:'CN1232400111'},{artist_ids:['404']}])
  assert.equal((await attempt({us:[{...catalog[0],...patch}]})).proof,undefined);
 for(const patch of [{artist:'他人'},{artist_ids:['400']},{isrc:'GB1232400001'},{duration:206.53},
  {album:'夜色 Live'},{title:'星空 (feat. 日光)'},{content_rating:'explicit'}])
  assert.equal((await attempt({results:[{...hit,...patch}],r:{...exactRequest,explicit:false}})).proof,undefined);
 for(const patch of [{artist:'Moon Roy'},{artist_ids:['401']},{isrc:'GB1232400001'},{artist_entities:[]},
   {catalog_id:'888'},{duration:207},{title:'Starlight (Live)'},{title:'Starlight (feat. Guest)'}])
  assert.equal((await attempt({details:[native,{...translated,...patch}]})).proof,undefined);
 assert.equal((await attempt({details:[native]})).proof,undefined);
 assert.equal((await attempt({details:[translated,{...native,album:'其他'}]})).proof,undefined);
 assert.equal((await attempt({results:[hit,{...hit,catalog_id:'888'}]})).proof,undefined);
 assert.deepEqual((await attempt({us:[catalog[0]],other:[local[0],english]})).calls,[]);
 assert.deepEqual((await attempt({duet:{guest:'日光'}})).calls,[]);
});

test('Taiwan discovery retries QQ with the verified name and retains the line sheet on a lookup error',async()=>{
 for(const failed of [false,true]){
  const queries=[];
  const trial=await catalogTrial({kind:'ordinary',apple:{
   async search(q,region,{signal}){
    if(region!=='tw')return [];
    queries.push(q);
    if(signal.aborted||failed)throw Error('unavailable');
    return [local[0]];
   },
   async localizedSongs(){return [english,local[0]]}
  }});
  assert.deepEqual(queries,['星空 Moon Ray']);
  assert.equal(trial.body.song_details.source_id,failed?'22':'400');
  assert.deepEqual(trial.sheets,failed?[]:['QQMusicAPI']);
  if(!failed)assert.deepEqual(trial.seen.at(-1),[request.artist,['月光']]);
 }
});
