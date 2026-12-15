import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogDuet,featuredSearchHint,createCatalogArtistResolver,agreesWithTimedWords,catalogUpgrade} from '../../api/utils/catalog-artist.js';
import {buildArtistIdentityEvidence} from '../../api/utils/artist-alias-recovery.js';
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
