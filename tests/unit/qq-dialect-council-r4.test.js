import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {replay,qqReplay} from '../helpers/provider-dialect-replay.js';

// Code-council round 4 on the provider-dialect branch (S4-R1/O4-R1/O4-R2, S4-R2).
const isAlbumRead=payload=>!!payload&&Object.values(payload).some(entry=>entry?.method==='GetAlbumSongList');

// S4-R1 / O4-R1 / O4-R2: a legacy row admitted by its language marker is
// checked against the fresh exact-ID detail of its first sheet batch whether
// or not that batch's lyric subresponse came back, before any sheet is
// accepted or requested again. 紅日 (李克勤, no Smartbox rows): the legacy
// search names 1829615 `红日 (粤语)` at 287 s and the real album read admits it.
const plainHongri={recordingProvider:'spotify',recordingItemID:'5lz95PLZn2Bizj5EYEaSXH',title:'紅日',album:'紅日',duration:287.173,
 artist:'李克勤',creditedArtistNames:['李克勤'],creditedArtistsComplete:false};
function legacyMarked(rewrite) {
 const replayed=qqReplay({...replay.hongri,smartboxByQuery:{...replay.hongri.smartboxByQuery,'红日 李克勤':[]}});
 const fetchFn=async(url,init={})=>{
  const response=await replayed.fetchFn(url,init),payload=init.body?JSON.parse(init.body):null;
  if(!payload?.details||!payload.lyric)return response;
  const body=rewrite(await response.json());
  return {...response,json:async()=>body};
 };
 const sheets=()=>replayed.calls.filter(c=>c.payload&&Object.values(c.payload).some(e=>e?.method==='GetPlayLyricInfo'));
 return {calls:replayed.calls,sheets,run:()=>new QQMusicAPI().searchSong(plainHongri.artist,plainHongri.title,{...plainHongri,fetchFn})};
}
const track=changes=>body=>({...body,details:{...body.details,data:{...body.details.data,track_info:{...body.details.data.track_info,...changes}}}});
const noLyric=rewrite=>body=>{const {lyric,...rest}=rewrite(body);return rest;};
const outcome=song=>({id:song.id,labels:song.lyricsData.providerLanguageEvidence?.observations?.map(o=>o.raw)??[]});
test('a marker-admitted legacy row whose bound fresh detail contradicts it is refused even when the lyric subresponse is missing',async()=>{
 for(const interval of [292,340]) {
  for(const rewrite of [track({interval}),noLyric(track({interval}))]) {
   const marked=legacyMarked(rewrite);
   await assert.rejects(marked.run(),{code:'recording_mismatch'},`${interval} s`);
   // Refused at the batch: no standalone sheet is requested after it.
   assert.equal(marked.sheets().length,1);
  }
 }
 // Control: the consistent detail without its lyric subresponse selects
 // 1829615 through the standalone sheet, with the 粤语 label it bound.
 const consistent=legacyMarked(noLyric(body=>body));
 assert.deepEqual(outcome(await consistent.run()),{id:'1829615',labels:[1,{id:146,value:'粤语'}]});
 assert.equal(consistent.sheets().length,2);
 // No detail binds (code 2001) and no lyric subresponse: main's fallback, the
 // row's standalone sheet without a label.
 assert.deepEqual(outcome(await legacyMarked(noLyric(body=>({...body,details:{code:2001}}))).run()),{id:'1829615',labels:[]});
});
const refusedFor=async cases=>{
 for(const [name,rewrite] of Object.entries(cases)) {
  for(const variant of [rewrite,noLyric(rewrite)]) {
   const marked=legacyMarked(variant);
   assert.equal(await marked.run().then(outcome,error=>error.code),'recording_mismatch',name);
   assert.equal(marked.calls.filter(c=>isAlbumRead(c.payload)).length,1,name);
  }
 }
};
test('O4-R1: a marker-admitted legacy row whose fresh detail binds but cannot be read is not selected',async()=>{
 await refusedFor({'string interval':track({interval:'287'}),'flat singer':track({singer:'李克勤'})});
});
test('O4-R2: a marker-admitted legacy row whose fresh detail no longer carries the marker on the request album is not selected',async()=>{
 await refusedFor({unmarked:track({name:'红日',title:'红日',subtitle:''}),'other album':track({album:{id:100,mid:'00000000000100',name:'其他专辑',title:'其他专辑'}})});
});

// S4-R2: optional marker proof never holds back an eligible unmarked result.
// The unmarked work (the legacy search on the Smartbox route, every tied
// row's sheet under three workers on the legacy route) runs while the album
// read is pending, and a proof that changes the rows after the unmarked
// selection found its row is followed only inside QQ's optional margin.
const stall=signal=>new Promise((_,reject)=>signal?.addEventListener('abort',()=>reject(Object.assign(new Error('cancelled'),{name:'AbortError'})),{once:true}));
const pause=(ms,signal)=>new Promise((resolve,reject)=>{const timer=setTimeout(resolve,ms);
 signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(Object.assign(new Error('cancelled'),{name:'AbortError'}));},{once:true});});
async function withBudget(budget,run) {
 const controller=new AbortController(),start=Date.now(),timer=setTimeout(()=>controller.abort(),budget);
 try{const song=await run(controller.signal,start+budget);return {id:song?.id??null,ms:Date.now()-start};}
 catch(error){return {error:error.code??error.name,ms:Date.now()-start};}
 finally{clearTimeout(timer);}
}
// Sol's 相思風雨中 replay: a marked Smartbox row on the request's album, a
// stalled album read, a 1,160 ms legacy search and a 440 ms QRC, with 2,750 ms
// left (just above round 3's 2.7 s Smartbox-route reserve).
const xiangsi={recordingProvider:'spotify',recordingItemID:'7hy3flRwOGhxa2YJKbgjPl',title:'相思風雨中 - 電視劇「出位江湖」插曲',album:'真情流露-張學友',
 duration:252.6,artist:'湯寶如',creditedArtistNames:['湯寶如'],creditedArtistsComplete:false};
function xiangsiReplay(marked,legacyMS=1160) {
 const smartboxKey='相思风雨中 - 电视剧「出位江湖」插曲 汤宝如',legacyKey='汤宝如 相思风雨中 - 电视剧「出位江湖」插曲';
 const base=replay.xiangsi.legacyByQuery[legacyKey].find(r=>r.songid===164395);
 const row={id:900000001,mid:'000000000MARK1',name:'相思风雨中 (粤语)',title:'相思风雨中 (粤语)',subtitle:'',interval:252,language:1,
  album:{id:900001,mid:'000000000ALBM1',name:'真情流露-张学友',title:'真情流露-张学友'},singer:base.singer};
 const {fetchFn:replayed}=qqReplay({...replay.xiangsi,details:{...replay.xiangsi.details,[row.id]:{track_info:row}},
  smartboxByQuery:{...replay.xiangsi.smartboxByQuery,[smartboxKey]:marked?[{id:String(row.id),docid:String(row.id),mid:row.mid,name:row.name,singer:'张学友/汤宝如'}]:[]}});
 return async(url,init={})=>{
  const payload=init.body?JSON.parse(init.body):null;
  if(isAlbumRead(payload))await stall(init.signal);
  if(new URL(url).pathname.endsWith('client_search_cp'))await pause(legacyMS,init.signal);
  if(payload?.lyric)await pause(440,init.signal);
  return replayed(url,init);
 };
}
test('Smartbox route: with 2,750 ms left, a stalled album read, a 1,160 ms legacy search and a 440 ms QRC, QQ still returns the unmarked 164395',async()=>{
 const run=marked=>withBudget(2750,(signal,deadline)=>new QQMusicAPI().searchSong(xiangsi.artist,xiangsi.title,
  {...xiangsi,fetchFn:xiangsiReplay(marked),signal,providerDeadlineAtMS:deadline}));
 const control=await run(false),marked=await run(true);
 assert.equal(control.id,'164395');
 assert.equal(marked.id,'164395',JSON.stringify(marked));
 // The album read no longer delays the unmarked result.
 assert.ok(marked.ms<control.ms+150,`${marked.ms} ms against ${control.ms} ms`);
 // A 100 ms legacy search with 1,500 ms left: the Smartbox route stops
 // waiting on the album read once the legacy rows arrive, and 164395's sheet
 // is read beside it on the legacy route (the stalled read stops at its
 // 1.2 s limit; a sheet read only after it would end near 1,640 ms).
 const fast=await withBudget(1500,(signal,deadline)=>new QQMusicAPI().searchSong(xiangsi.artist,xiangsi.title,
  {...xiangsi,fetchFn:xiangsiReplay(true,100),signal,providerDeadlineAtMS:deadline}));
 assert.equal(fast.id,'164395',JSON.stringify(fast));
});
// Sol's four-way tie: four unmarked rows tie on the request's album and a
// marked row beside them sends a stalled album read; every sheet takes 350 ms
// and QQ has 900 ms. The fourth sheet starts when a worker frees up, not when
// the proof settles.
const tieRequest={recordingProvider:'spotify',creditedArtistsComplete:false,creditedArtistNames:['Test'],title:'Synthetic',album:'Example',duration:120,artist:'Test'};
const singer=[{id:1,mid:'00000000000001',name:'Test'}];
const tieRow=(value,changes={})=>({songid:value,songmid:String(value).padStart(14,'0'),songname:'Synthetic',albumid:2,albummid:'00000000000002',albumname:'Example',interval:120,singer,...changes});
function tieFetch(rows,{album=signal=>stall(signal),sheetMS=350}={}) {
 const sheets=[];let active=0,peak=0;
 const fetchFn=async(url,init={})=>{
  const u=new URL(url),payload=init.body?JSON.parse(init.body):null;let body={code:0};
  if(!payload)body.data=u.pathname.endsWith('smartbox_new.fcg')?{song:{count:0,itemlist:[]}}:{song:{list:structuredClone(rows)}};
  else if(isAlbumRead(payload)) {
   const listed=await album(init.signal);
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
const f=JSON.parse(readFileSync(new URL('../fixtures/qrc-codec-fixtures.json',import.meta.url)));
test('a four-way tie beside a stalled album read: the fourth sheet is not held back, so QQ answers inside 900 ms with at most three reads at once',async()=>{
 const unmarked=Array.from({length:4},(_,i)=>tieRow(101+i));
 const results={};
 for(const [name,rows] of [['control',unmarked],['marked',[...unmarked,tieRow(200,{songname:'Synthetic (粤语)'})]]]) {
  const tie=tieFetch(rows);
  results[name]=await withBudget(900,(signal,deadline)=>new QQMusicAPI().searchSong('Test','Synthetic',{...tieRequest,fetchFn:tie.fetchFn,signal,providerDeadlineAtMS:deadline}));
  assert.ok(tie.peak()<=3,`${name} peak ${tie.peak()}`);
  await new Promise(resolve=>setImmediate(resolve));assert.equal(tie.active(),0,name);
 }
 assert.equal(results.control.id,'101');
 assert.equal(results.marked.id,'101',JSON.stringify(results.marked));
});
test('a proof that admits a marked row after the unmarked selection found its row is followed only inside the optional margin',async()=>{
 // 101 alone on the request's album; the marked 200 alone on its own release
 // of the same album, so the album read admits it and it joins the best rows.
 const rows=[tieRow(101),tieRow(200,{songname:'Synthetic (粤语)',albummid:'00000000000003'})];
 const answerAt=ms=>async signal=>{await pause(ms,signal);return [rows[1]];};
 // The album answers at 600 ms of 900: following the marked row (another
 // 350 ms sheet) would end past the deadline, so 101, found at about 350 ms, is
 // returned at the optional margin (650 ms).
 const late=tieFetch(rows,{album:answerAt(600)});
 const result=await withBudget(900,(signal,deadline)=>new QQMusicAPI().searchSong('Test','Synthetic',{...tieRequest,fetchFn:late.fetchFn,signal,providerDeadlineAtMS:deadline}));
 assert.equal(result.id,'101',JSON.stringify(result));assert.ok(result.ms<800,`${result.ms} ms`);
 assert.ok(late.peak()<=3);
 // Control: an album answer at 100 ms admits 200, whose sheet is read for the
 // selection.
 const early=tieFetch(rows,{album:answerAt(100)});
 const song=await new QQMusicAPI().searchSong('Test','Synthetic',{...tieRequest,fetchFn:early.fetchFn,providerDeadlineAtMS:Date.now()+900});
 assert.ok(['101','200'].includes(song.id));assert.ok(early.sheets.includes(200));
});
