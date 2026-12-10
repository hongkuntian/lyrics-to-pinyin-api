import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {requestArtistIdentities} from '../../api/utils/request-artist-identities.js';
import {replay,qqReplay,hackenLeeIdentity} from '../helpers/provider-dialect-replay.js';

// Code-council round 3 on the provider-dialect branch (S3-R1 to S3-R4).
const f=JSON.parse(readFileSync(new URL('../fixtures/qrc-codec-fixtures.json',import.meta.url)));
const abortError=()=>Object.assign(new Error('cancelled'),{name:'AbortError'});
const hangUntilAbort=signal=>new Promise((_,reject)=>{if(signal?.aborted)return reject(abortError());signal?.addEventListener('abort',()=>reject(abortError()),{once:true});});
const sleep=(ms,signal)=>new Promise((resolve,reject)=>{if(signal?.aborted)return reject(abortError());const timer=setTimeout(resolve,ms);
 signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(abortError());},{once:true});});
const isAlbumRead=payload=>!!payload&&Object.values(payload).some(entry=>entry?.method==='GetAlbumSongList');
const isSheetRead=payload=>!!payload&&Object.values(payload).some(entry=>entry?.method==='GetPlayLyricInfo');

// S3-R1: the first search's per-ID refusal holds in the recovery search,
// whichever of the stripped legacy search and the artist identity answers
// first. 紅日 (Hacken Lee): Smartbox finds QQ's real 1829615 in both
// searches; the first search's legacy rows name it with another MID (a
// refusal of that ID) and its identity read fails, so the first search is a
// discovery miss and the stripped recovery search runs.
const hongriHints=[{id:'1829615',docid:'1829615',mid:'001qy18T16r5ZO',name:'红日',singer:'李克勤'}];
const themedLegacyKey='Hacken Lee 红日 - 电视剧「他来自天堂」主题曲';
function hongriRecovery({conflict,first}) {
 const legacy=replay.hongri.legacyByQuery[themedLegacyKey];
 const echo={...structuredClone(replay.hongri.legacy.find(r=>r.songid===1829615)),...(conflict?{songmid:'000000000OTHER'}:{})};
 const section={...replay.hongri,
  smartboxByQuery:{...replay.hongri.smartboxByQuery,'红日 - 电视剧「他来自天堂」主题曲 Hacken Lee':hongriHints,'红日 Hacken Lee':hongriHints},
  legacyByQuery:{...replay.hongri.legacyByQuery,[themedLegacyKey]:[...legacy,echo]}};
 const replayed=qqReplay(section);
 const ids=replay.hongri.recording.metadata.artist_ids,identities=requestArtistIdentities(hackenLeeIdentity(),ids);
 let reads=0;
 // The first search's identity read fails; the recovery's succeeds, `first`
 // deciding whether it answers before or after the stripped legacy search.
 const resolveArtistIdentities=async options=>{
  if(++reads===1)throw new Error('identity unavailable');
  if(first==='legacy')await sleep(150,options?.signal);
  return identities.read(options);
 };
 const fetchFn=async(url,init={})=>{
  const u=new URL(url);
  if(!init.body&&u.searchParams.get('w')==='Hacken Lee 红日'&&first==='identity')await sleep(150,init.signal);
  return replayed.fetchFn(url,init);
 };
 const request={recordingProvider:'spotify',recordingItemID:'5lz95PLZn2Bizj5EYEaSXH',title:'紅日 - 電視劇「他來自天堂」主題曲',album:'紅日',duration:287.173,
  artist:'Hacken Lee',creditedArtistNames:['Hacken Lee'],creditedArtistIDs:ids,creditedArtistsComplete:false,resolveArtistIdentities,fetchFn};
 return {run:()=>new QQMusicAPI().searchSong('Hacken Lee',request.title,request),close:()=>identities.close(),reads:()=>reads};
}
for(const first of ['identity','legacy']) {
 test(`a refusal the first search recorded for 1829615 holds in the recovery search when the ${first} answers first`,async()=>{
  const refused=hongriRecovery({conflict:true,first});
  try{await assert.rejects(refused.run(),{code:'recording_mismatch'});assert.equal(refused.reads(),2,'the recovery search ran');}
  finally{refused.close();}
  // Control: without the first search's refusal the recovery selects 1829615.
  const control=hongriRecovery({conflict:false,first});
  try{assert.equal((await control.run()).id,'1829615');}
  finally{control.close();}
 });
}

// S3-R2: a legacy row admitted by its language marker is accepted only while
// the fresh exact-ID detail read with its first sheet passes the same
// identity gates. 紅日 (李克勤, no Smartbox rows): the legacy search names
// 1829615 `红日 (粤语)` at 287 s and the album read admits it.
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
 return {calls:replayed.calls,run:(request=plainHongri)=>new QQMusicAPI().searchSong(request.artist,request.title,{...request,fetchFn})};
}
const withTrack=changes=>body=>({...body,details:{...body.details,data:{...body.details.data,track_info:{...body.details.data.track_info,...changes}}}});
test('a marker-admitted legacy row whose fresh detail contradicts it (287 s legacy, 340 s detail) is refused, with no label',async()=>{
 const outcomes={};
 for(const [name,changes,request] of [['duration',{interval:340}],['ISRC',{isrc:'HKA619900299'},{...plainHongri,isrc:'HKA619900203'}],
  ['explicit',{explicit:true},{...plainHongri,explicit:false}],['version',{title:'红日 (粤语) (Live)'}]]) {
  const contradicted=legacyMarked(withTrack(changes));
  const outcome=await contradicted.run(request).then(song=>`selected ${song.id}`,error=>error.code);
  outcomes[name]=outcome;
  assert.equal(contradicted.calls.filter(c=>isAlbumRead(c.payload)).length,1,name);
 }
 assert.deepEqual(outcomes,{duration:'recording_mismatch',ISRC:'recording_mismatch',explicit:'recording_mismatch',version:'recording_mismatch'});
 // Control: the same detail at 287 s selects 1829615 with its 粤语 label.
 const song=await legacyMarked(body=>body).run();
 assert.equal(song.id,'1829615');assert.equal(song.qqLanguageMarkerEvidence.marker,'粤语');
 assert.deepEqual(song.lyricsData.providerLanguageEvidence.observations.map(o=>o.raw),[1,{id:146,value:'粤语'}]);
 // A detail the batch cannot bind (code 2001) keeps main's fallback: the row's
 // sheet, without the label.
 const unbound=await legacyMarked(body=>({...body,details:{code:2001}})).run();
 assert.equal(unbound.id,'1829615');
 assert.deepEqual(unbound.lyricsData.providerLanguageEvidence?.observations??[],[]);
});

// S3-R3: optional marker proof never costs an eligible unmarked result on the
// Smartbox route either. 相思風雨中: Smartbox finds a marked row on the request's
// album that passes every gate that reads no names; QQ's real unmarked 164395
// comes only from the legacy search after it.
const xiangsi={recordingProvider:'spotify',recordingItemID:'7hy3flRwOGhxa2YJKbgjPl',title:'相思風雨中 - 電視劇「出位江湖」插曲',album:'真情流露-張學友',
 duration:252.6,artist:'湯寶如',creditedArtistNames:['湯寶如'],creditedArtistsComplete:false};
const xiangsiSmartboxKey='相思风雨中 - 电视剧「出位江湖」插曲 汤宝如',xiangsiLegacyKey='汤宝如 相思风雨中 - 电视剧「出位江湖」插曲';
function markedSmartbox() {
 const base=replay.xiangsi.legacyByQuery[xiangsiLegacyKey].find(r=>r.songid===164395);
 const detail={track_info:{id:900000001,mid:'000000000MARK1',name:'相思风雨中 (粤语)',title:'相思风雨中 (粤语)',subtitle:'',interval:252,language:1,
  album:{id:900001,mid:'000000000ALBM1',name:'真情流露-张学友',title:'真情流露-张学友'},singer:structuredClone(base.singer)}};
 return qqReplay({...replay.xiangsi,details:{...replay.xiangsi.details,900000001:detail},
  smartboxByQuery:{...replay.xiangsi.smartboxByQuery,[xiangsiSmartboxKey]:[{id:'900000001',docid:'900000001',mid:'000000000MARK1',name:'相思风雨中 (粤语)',singer:'张学友/汤宝如'}]}});
}
test('Smartbox route: with 650 ms left, a 350 ms QRC, a marked Smartbox row and a stalled album read, QQ still returns the unmarked 164395',async()=>{
 const replayed=markedSmartbox();
 let albumReads=0;
 const fetchFn=async(url,init={})=>{
  const payload=init.body?JSON.parse(init.body):null;
  if(isAlbumRead(payload)){albumReads++;return hangUntilAbort(init.signal);}
  if(isSheetRead(payload)&&!payload.details_900000001)await sleep(350,init.signal);
  return replayed.fetchFn(url,init);
 };
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),650);
 try {
  const song=await new QQMusicAPI().searchSong(xiangsi.artist,xiangsi.title,{...xiangsi,fetchFn,signal:controller.signal,providerDeadlineAtMS:Date.now()+650});
  assert.equal(song.id,'164395');assert.equal(song.qqLanguageMarkerEvidence,undefined);
  assert.equal(song.lyricsData.timingSource.source,'qq:164395:qrc');
  // At most one album read: since round 4 the Smartbox route sends it with
  // the legacy search beside it, and the legacy route waits on that same read
  // while the unmarked sheet is read beside it.
  assert.ok(albumReads<=1);
 }finally{clearTimeout(timer);}
 // Control: with QQ's whole budget left the Smartbox route reads the album as
 // before (an album without the marked row admits nothing) and 164395 wins.
 const unhurried=markedSmartbox();
 const song=await unhurried.api.searchSong(xiangsi.artist,xiangsi.title,{...xiangsi,providerDeadlineAtMS:Date.now()+6000});
 assert.equal(song.id,'164395');
 const order=unhurried.calls.map(c=>!c.payload?(c.url.pathname.endsWith('smartbox_new.fcg')?'smartbox':'legacy'):isAlbumRead(c.payload)?'album':'batch');
 assert.deepEqual(order.slice(0,4),['smartbox','batch','album','legacy']);
});

// S3-R4 / O3-R2: the unmarked-sheet prefetch stays inside hydrate's three
// workers, and no read outlives the selection. Eight legacy rows tie on the
// request's album; a marked row beside them sends the album read (which
// admits nothing: the album holds the unmarked title too).
const tieRequest={recordingProvider:'spotify',creditedArtistsComplete:false,creditedArtistNames:['Test'],title:'Synthetic',album:'Example',duration:120,artist:'Test'};
const singer=[{id:1,mid:'00000000000001',name:'Test'}];
const sheetReads=[];
const tieRow=(value,changes={})=>({songid:value,songmid:String(value).padStart(14,'0'),songname:'Synthetic',albumid:2,albummid:'00000000000002',albumname:'Example',
 interval:120,singer,...changes});
function tieCatalog(sheetFor,{markedFirst=false}={}) {
 // markedFirst: the marked row leads the legacy rows, alone on its own album
 // release (so the album read admits it), and ties with the eight.
 const marked=markedFirst?tieRow(200,{songname:'Synthetic (粤语)',albummid:'00000000000003'}):tieRow(200,{songname:'Synthetic (粤语)'});
 const rows=markedFirst?[marked,...Array.from({length:8},(_,i)=>tieRow(101+i))]:[...Array.from({length:8},(_,i)=>tieRow(101+i)),marked];
 const listed=markedFirst?[marked]:rows;
 let active=0,peak=0;
 const fetchFn=async(url,init={})=>{
  const u=new URL(url),payload=init.body?JSON.parse(init.body):null;
  let body;
  if(!payload)body=u.pathname.endsWith('smartbox_new.fcg')?{code:0,data:{song:{count:0,itemlist:[]}}}:{code:0,data:{song:{list:structuredClone(rows)}}};
  else if(isAlbumRead(payload)) {
   await sleep(30,init.signal);
   body={code:0,album_0:{code:0,data:{albumMid:payload.album_0.param.albumMid,totalNum:listed.length,songList:listed.map(r=>({songInfo:{id:r.songid,mid:r.songmid,name:r.songname,title:r.songname}}))}}};
  }else {
   // A read is in flight from its start until it answers or its abort fires
   // (the client drops it then, whenever the rejection settles).
   let open=true;const end=()=>{if(open){open=false;active--;}};
   active++;peak=Math.max(peak,active);init.signal?.addEventListener('abort',end,{once:true});
   try {
    const value=Object.values(payload).find(e=>e?.method==='GetPlayLyricInfo').param.songId;sheetReads.push(value);
    const sheet=await sheetFor(value,init.signal);
    body={code:0};
    for(const [key,entry] of Object.entries(payload)) {
     if(key==='comm')continue;
     const row=rows.find(r=>r.songid===Number(value));
     body[key]=entry.method==='get_song_detail_yqq'
      ?{code:0,data:{track_info:{id:row.songid,mid:row.songmid,name:row.songname,title:row.songname,subtitle:'',interval:row.interval,album:{id:2,mid:row.albummid,name:'Example'},singer}}}
      :{code:0,data:{songID:value,songName:'',singerName:'',qrc:entry.param.qrc,crypt:1,lyric:entry.param.qrc===1?sheet:f.providerLRC}};
    }
   }finally{end();}
  }
  return {ok:true,status:200,url:String(url),headers:new Map(),json:async()=>body};
 };
 return {fetchFn,active:()=>active,peak:()=>peak};
}
test('an eight-way tie: at most three sheet reads at once, prefetch included, and none active after selection',async()=>{
 const tie=tieCatalog(async(value,signal)=>{await sleep(40,signal);return f.providerQRC;});
 const song=await new QQMusicAPI().searchSong('Test','Synthetic',{...tieRequest,fetchFn:tie.fetchFn});
 assert.ok(['101','102','103','104','105','106','107','108'].includes(song.id));
 assert.ok(tie.peak()<=3,`peak ${tie.peak()}`);
 assert.equal(tie.active(),0);
});
test('a marked row the album admits leads the tie: the prefetched reads past the first three workers stop, so still at most three at once',async()=>{
 sheetReads.length=0;
 const tie=tieCatalog(async(value,signal)=>{await sleep(40,signal);return f.providerQRC;},{markedFirst:true});
 const song=await new QQMusicAPI().searchSong('Test','Synthetic',{...tieRequest,fetchFn:tie.fetchFn});
 // The marked row joined the tie and was hydrated with the eight.
 assert.ok(sheetReads.includes(200));assert.equal(new Set(sheetReads).size,9);
 assert.ok(tie.peak()<=3,`peak ${tie.peak()}`);
 assert.equal(tie.active(),0);
});
test('a proven sheet conflict in the tie stops every prefetched read that is still running',async()=>{
 // 101 and 102 answer at once with different sheets; every other row's read
 // runs until it is aborted.
 const tie=tieCatalog(async(value,signal)=>{
  if(value===101)return f.providerQRC;if(value===102)return f.providerWordConflict;
  return hangUntilAbort(signal);
 });
 await assert.rejects(new QQMusicAPI().searchSong('Test','Synthetic',{...tieRequest,fetchFn:tie.fetchFn}),{code:'recording_mismatch'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(tie.active(),0);
 assert.ok(tie.peak()<=3,`peak ${tie.peak()}`);
});
