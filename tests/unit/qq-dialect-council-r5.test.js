import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {createSpotifyLyricsService} from '../../api/utils/spotify-lyrics.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {replay,qqReplay} from '../helpers/provider-dialect-replay.js';

// Code-council round 5 on the provider-dialect branch (S5-R1, S5-R3, S5-R2 with O5-R1).
const isAlbumRead=payload=>!!payload&&Object.values(payload).some(entry=>entry?.method==='GetAlbumSongList');
const isSheet=payload=>!!payload&&Object.values(payload).some(entry=>entry?.method==='GetPlayLyricInfo');
// Rewrites the batch that carries a row's first sheet and its fresh detail.
function rewriteBatch(fetchFn,rewrite) {
 return async(url,init={})=>{
  const response=await fetchFn(url,init),payload=init.body?JSON.parse(init.body):null;
  if(!payload?.details||!payload.lyric)return response;
  const body=rewrite(await response.json());
  return {...response,json:async()=>body};
 };
}
const track=changes=>body=>({...body,details:{...body.details,data:{...body.details.data,track_info:{...body.details.data.track_info,...changes}}}});
const noLyric=rewrite=>body=>{const {lyric,...rest}=rewrite(body);return rest;};
const labels=song=>song.lyricsData.providerLanguageEvidence?.observations?.map(o=>o.raw)??[];

// S5-R1: a legacy row admitted by its language marker is accepted only while
// its fresh exact-ID detail names the identity it was admitted with: the same
// performer IDs, the same album ID and MID (the album whose track list proved
// it unique) and the same dialect. 紅日 (李克勤, no Smartbox rows): the legacy
// search names 1829615 `红日 (粤语)` at 287 s and the real album read admits it.
const plainHongri={recordingProvider:'spotify',recordingItemID:'5lz95PLZn2Bizj5EYEaSXH',title:'紅日',album:'紅日',duration:287.173,
 artist:'李克勤',creditedArtistNames:['李克勤'],creditedArtistsComplete:false};
function legacyMarked(rewrite) {
 const replayed=qqReplay({...replay.hongri,smartboxByQuery:{...replay.hongri.smartboxByQuery,'红日 李克勤':[]}});
 const fetchFn=rewriteBatch(replayed.fetchFn,rewrite);
 return {sheets:()=>replayed.calls.filter(c=>isSheet(c.payload)).length,albumReads:()=>replayed.calls.filter(c=>isAlbumRead(c.payload)).length,
  run:()=>new QQMusicAPI().searchSong(plainHongri.artist,plainHongri.title,{...plainHongri,fetchFn})};
}
const hongriAlbum={id:873,mid:'002qrvMO1PsNxC',name:'红日',title:'红日'};
test('S5-R1: a marker-admitted legacy row whose bound fresh detail names other performers, another album ID or MID, or another dialect is refused',async()=>{
 const contradictions={
  'the sole singer, another ID under the same name':track({singer:[{id:999999,mid:'00000000999999',name:'李克勤',title:'李克勤'}]}),
  'the sole singer, another performer':track({singer:[{id:149,mid:'0040D7gK4aI54k',name:'谭咏麟',title:'谭咏麟'}]}),
  'a performer added':track({singer:[{id:235,mid:'003nS2v740Lxcw',name:'李克勤',title:'李克勤'},{id:149,mid:'0040D7gK4aI54k',name:'谭咏麟',title:'谭咏麟'}]}),
  'the album MID, same name':track({album:{...hongriAlbum,mid:'000000000ALBM2'}}),
  'the album ID, same name':track({album:{...hongriAlbum,id:874}}),
  '粤语 read as 国语':track({title:'红日 (国语)'}),
 };
 for(const [name,rewrite] of Object.entries(contradictions)) {
  for(const [variant,batch] of [['with',rewrite],['without',noLyric(rewrite)]]) {
   const marked=legacyMarked(batch);
   await assert.rejects(marked.run(),{code:'recording_mismatch'},`${name}, ${variant} the lyric subresponse`);
   // Refused at the batch, after the one album read: no standalone sheet.
   assert.equal(marked.sheets(),1,name);assert.equal(marked.albumReads(),1,name);
  }
 }
 // Controls: 紅日's real detail, with and without its lyric subresponse,
 // admits 1829615 with its 粤语 label, and so does the same dialect in
 // traditional characters (`粵語`) or the performers listed again.
 const controls={real:body=>body,'粵語':track({title:'红日 (粵語)'}),
  'the same performer twice':track({singer:[{id:235,mid:'003nS2v740Lxcw',name:'李克勤',title:'李克勤'},{id:235,mid:'003nS2v740Lxcw',name:'李克勤',title:'李克勤'}]})};
 for(const [name,rewrite] of Object.entries(controls)) {
  for(const batch of [rewrite,noLyric(rewrite)]) {
   const song=await legacyMarked(batch).run().catch(error=>assert.fail(`${name}: ${error.code??error.message}`));
   assert.equal(song.id,'1829615',name);assert.deepEqual(labels(song),[1,{id:146,value:'粤语'}],name);
  }
 }
});

// S5-R3: an unmarked legacy row whose batch has no lyric subresponse keeps its
// standalone sheet, but its fresh detail's label is withheld when that detail
// names another album or another Mandarin/Cantonese title wording than the
// search row it was admitted on. 相思風雨中: QQ's real unmarked 164395 on
// 真情流露, whose detail labels it 粤语. The real request's album
// (`真情流露-張學友`) is not exactly QQ's, so it never carries an estimate;
// these replays name QQ's album, as Sol's did, so the control does.
const xiangsiRecording={...replay.xiangsi.recording,metadata:{...replay.xiangsi.recording.metadata,album:'真情流露'}};
const xiangsiAlbum={id:14471,mid:'0002AS7A1TEiz2',name:'真情流露',title:'真情流露'};
const xiangsiDisagreements={
 'another album':track({album:{id:99999,mid:'00000000099999',name:'其他专辑',title:'其他专辑'}}),
 'another album MID, same name':track({album:{...xiangsiAlbum,mid:'00000000099999'}}),
 'a (国语) title':track({title:'相思风雨中 (国语)'}),
 'a (粤语) subtitle':track({subtitle:'粤语'}),
};
function xiangsiService(rewrite) {
 const replayed=qqReplay(replay.xiangsi),fetchFn=rewriteBatch(replayed.fetchFn,rewrite);
 const api=new QQMusicAPI(),search=api.searchSong.bind(api),getRecording=api.getRecording.bind(api),getLyrics=api.getLyrics.bind(api);
 api.searchSong=(artist,title,context)=>search(artist,title,{...context,fetchFn});
 api.getRecording=(songID,context)=>getRecording(songID,{...context,fetchFn});
 api.getLyrics=(songID,context)=>getLyrics(songID,{...context,fetchFn});
 const handler=createSpotifyLyricsService({redis:null,getCachedFn:async()=>null,setCachedFn:async()=>{},waitUntilFn:promise=>promise,
  getAvailableAPIsFn:()=>[api],resolveArtistIdentitiesFn:async()=>[],resolveArtistDiscoveryFn:async()=>null,detectLanguageFn:async()=>'zh',
  getProcessorFn:()=>({romanize:async text=>({romanized:text})}),hedgeDelayMs:0,providerTimeoutMs:3000,logger:{info(){},error(){}}});
 const call=async()=>{
  const res=createMockRes(),req=createMockReq({body:{recording:xiangsiRecording,options:{lyric_sources_version:2}}});
  req.lyricDelivery={signal:new AbortController().signal,acquisitionID:'fixture',deadlineAtMS:Date.now()+16000,own:promise=>promise,publish(){}};
  await handler(req,res);return res;
 };
 return {call,sheets:()=>replayed.calls.filter(c=>isSheet(c.payload)).length};
}
test('S5-R3: 164395 without its lyric subresponse keeps its standalone sheet but emits no estimate when its fresh detail names another album or dialect',async()=>{
 const estimate=body=>body.metadata.language_details.provider_dialect;
 for(const [name,rewrite] of Object.entries(xiangsiDisagreements)) {
  const service=xiangsiService(noLyric(rewrite)),res=await service.call();
  assert.equal(res.statusCode,200,`${name}: ${JSON.stringify(res.body)}`);
  // The lyrics are still 164395's QRC, read by the standalone request.
  assert.equal(res.body.song_details.source_id,'164395',name);assert.ok(res.body.lines.length>0,name);
  assert.equal(service.sheets(),2,name);
  assert.equal(estimate(res.body),undefined,name);
  assert.ok(!JSON.stringify(res.body.metadata.language_details.provider_evidence).includes('粤语'),name);
 }
 // Control: the consistent detail without its lyric subresponse keeps its
 // 粤语 label, so the estimate is emitted.
 const control=await xiangsiService(noLyric(body=>body)).call();
 assert.equal(control.body.song_details.source_id,'164395');
 assert.equal(estimate(control.body)?.language,'yue',JSON.stringify(control.body.metadata.language_details));
});
test('S5-R3: the label is withheld only on the no-subresponse fallback; with its lyric subresponse the same detail keeps its label (unchanged)',async()=>{
 const request={recordingProvider:'spotify',title:xiangsiRecording.metadata.title,album:xiangsiRecording.metadata.album,duration:252.6,
  artist:'湯寶如',creditedArtistNames:['湯寶如'],creditedArtistsComplete:false};
 const run=rewrite=>{const replayed=qqReplay(replay.xiangsi);
  return new QQMusicAPI().searchSong(request.artist,request.title,{...request,fetchFn:rewriteBatch(replayed.fetchFn,rewrite)});};
 for(const [name,rewrite] of Object.entries(xiangsiDisagreements)) {
  const withheld=await run(noLyric(rewrite));
  assert.equal(withheld.id,'164395',name);assert.deepEqual(labels(withheld),[],name);
  assert.equal(withheld.lyricsData.timingSource.source,'qq:164395:qrc',name);
  const kept=await run(rewrite);
  assert.equal(kept.id,'164395',name);assert.deepEqual(labels(kept),[1,{id:146,value:'粤语'}],name);
 }
});

// S5-R2 / O5-R1: an album proof that changes the rows while the unmarked
// selection is still reading its sheets no longer stops it. That selection
// finishes, and the new rows are selected only inside QQ's optional margin,
// with the sheets it read; otherwise its row is the answer.
const pause=(ms,signal)=>new Promise((resolve,reject)=>{const timer=setTimeout(resolve,ms);
 signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(Object.assign(new Error('cancelled'),{name:'AbortError'}));},{once:true});});
async function withBudget(budget,run) {
 const controller=new AbortController(),start=Date.now(),timer=setTimeout(()=>controller.abort(),budget);
 try{const song=await run(controller.signal,start+budget);return {id:song?.id??null,ms:Date.now()-start};}
 catch(error){return {error:error.code??error.name,ms:Date.now()-start};}
 finally{clearTimeout(timer);}
}
const f=JSON.parse(readFileSync(new URL('../fixtures/qrc-codec-fixtures.json',import.meta.url)));
const tieRequest={recordingProvider:'spotify',creditedArtistsComplete:false,creditedArtistNames:['Test'],title:'Synthetic',album:'Example',duration:120,artist:'Test'};
const singer=[{id:1,mid:'00000000000001',name:'Test'}];
const tieRow=(value,changes={})=>({songid:value,songmid:String(value).padStart(14,'0'),songname:'Synthetic',albumid:2,albummid:'00000000000002',albumname:'Example',interval:120,singer,...changes});
// The marked 200 is alone on its own release of the request's album (album
// MID 3), so its album read admits it and it joins the best rows.
const marked200=tieRow(200,{songname:'Synthetic (粤语)',albummid:'00000000000003'});
function tieFetch(rows,albumMS,sheetMS=350) {
 const sheets=[];let active=0,peak=0;
 const fetchFn=async(url,init={})=>{
  const u=new URL(url),payload=init.body?JSON.parse(init.body):null;let body={code:0};
  if(!payload)body.data=u.pathname.endsWith('smartbox_new.fcg')?{song:{count:0,itemlist:[]}}:{song:{list:structuredClone(rows)}};
  else if(isAlbumRead(payload)) {
   await pause(albumMS,init.signal);
   const listed=rows.filter(r=>r.albummid===payload.album_0.param.albumMid);
   body.album_0={code:0,data:{albumMid:payload.album_0.param.albumMid,totalNum:listed.length,songList:listed.map(r=>({songInfo:{id:r.songid,mid:r.songmid,name:r.songname,title:r.songname}}))}};
  }else {
   let open=true;const end=()=>{if(open){open=false;active--;}};
   active++;peak=Math.max(peak,active);init.signal?.addEventListener('abort',end,{once:true});
   try {
    const value=payload.lyric.param.songId;sheets.push(value);
    await pause(sheetMS,init.signal);
    body.lyric={code:0,data:{songID:value,songName:'',singerName:'',qrc:1,crypt:1,lyric:f.providerQRC}};body.details={code:2001};
   }finally{end();}
  }
  return {ok:true,status:200,url:String(url),headers:new Map(),json:async()=>body};
 };
 return {fetchFn,sheets,peak:()=>peak,active:()=>active};
}
async function tieRun(rows,budget,albumMS) {
 const tie=tieFetch(rows,albumMS);
 const result=await withBudget(budget,(signal,deadline)=>new QQMusicAPI().searchSong('Test','Synthetic',{...tieRequest,fetchFn:tie.fetchFn,signal,providerDeadlineAtMS:deadline}));
 await new Promise(resolve=>setImmediate(resolve));
 return {...result,sheets:tie.sheets,peak:tie.peak(),active:tie.active()};
}
const readOnce=sheets=>sheets.every((value,index)=>sheets.indexOf(value)===index);
test('O5-R1: Opus\'s 500 ms replay: a proof landing at 200 ms while 101\'s sheet is read does not restart it, and 101 is returned',async()=>{
 for(const budget of [500,560]) {
  const control=await tieRun([tieRow(101)],budget,200);
  assert.equal(control.id,'101',JSON.stringify(control));
  const result=await tieRun([tieRow(101),marked200],budget,200);
  assert.equal(result.id,'101',`${budget} ms: ${JSON.stringify(result)}`);
  // 101's sheet is read once, and 200's is not started past the margin.
  assert.deepEqual(result.sheets,[101],JSON.stringify(result));
  assert.ok(result.ms<control.ms+100,`${result.ms} ms against ${control.ms} ms`);
  assert.equal(result.active,0);
 }
});
test('S5-R2: Sol\'s 900 ms four-row replay: a proof landing at 597 ms while the fourth sheet is read neither restarts it nor times out',async()=>{
 const unmarked=Array.from({length:4},(_,i)=>tieRow(101+i));
 const control=await tieRun(unmarked,900,597);
 assert.equal(control.id,'101',JSON.stringify(control));
 const result=await tieRun([...unmarked,marked200],900,597);
 assert.equal(result.id,'101',JSON.stringify(result));
 assert.deepEqual(result.sheets,[101,102,103,104],JSON.stringify(result));
 assert.ok(result.peak<=3,`peak ${result.peak}`);assert.equal(result.active,0);
 assert.ok(result.ms<850,`${result.ms} ms`);
 // With time to spare, the same proof is followed: after the four unmarked
 // sheets, only 200's sheet is read, still at most three at once.
 const roomy=await tieRun([...unmarked,marked200],3000,597);
 assert.ok(['101','102','103','104','200'].includes(roomy.id),JSON.stringify(roomy));
 assert.deepEqual(roomy.sheets,[101,102,103,104,200],JSON.stringify(roomy));
 assert.ok(readOnce(roomy.sheets)&&roomy.peak<=3,JSON.stringify(roomy));assert.equal(roomy.active,0);
});
