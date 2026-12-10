import test from 'node:test';
import assert from 'node:assert/strict';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {f,wait,stalled,hangs,fails,deadline,row,longAudio,catalog,isLegacy,isHintBatch,ledger} from '../helpers/qq-legacy-outage.js';

// Since 2026-12-09 QQ's legacy search (client_search_cp) answers HTTP 500
// after about 5.7 s to every query, while Smartbox and musicu answer. Main
// waits on it for every search that Smartbox does not settle. 吻別 by 张学友:
// Smartbox lists the measured 105648715 beside a long-audio item that names
// no singer (`《吻别》张学友：…`, singer ""), and main ends its Smartbox route
// at that hint, so QQ answered nothing for 吻別 (Spotify and Apple Music).

// 吻別's shape: the measured winner 123, and a long-audio item with no singer.
const wenbie=()=>[row(123),longAudio(901)];
const spotify={recordingProvider:'spotify',recordingItemID:'1k0YFNylstvLBC3C5vPWP9',creditedArtistsComplete:false,creditedArtistNames:['Test'],album:'Example',duration:120};
const apple={album:'Example',duration:120,catalog_id:'1443431915'};
const routes=[['Spotify',spotify],['Apple Music',apple]];
const search=(fetchFn,context,limit)=>new QQMusicAPI().searchSong('Test','Synthetic',{...context,fetchFn,...(limit?{signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS}:{})});

for(const [name,context] of routes) {
 test(`${name}, a title with no theme description: a legacy search that stalls 5.7 s and answers 500 no longer costs the Smartbox row its 6 s deadline`,async()=>{
  const qq=catalog({smartbox:wenbie,legacy:stalled(5700),sheets:{123:f.providerQRC}}),limit=deadline(6000),started=Date.now();
  try {
   const song=await search(qq.fetchFn,context,limit),elapsed=Date.now()-started;
   assert.equal(song.id,'123');assert.ok(song.lyricsData.lines.some(line=>line.vocalTiming));
   assert.ok(elapsed<6000,`answered inside the deadline (${elapsed} ms)`);
   // Main's requests first: Smartbox, then the legacy search. The deferred
   // hints were read a second later, beside the silent legacy search, and
   // the long-audio item was read and set aside like any other hint.
   const legacy=qq.calls.find(isLegacy),batch=qq.calls.find(isHintBatch);
   assert.deepEqual(ledger(qq.calls).slice(0,3),['smartbox_new.fcg Synthetic Test','client_search_cp Test Synthetic','details_123,lyric_123,details_901,lyric_901']);
   assert.ok(batch.at-legacy.at>=950,`the deferred hints waited for the legacy search (${batch.at-legacy.at} ms)`);
   assert.equal(qq.calls.filter(isLegacy).length,1);
  }finally{limit.clear();}
 });
}

test('a legacy search that fails at once has the deferred hints read at once',async()=>{
 const qq=catalog({smartbox:wenbie,legacy:fails,sheets:{123:f.providerQRC}}),limit=deadline(6000),started=Date.now();
 try {
  const song=await search(qq.fetchFn,spotify,limit);
  assert.equal(song.id,'123');assert.ok(Date.now()-started<500,'answered without waiting for a margin');
 }finally{limit.clear();}
});

test('a legacy search that never answers is a discovery miss at QQ\'s optional-work margin, once the deferred hints have their row',async()=>{
 const qq=catalog({smartbox:wenbie,legacy:hangs,sheets:{123:f.providerQRC}}),limit=deadline(3000),started=Date.now();
 try {
  const song=await search(qq.fetchFn,apple,limit),elapsed=Date.now()-started;
  assert.equal(song.id,'123');
  // The margin is 250 ms before the deadline.
  assert.ok(elapsed>=2700&&elapsed<3000,`answered at the margin (${elapsed} ms)`);
 }finally{limit.clear();}
});

test('without a provider deadline, the deferred row answers once the stalled legacy search fails',async()=>{
 const qq=catalog({smartbox:wenbie,legacy:stalled(1500),sheets:{123:f.providerQRC}}),started=Date.now();
 const song=await search(qq.fetchFn,spotify);
 assert.equal(song.id,'123');assert.ok(Date.now()-started>=1450);
});

// Legacy rows that arrive in time keep their precedence. 124 is the only
// legacy row; the rerun beside it (started after 1 s) has already found 123.
const slowly=(rows,ms=1500)=>async(w,init)=>{await wait(ms,init.signal);return rows();};
for(const [name,context] of routes) {
 test(`${name}: legacy rows that answer in time still win over the deferred hints read beside them`,async()=>{
  const qq=catalog({smartbox:wenbie,legacy:slowly(()=>[row(124)]),sheets:{123:f.providerQRC,124:f.providerQRC}}),limit=deadline(6000);
  try {
   const song=await search(qq.fetchFn,context,limit);
   assert.equal(song.id,'124');
   // The rerun ran beside the legacy search, and was stopped when it answered.
   const batch=qq.calls.find(isHintBatch);
   assert.ok(batch,'the deferred hints were read beside the legacy search');
   assert.ok(qq.calls.filter(c=>c.at>=batch.at).some(c=>c.signal?.aborted),'the rerun was stopped');
  }finally{limit.clear();}
 });
}

test('a rerun still reading when legacy rows answer in time is stopped then, before the legacy row is read',async()=>{
 // The deferred hint batch answers only when stopped.
 const qq=catalog({smartbox:wenbie,legacy:slowly(()=>[row(124)]),sheets:{123:f.providerQRC,124:f.providerQRC}}),limit=deadline(6000);
 let stoppedAt=null;
 const fetchFn=async(url,init={})=>{
  const payload=init.body?JSON.parse(init.body):null;
  if(payload&&Object.keys(payload).some(key=>key.startsWith('details_'))) {
   init.signal.addEventListener('abort',()=>{stoppedAt??=Date.now();},{once:true});
   await wait(1e9,init.signal);
  }
  return qq.fetchFn(url,init);
 };
 try {
  const song=await search(fetchFn,spotify,limit);
  assert.equal(song.id,'124');
  const legacy=qq.calls.find(c=>!c.payload&&c.url.pathname.endsWith('client_search_cp')),sheet=qq.calls.find(c=>c.at>legacy.at&&c.payload);
  assert.ok(stoppedAt!==null&&stoppedAt<=sheet.at,`stopped when the legacy rows arrived (${stoppedAt-legacy.at} ms after the legacy search, its row read ${sheet.at-legacy.at} ms after)`);
 }finally{limit.clear();}
});

test('a sheet conflict between legacy rows that answer in time stays final, whatever the deferred hints found',async()=>{
 const qq=catalog({smartbox:wenbie,legacy:slowly(()=>[row(124),row(125)]),sheets:{123:f.providerQRC,124:f.providerQRC,125:f.providerWordConflict}}),limit=deadline(6000);
 try {
  await assert.rejects(search(qq.fetchFn,spotify,limit),{code:'recording_mismatch'});
  assert.ok(qq.calls.some(isHintBatch));
 }finally{limit.clear();}
});

test('conflicting duplicate legacy rows that answer in time stay a refusal, whatever the deferred hints found',async()=>{
 const qq=catalog({smartbox:wenbie,legacy:slowly(()=>[row(124),row(124,{interval:121})]),sheets:{123:f.providerQRC,124:f.providerQRC}}),limit=deadline(6000);
 try {
  await assert.rejects(search(qq.fetchFn,apple,limit),{code:'recording_mismatch'});
  assert.ok(qq.calls.some(isHintBatch));
 }finally{limit.clear();}
});

for(const [name,context] of routes) {
 test(`${name}: a legacy search that answers within a second sends exactly main's requests`,async()=>{
  const qq=catalog({smartbox:wenbie,legacy:slowly(()=>[row(124)],200),sheets:{123:f.providerQRC,124:f.providerQRC}}),limit=deadline(6000);
  try {
   const song=await search(qq.fetchFn,context,limit);
   assert.equal(song.id,'124');
   // Main's ledger: Smartbox (its answer ends at the unnamed hint), the
   // legacy search, then the legacy row's sheet (with its detail, for a
   // Spotify request). Smartbox's hints are never read.
   assert.deepEqual(ledger(qq.calls),['smartbox_new.fcg Synthetic Test','client_search_cp Test Synthetic',
    context.recordingProvider==='spotify'?'details,lyric':'req']);
  }finally{limit.clear();}
 });
}

// What may replace the legacy list. Without it, QQ selects only what main's
// Smartbox route selects without it: the best rows, each with a measured
// sheet from the hint batch. A row with only a line-timed sheet waited for
// the legacy rows on main, and with no legacy rows it is refused.
for(const [name,context] of routes) {
 test(`${name}: without the legacy rows, a compatible Smartbox row with only a line-timed sheet is refused`,async()=>{
  const qq=catalog({smartbox:wenbie,legacy:stalled(1500),sheets:{}}),limit=deadline(6000);
  try {
   await assert.rejects(search(qq.fetchFn,context,limit),{message:'QQ provider unavailable'});
   // Its hints were read, and its sheet too, but nothing was selected.
   assert.ok(qq.calls.some(isHintBatch));
   assert.ok(qq.calls.some(c=>c.payload&&Object.values(c.payload).some(entry=>entry?.param?.qrc===0)),'the line-timed sheet was read');
  }finally{limit.clear();}
 });
}

test('a deferred hint QQ cannot read, within the request\'s duration, leaves the hints unresolved and refuses the measured row',async()=>{
 // 珊瑚海's shape: `《珊瑚海》周杰伦完整版` lasts 255 s like the 256 s request,
 // and its detail names a singer with ID 0 and no album.
 const qq=catalog({smartbox:()=>[row(123),longAudio(901,121)],legacy:stalled(1500),sheets:{123:f.providerQRC}}),limit=deadline(6000);
 try {
  await assert.rejects(search(qq.fetchFn,spotify,limit),{message:'QQ provider unavailable'});
  assert.ok(qq.calls.some(isHintBatch));
 }finally{limit.clear();}
});

test('equal deferred rows with conflicting measured sheets are refused',async()=>{
 const qq=catalog({smartbox:()=>[row(123),row(124),longAudio(901)],legacy:fails,sheets:{123:f.providerQRC,124:f.providerWordConflict}});
 await assert.rejects(search(qq.fetchFn,apple),{message:'QQ provider unavailable'});
 assert.ok(qq.calls.some(isHintBatch));
});

test('a deferred row on another album than the request is what main\'s Smartbox route selects when measured, and is refused when line-timed',async()=>{
 // 123 is compatible (no edition labels) but on another album: the legacy
 // list might hold the request's own album. Without it, a measured 123 is
 // what main's Smartbox route selects, and an unmeasured one is refused.
 const other=row(123,{albumid:3,albummid:'00000000000003',albumname:'Other'});
 for(const [sheets,expected] of [[{123:f.providerQRC},'123'],[{},null]]) {
  const qq=catalog({smartbox:()=>[other,longAudio(901)],legacy:fails,sheets});
  if(expected)assert.equal((await search(qq.fetchFn,spotify)).id,expected);
  else await assert.rejects(search(qq.fetchFn,spotify),{message:'QQ provider unavailable'});
 }
});

test('a Smartbox answer whose hints conflict after an unnamed hint stays main\'s Smartbox failure, with no hints deferred',async()=>{
 // Main ends this Smartbox answer at the unnamed hint, before it sees the
 // conflict, so the search is not unresolved and the legacy rows select 124.
 const smartbox=()=>[row(123),longAudio(901),row(123,{songmid:'0000000000X123'})];
 const healthy=catalog({smartbox,legacy:async()=>[row(124)],sheets:{123:f.providerQRC,124:f.providerQRC}});
 assert.equal((await search(healthy.fetchFn,spotify)).id,'124');
 assert.ok(!healthy.calls.some(isHintBatch));
 // With the legacy search failing, nothing is deferred: main's provider failure.
 const outage=catalog({smartbox,legacy:fails,sheets:{123:f.providerQRC}});
 await assert.rejects(search(outage.fetchFn,spotify),{message:'QQ provider unavailable'});
 assert.ok(!outage.calls.some(isHintBatch));
});

for(const [name,context] of routes) {
 test(`${name}: a Smartbox answer whose first unnamed hint repeats an ID under another MID stays main's Smartbox failure`,async()=>{
  // Main fails at the unnamed hint itself, before it compares its MID, so the
  // search is not unresolved and the healthy legacy rows select 124 (backend
  // 7a9cab1), with main's requests.
  const smartbox=()=>[row(123),{...longAudio(901),songid:123,songmid:'0000000000X123'}];
  const healthy=catalog({smartbox,legacy:async()=>[row(124)],sheets:{123:f.providerQRC,124:f.providerQRC}});
  assert.equal((await search(healthy.fetchFn,context)).id,'124');
  assert.deepEqual(ledger(healthy.calls),['smartbox_new.fcg Synthetic Test','client_search_cp Test Synthetic',
   context.recordingProvider==='spotify'?'details,lyric':'req']);
  // With the legacy search failing, nothing was deferred: main's provider failure.
  const outage=catalog({smartbox,legacy:fails,sheets:{123:f.providerQRC}});
  await assert.rejects(search(outage.fetchFn,context),{message:'QQ provider unavailable'});
  assert.ok(!outage.calls.some(isHintBatch));
 });
}

test('a Smartbox answer with no unnamed hint keeps main\'s legacy failure when it holds nothing measured',async()=>{
 const qq=catalog({smartbox:()=>[row(123)],legacy:stalled(300),sheets:{}}),limit=deadline(6000);
 try {
  await assert.rejects(search(qq.fetchFn,spotify,limit),{message:'QQ provider unavailable'});
  // Main's requests: Smartbox, its batch, 123's line-timed sheet, the legacy search.
  assert.deepEqual(ledger(qq.calls),['smartbox_new.fcg Synthetic Test','details_123,lyric_123','req','client_search_cp Test Synthetic']);
 }finally{limit.clear();}
});

// A Spotify theme title. Its first search queries the full title; its theme
// recovery (started beside a legacy search silent for a second) queries the
// title without the description. 123 is the measured row.
const themeTitle='Synthetic - 电视剧「Example」主题曲',themed=row(123,{songname:'Synthetic (《Example》电视剧主题曲)'});
const fullTitle=key=>key.includes('主题曲');
const themeSearch=(fetchFn,limit)=>new QQMusicAPI().searchSong('Test',themeTitle,{...spotify,fetchFn,
 ...(limit?{signal:limit.signal,providerDeadlineAtMS:limit.providerDeadlineAtMS}:{})});
const legacyQuery=c=>isLegacy(c)?c.url.searchParams.get('w'):null;

test('a theme recovery whose own deferred hints find the row releases it before the recovery\'s scope ends (legacy stalled 5.7 s, deadline 6 s)',async context=>{
 // Only the recovery's Smartbox lists 123, beside an unnamed hint, so the
 // recovery reruns its search with those hints beside its own silent legacy
 // search, inside the theme recovery's optional scope. That scope ends at
 // QQ's optional-work margin, the instant the rerun's row used to be
 // released, so the row was lost to a timer tie (2 of 6 runs selected).
 // A controlled clock advances 1 ms at a time and lets the work settle
 // between steps, so the test asserts the order of the two cutoffs, not how
 // fast the event loop runs.
 context.mock.timers.enable({apis:['setTimeout','Date']});
 const qq=catalog({smartbox:key=>fullTitle(key)?[]:[themed,longAudio(901)],legacy:stalled(5700),sheets:{123:f.providerQRC}}),limit=deadline(6000);
 let stopped=null,settled=false;
 const fetchFn=async(url,init={})=>{
  // The recovery's own legacy search stops when the recovery answers.
  if(String(url).includes('client_search_cp')&&new URL(url).searchParams.get('w')==='Test Synthetic')
   init.signal.addEventListener('abort',()=>{stopped=Date.now();},{once:true});
  return qq.fetchFn(url,init);
 };
 const settle=async()=>{for(let round=0;round<3;round++)await new Promise(resolve=>setImmediate(resolve));};
 try {
  const work=themeSearch(fetchFn,limit).finally(()=>{settled=true;});
  for(let step=0;step<6000&&!settled;step++){await settle();context.mock.timers.tick(1);}
  await settle();
  const song=await work;
  assert.equal(song.id,'123');assert.ok(song.lyricsData.lines.some(line=>line.vocalTiming));
  // The recovery released its row before the scope it runs in ends (QQ's
  // optional-work margin, 250 ms before the deadline), not at it.
  const scopeEnds=limit.providerDeadlineAtMS-250;
  assert.ok(stopped!==null&&stopped<scopeEnds,`the recovery answered before its scope ended (${stopped-scopeEnds} ms)`);
  assert.deepEqual(qq.calls.filter(isLegacy).map(legacyQuery),['Test Synthetic - 电视剧「Example」主题曲','Test Synthetic']);
  assert.equal(qq.calls.filter(isHintBatch).length,1);
 }finally{limit.clear();}
});

// The first search of a theme title holds no row when its Smartbox answer is
// deferred, so it has both: the rerun of its own search with those hints,
// and the theme recovery.
test('a theme title\'s first search has its deferred hints read beside its stalled legacy search, when the recovery\'s Smartbox lists nothing',async()=>{
 const qq=catalog({smartbox:key=>fullTitle(key)?[themed,longAudio(901)]:[],legacy:stalled(5700),sheets:{123:f.providerQRC}}),limit=deadline(6000);
 try {
  const song=await themeSearch(qq.fetchFn,limit);
  assert.equal(song.id,'123');
  const legacy=qq.calls.find(isLegacy),batch=qq.calls.find(isHintBatch);
  assert.deepEqual(batch&&ledger([batch]),['details_123,lyric_123,details_901,lyric_901']);
  assert.ok(batch.at-legacy.at>=950,`the deferred hints waited for the legacy search (${batch.at-legacy.at} ms)`);
 }finally{limit.clear();}
});

test('a theme title\'s first search whose legacy search fails at once reads its deferred hints before the recovery',async()=>{
 const qq=catalog({smartbox:key=>fullTitle(key)?[themed,longAudio(901)]:[],legacy:fails,sheets:{123:f.providerQRC}});
 const song=await themeSearch(qq.fetchFn);
 assert.equal(song.id,'123');
 // Its own answer came first, so the recovery never ran.
 assert.deepEqual(ledger(qq.calls),['smartbox_new.fcg Synthetic - 电视剧「Example」主题曲 Test','client_search_cp Test Synthetic - 电视剧「Example」主题曲',
  'details_123,lyric_123,details_901,lyric_901']);
});

test('a theme title\'s first search whose deferred hints select nothing leaves the answer to the recovery',async()=>{
 // The first search's deferred row is line-timed (refused without the legacy
 // rows); the recovery's Smartbox lists the measured 124.
 const recovered=row(124,{songname:'Synthetic (《Example》电视剧主题曲)'});
 const qq=catalog({smartbox:key=>fullTitle(key)?[themed,longAudio(901)]:[recovered],legacy:stalled(5700),sheets:{124:f.providerQRC}}),limit=deadline(6000);
 try {
  const song=await themeSearch(qq.fetchFn,limit);
  assert.equal(song.id,'124');
  assert.ok(ledger(qq.calls).includes('details_123,lyric_123,details_901,lyric_901'),'the first search\'s deferred hints were read');
 }finally{limit.clear();}
});

test('a theme title\'s first search whose legacy search answers in time never reads its deferred hints',async()=>{
 // A healthy legacy search with no rows: main's ledger, and the recovery
 // answers as on main (here: nothing).
 const qq=catalog({smartbox:key=>fullTitle(key)?[themed,longAudio(901)]:[],legacy:async()=>[],sheets:{123:f.providerQRC}});
 assert.equal(await themeSearch(qq.fetchFn),null);
 assert.deepEqual(ledger(qq.calls),['smartbox_new.fcg Synthetic - 电视剧「Example」主题曲 Test','client_search_cp Test Synthetic - 电视剧「Example」主题曲',
  'smartbox_new.fcg Synthetic Test','client_search_cp Test Synthetic']);
});
