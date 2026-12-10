import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {replay,qqReplay} from '../helpers/provider-dialect-replay.js';

// QQ's legacy search (c.y.qq.com/soso/fcgi-bin/client_search_cp) answered
// HTTP 500 after 5.2–5.9 s to every query on 2026-12-10, while Smartbox kept
// answering. The first search of a Spotify theme title waits on that legacy
// search before its theme recovery may run, so a stalled legacy search used
// the whole 6 s provider deadline although the recovery's Smartbox had the
// winning row (紅日 → 1829615).
const f=JSON.parse(readFileSync(new URL('../fixtures/qrc-codec-fixtures.json',import.meta.url)));
const abortError=()=>Object.assign(new Error('cancelled'),{name:'AbortError'});
const wait=(ms,signal)=>new Promise((resolve,reject)=>{
 if(signal?.aborted)return reject(abortError());
 const timer=setTimeout(resolve,ms);
 signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(abortError());},{once:true});
});
const failure=url=>({ok:false,status:500,url:String(url),headers:new Map(),json:async()=>{throw new SyntaxError('empty body');}});
// The legacy search waits `ms` (until the caller aborts) and answers 500.
const stalled=ms=>async(url,init)=>{await wait(ms,init.signal);return failure(url);};
const hangs=async(url,init)=>{await wait(1e9,init.signal);};
const queries=calls=>calls.filter(c=>!c.payload).map(c=>c.url.searchParams.get('key')??c.url.searchParams.get('w'));
const isLegacy=c=>!c.payload&&c.url.pathname.endsWith('client_search_cp');
const isSmartbox=c=>!c.payload&&c.url.pathname.endsWith('smartbox_new.fcg');
// QQ's provider deadline as the Spotify service sets it: an abort at the
// deadline and the same instant as providerDeadlineAtMS.
function deadline(ms) {
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),ms);
 return {signal:controller.signal,providerDeadlineAtMS:Date.now()+ms,clear:()=>clearTimeout(timer)};
}

// The owner's route: the Spotify service's 李克勤 credit for the App Remote
// 紅日 request. Only the recovery's Smartbox query (`红日 李克勤`) lists 1829615.
const hongri={recordingProvider:'spotify',recordingItemID:'5lz95PLZn2Bizj5EYEaSXH',creditedArtistNames:['李克勤'],creditedArtistsComplete:false,
 album:'紅日',duration:287.173};
const hongriTitle=replay.hongri.recording.metadata.title;
const labels=song=>song.lyricsData.providerLanguageEvidence.observations.map(o=>o.raw?.value).filter(Boolean);

test('紅日: a legacy search that stalls 5.7 s and answers 500 no longer costs the Smartbox 1829615 row its 6 s deadline',async()=>{
 const replayed=qqReplay(replay.hongri,{legacy:stalled(5700)}),limit=deadline(6000),started=Date.now();
 try {
  const song=await replayed.api.searchSong('李克勤',hongriTitle,{...hongri,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS});
  const elapsed=Date.now()-started;
  assert.equal(song.id,'1829615');assert.equal(song.title,'红日 (粤语) (《他来自天堂》电视剧主题曲)');
  assert.deepEqual(labels(song),['粤语']);
  assert.ok(elapsed<6000,`answered inside the deadline (${elapsed} ms)`);
  // The unchanged search went first; the recovery started beside its legacy
  // search once that had not answered for a second.
  const legacy=replayed.calls.find(isLegacy),recovery=replayed.calls.find(c=>isSmartbox(c)&&c.url.searchParams.get('key')==='红日 李克勤');
  assert.equal(legacy.url.searchParams.get('w'),'李克勤 红日 - 电视剧「他来自天堂」主题曲');
  assert.ok(recovery.at-legacy.at>=950,`the recovery waited for the legacy search (${recovery.at-legacy.at} ms)`);
 }finally{limit.clear();}
});

test('紅日: a legacy search that never answers is a discovery miss at QQ\'s optional-work margin, once the recovery has its row',async()=>{
 const replayed=qqReplay(replay.hongri,{legacy:hangs}),limit=deadline(3000),started=Date.now();
 try {
  const song=await replayed.api.searchSong('李克勤',hongriTitle,{...hongri,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS});
  const elapsed=Date.now()-started;
  assert.equal(song.id,'1829615');assert.deepEqual(labels(song),['粤语']);
  // The margin is 250 ms before the deadline.
  assert.ok(elapsed>=2700&&elapsed<3000,`answered at the margin (${elapsed} ms)`);
 }finally{limit.clear();}
});

test('紅日: a legacy search that fails at once is a discovery miss, and the recovery runs right after it with main\'s queries',async()=>{
 const replayed=qqReplay(replay.hongri,{legacy:async url=>failure(url)}),limit=deadline(6000);
 try {
  const song=await replayed.api.searchSong('李克勤',hongriTitle,{...hongri,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS});
  assert.equal(song.id,'1829615');assert.deepEqual(labels(song),['粤语']);
  assert.deepEqual(queries(replayed.calls).slice(0,3),['红日 - 电视剧「他来自天堂」主题曲 李克勤','李克勤 红日 - 电视剧「他来自天堂」主题曲','红日 李克勤']);
 }finally{limit.clear();}
});

// A synthetic QQ catalog: `smartbox(key)` lists hints, `legacy(w)` answers
// the legacy search (rows, or a function of the request), details echo the
// rows (a detail given as a function answers each read anew), sheets come
// from `sheets` and `albums(mid,init)` answers an album track-list read
// (rows, or null for code 2001).
const singer=[{id:1,mid:'00000000000001',name:'Test'}];
const row=(value,changes={})=>({songid:Number(value),songmid:String(value).padStart(14,'0'),songname:'Synthetic',albumid:2,albummid:'00000000000002',albumname:'Example',
 interval:120,singer,...changes});
// A detail that answers `answers` in turn, then keeps the last.
const reads=(...answers)=>{let n=0;return ()=>answers[Math.min(n++,answers.length-1)];};
function synthetic({smartbox=()=>[],legacy,details={},sheets={},albums=async()=>null}) {
 const calls=[],rows=new Map(Object.entries(details));
 const fetchFn=async(url,init={})=>{
  const u=new URL(url),payload=init.body?JSON.parse(init.body):null;calls.push({url:u,payload,at:Date.now()});
  let body;
  if(!payload) {
   if(u.pathname.endsWith('smartbox_new.fcg')) {
    const hints=smartbox(u.searchParams.get('key'));
    body={code:0,data:{song:{count:hints.length,itemlist:hints.map(item=>({id:String(item.songid),docid:String(item.songid),mid:item.songmid,name:item.songname,singer:'Test'}))}}};
   }else {
    const answer=await legacy(u.searchParams.get('w'),init);
    if(!Array.isArray(answer))return answer;
    for(const item of answer)if(!rows.has(String(item.songid)))rows.set(String(item.songid),item);
    body={code:0,data:{song:{list:structuredClone(answer)}}};
   }
  }else {
   body={code:0};
   for(const [key,entry] of Object.entries(payload)) {
    if(key==='comm')continue;
    if(entry.method==='get_song_detail_yqq') {
     let item=rows.get(String(entry.param.song_id));if(typeof item==='function')item=item();
     body[key]=item?{code:0,data:{track_info:{id:item.songid,mid:item.songmid,name:item.songname,title:item.songname,subtitle:'',interval:item.interval,
      album:{id:item.albumid,mid:item.albummid,name:item.albumname},singer:item.singer}}}:{code:2001};
    }else if(entry.method==='GetAlbumSongList') {
     const value=entry.param.albumMid,tracks=await albums(value,init);
     body[key]=tracks?{code:0,data:{albumMid:value,totalNum:tracks.length,songList:tracks.map(item=>({songInfo:{id:item.songid,mid:item.songmid,name:item.songname}}))}}
      :{code:2001};
    }else {
     const value=String(entry.param.songId),qrc=entry.param.qrc;
     const lyric=qrc===1?sheets[value]:f.providerLRC;
     body[key]=lyric?{code:0,data:{songID:entry.param.songId,songName:'',singerName:'',qrc,crypt:1,lyric}}:{code:24001};
    }
   }
  }
  return {ok:true,status:200,url:String(url),headers:new Map(),json:async()=>body};
 };
 return {calls,fetchFn};
}
const themed={recordingProvider:'spotify',creditedArtistsComplete:false,creditedArtistNames:['Test'],album:'Example',duration:120};
const themedTitle='Synthetic - 電視劇「Example」主題曲';
const fullLegacy='Test Synthetic - 电视剧「Example」主题曲',strippedLegacy='Test Synthetic';
// The unchanged search's legacy rows arrive after 1.5 s, once the recovery
// beside it (started after 1 s) has already selected 125.
const slowly=(rows,ms=1500)=>async(w,init)=>{if(w===fullLegacy){await wait(ms,init.signal);return rows();}return w===strippedLegacy?[row(125)]:[];};

test('a legacy row that answers in time still wins over the recovery started beside it',async()=>{
 const catalog=synthetic({legacy:slowly(()=>[row(123)]),sheets:{123:f.providerQRC,125:f.providerQRC}}),limit=deadline(6000);
 try {
  const song=await new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS});
  assert.equal(song.id,'123');
  // The recovery did run beside it, and its 125 was set aside.
  assert.ok(queries(catalog.calls).includes(strippedLegacy));
 }finally{limit.clear();}
});

test('a sheet conflict between the legacy search\'s equal rows that answers in time stays final, whatever the recovery beside it found',async()=>{
 const catalog=synthetic({legacy:slowly(()=>[row(123),row(124)]),sheets:{123:f.providerQRC,124:f.providerWordConflict,125:f.providerQRC}}),limit=deadline(6000);
 try {
  await assert.rejects(new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS}),
   {code:'recording_mismatch'});
  assert.ok(queries(catalog.calls).includes(strippedLegacy));
 }finally{limit.clear();}
});

test('conflicting duplicate legacy rows that answer in time stay a refusal, whatever the recovery beside it found',async()=>{
 const catalog=synthetic({legacy:slowly(()=>[row(123),row(123,{interval:121})]),sheets:{123:f.providerQRC,125:f.providerQRC}}),limit=deadline(6000);
 try {
  await assert.rejects(new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS}),
   {code:'recording_mismatch'});
  assert.ok(queries(catalog.calls).includes(strippedLegacy));
 }finally{limit.clear();}
});

test('when the unchanged search learns a refused ID after the recovery started, the recovery runs again from what it learned and rejects that ID',async()=>{
 // Smartbox lists 900 for both titles. QQ details 900 first on another
 // album, so the unchanged search holds no candidate, then on the request's
 // album, so the recovery started beside the legacy search selects 900. The
 // legacy search later names 900 with another MID, which refuses that ID
 // (mergeLegacy). The rerun starts from that refusal and rejects 900.
 const other=row(900,{albumid:3,albummid:'00000000000003',albumname:'Other',interval:200});
 const catalog=synthetic({smartbox:()=>[row(900)],details:{900:reads(other,row(900))},
  legacy:async(w,init)=>{if(w!==fullLegacy)return [];await wait(1500,init.signal);return [row(900,{songmid:'0000000000X900'})];},
  sheets:{900:f.providerQRC}}),limit=deadline(6000);
 try {
  await assert.rejects(new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS}),
   {code:'recording_mismatch'});
  // Beside the legacy search, then again after it.
  assert.equal(queries(catalog.calls).filter(q=>q==='Synthetic Test').length,2);
 }finally{limit.clear();}
});

test('a legacy search that answers within a second sends exactly main\'s requests',async()=>{
 const catalog=synthetic({legacy:slowly(()=>[row(123)],200),sheets:{123:f.providerQRC,125:f.providerQRC}}),limit=deadline(6000);
 try {
  const song=await new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS});
  assert.equal(song.id,'123');
  assert.deepEqual(queries(catalog.calls),['Synthetic - 电视剧「Example」主题曲 Test',fullLegacy]);
 }finally{limit.clear();}
});

test('a theme title whose Smartbox rows hold a compatible row keeps a failed legacy search a provider failure, as on main',async()=>{
 // 123 is compatible but has only a line-timed sheet, so the Smartbox route
 // does not select it before the legacy rows.
 const catalog=synthetic({smartbox:()=>[row(123)],details:{123:row(123)},legacy:async()=>failure('https://c.y.qq.com/soso/fcgi-bin/client_search_cp')});
 await assert.rejects(new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn}),{message:'QQ provider unavailable'});
 assert.deepEqual(queries(catalog.calls),['Synthetic - 电视剧「Example」主题曲 Test',fullLegacy]);
});

test('a theme title whose Smartbox batch is unresolved keeps a failed legacy search a provider failure, as on main',async()=>{
 // Smartbox lists 123, whose detail answers code 2001: the batch is
 // unresolved, so no recovery runs, although the stripped legacy search
 // would list 125.
 const catalog=synthetic({smartbox:key=>key.includes('主题曲')?[row(123)]:[],
  legacy:async w=>w===fullLegacy?failure('https://c.y.qq.com/soso/fcgi-bin/client_search_cp'):[row(125)],sheets:{125:f.providerQRC}});
 await assert.rejects(new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn}),{message:'QQ provider unavailable'});
 assert.deepEqual(queries(catalog.calls),['Synthetic - 电视剧「Example」主题曲 Test',fullLegacy]);
});

test('a marker album the recovery beside the legacy search was reading when it was stopped is read again by the rerun, which admits its marker row',async()=>{
 // The unchanged search's Smartbox lists 901 `Synthetic (粤语)`, whose album
 // (…04) cannot be read, so it holds no candidate. The recovery's Smartbox
 // lists 125 `Synthetic (粤语)` on album …05. The recovery beside the legacy
 // search starts reading …05; the legacy search then names 901 with another
 // MID, so the recovery is stopped with that read pending and runs again.
 const marked=(value,album)=>row(value,{songname:'Synthetic (粤语)',albumid:album,albummid:String(album).padStart(14,'0')});
 const albumReads=[];
 const catalog=synthetic({smartbox:key=>key.includes('主题曲')?[marked(901,4)]:[marked(125,5)],details:{901:marked(901,4),125:marked(125,5)},
  legacy:async(w,init)=>{if(w!==fullLegacy)return [];await wait(1500,init.signal);return [{...marked(901,4),songmid:'0000000000X901'}];},
  albums:async(value,init)=>{
   if(value!=='00000000000005')return null;
   albumReads.push(init.signal);
   // The first read of …05 answers only when stopped.
   if(albumReads.length===1)await wait(1e9,init.signal);
   return [marked(125,5)];
  },sheets:{125:f.providerQRC}}),limit=deadline(6000);
 try {
  const song=await new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS});
  assert.equal(song.id,'125');
  assert.deepEqual(song.qqLanguageMarkerEvidence,{version:1,sourceID:'125',marker:'粤语'});
  // The stopped read, then the rerun's own read.
  assert.equal(albumReads.length,2);assert.equal(albumReads[0].aborted,true);
 }finally{limit.clear();}
});

test('a recovery still running beside the legacy search is stopped when the unchanged search answers',async()=>{
 let held=null;
 const catalog=synthetic({legacy:async(w,init)=>{
  if(w===fullLegacy){await wait(1500,init.signal);return [row(123)];}
  held=init.signal;await wait(1e9,init.signal);
 },sheets:{123:f.providerQRC}}),limit=deadline(6000);
 try {
  const song=await new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS});
  assert.equal(song.id,'123');
  // The recovery's stripped legacy search was sent beside it, and stops with QQ's answer.
  assert.ok(held,'the recovery ran beside the legacy search');assert.equal(held.aborted,true);
 }finally{limit.clear();}
});

test('a failed legacy search whose recovery finds nothing leaves main\'s provider failure',async()=>{
 const catalog=synthetic({legacy:async w=>w===fullLegacy?failure('https://c.y.qq.com/soso/fcgi-bin/client_search_cp'):[]});
 await assert.rejects(new QQMusicAPI().searchSong('Test',themedTitle,{...themed,fetchFn:catalog.fetchFn}),{message:'QQ provider unavailable'});
 assert.deepEqual(queries(catalog.calls),['Synthetic - 电视剧「Example」主题曲 Test',fullLegacy,'Synthetic Test',strippedLegacy]);
});

test('Apple-style and untitled-theme Spotify requests keep main\'s requests and provider failure for a stalled legacy search',async()=>{
 for(const [title,context] of [[themedTitle,{album:'Example',duration:120}],['Synthetic',themed]]) {
  const catalog=synthetic({legacy:stalled(300)}),limit=deadline(6000);
  try {
   await assert.rejects(new QQMusicAPI().searchSong('Test',title,{...context,title,fetchFn:catalog.fetchFn,signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS}),
    {message:'QQ provider unavailable'});
   assert.equal(catalog.calls.length,2);
   assert.ok(catalog.calls.some(isLegacy)&&catalog.calls.some(isSmartbox));
  }finally{limit.clear();}
 }
});
