import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {albumTrackStems} from '../../api/utils/recording-match.js';
import {replay,qqReplay} from '../helpers/provider-dialect-replay.js';

// Code-council round 2 on the provider-dialect branch (S2-R1 to S2-R4).
const f=JSON.parse(readFileSync(new URL('../fixtures/qrc-codec-fixtures.json',import.meta.url)));
const abortError=()=>Object.assign(new Error('cancelled'),{name:'AbortError'});
const hangUntilAbort=signal=>new Promise((_,reject)=>{if(signal?.aborted)return reject(abortError());signal?.addEventListener('abort',()=>reject(abortError()),{once:true});});
const sleep=(ms,signal)=>new Promise((resolve,reject)=>{if(signal?.aborted)return reject(abortError());const timer=setTimeout(resolve,ms);
 signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(abortError());},{once:true});});
const isAlbumRead=payload=>!!payload&&Object.values(payload).some(entry=>entry?.method==='GetAlbumSongList');
const isSheetRead=payload=>!!payload&&Object.values(payload).some(entry=>entry?.method==='GetPlayLyricInfo');
const queries=calls=>calls.filter(c=>!c.payload).map(c=>c.url.searchParams.get('key')??c.url.searchParams.get('w'));
const sheetRequests=calls=>calls.filter(c=>isSheetRead(c.payload)).map(c=>Object.keys(c.payload).filter(k=>k!=='comm').map(k=>`${k}:${c.payload[k].method}:${c.payload[k].param.qrc??''}`).join(','));

// A synthetic QQ catalog. `smartbox(key)` and `legacy(w)` answer searches,
// `details[id]` overrides a song detail (otherwise it echoes the legacy row),
// `sheets[id]` holds QRC bodies and `batchLyric(entry)` may replace the lyric
// subresponse of a detail+QRC batch.
const singer=[{id:1,mid:'00000000000001',name:'Test'}];
const row=(value,changes={})=>({songid:Number(value),songmid:String(value).padStart(14,'0'),songname:'Synthetic',albumid:2,albummid:'00000000000002',albumname:'Example',
 interval:120,singer,...changes});
const trackInfo=(item,changes={})=>({id:item.songid,mid:item.songmid,name:item.songname,title:item.songname,subtitle:'',interval:item.interval,
 album:{id:item.albumid,mid:item.albummid,name:item.albumname},singer:item.singer,...changes});
function synthetic({smartbox=()=>[],legacy=()=>[],details={},sheets={},batchLyric}) {
 const calls=[],rows=new Map();
 const fetchFn=async(url,init={})=>{
  const u=new URL(url),payload=init.body?JSON.parse(init.body):null;calls.push({url:u,payload});
  let body;
  if(!payload) {
   if(u.pathname.endsWith('smartbox_new.fcg')){const hints=smartbox(u.searchParams.get('key'));body={code:0,data:{song:{count:hints.length,itemlist:hints}}};}
   else {const list=legacy(u.searchParams.get('w'));for(const item of list)rows.set(String(item.songid),item);body={code:0,data:{song:{list:structuredClone(list)}}};}
  }else {
   body={code:0};
   const batch=Object.keys(payload).includes('details')&&Object.keys(payload).includes('lyric');
   for(const [key,entry] of Object.entries(payload)) {
    if(key==='comm')continue;
    if(entry.method==='get_song_detail_yqq') {
     const value=String(entry.param.song_id),item=rows.get(value);
     body[key]=details[value]?{code:0,data:{track_info:structuredClone(details[value])}}:item?{code:0,data:{track_info:trackInfo(item)}}:{code:2001};
    }else {
     const value=String(entry.param.songId),qrc=entry.param.qrc;
     const lyric=qrc===1?sheets[value]:f.providerLRC;
     body[key]=lyric?{code:0,data:{songID:entry.param.songId,songName:'',singerName:'',qrc,crypt:1,lyric}}:{code:24001};
     if(batch&&key==='lyric'&&batchLyric)body[key]=batchLyric(body[key]);
    }
   }
  }
  return {ok:true,status:200,url:String(url),headers:new Map(),json:async()=>body};
 };
 return {calls,fetchFn};
}
const themed={recordingProvider:'spotify',creditedArtistsComplete:false,creditedArtistNames:['Test'],title:'Synthetic - 電視劇「Example」主題曲',
 album:'Example',duration:120,artist:'Test'};

// S2-R1: the recovery search starts from what the first search learned per ID.
test('a fresh Smartbox detail that refuses an ID stays a refusal when the recovery search meets a stale legacy echo of it',async()=>{
 // QQ's fresh detail of 123 says 140 s (the request is 120 s); the stripped
 // legacy search echoes the same ID with a stale 120 s.
 const hint={id:'123',docid:'123',mid:'00000000000123',name:'Synthetic',singer:'Test'};
 const catalog=synthetic({smartbox:key=>key.includes('主题曲')?[structuredClone(hint)]:[],legacy:w=>w.includes('主题曲')?[]:[row(123)],
  details:{123:trackInfo(row(123),{interval:140})},sheets:{123:f.providerQRC}});
 await assert.rejects(new QQMusicAPI().searchSong('Test',themed.title,{...themed,fetchFn:catalog.fetchFn}),{code:'recording_mismatch'});
 // The recovery search ran (Smartbox and legacy without the description) and
 // read no sheet for the refused ID.
 assert.deepEqual(queries(catalog.calls),['Synthetic - 电视剧「Example」主题曲 Test','Test Synthetic - 电视剧「Example」主题曲','Synthetic Test','Test Synthetic']);
 assert.equal(sheetRequests(catalog.calls).filter(entry=>entry.includes('lyric')||entry.includes('req')).length,1,'only the Smartbox batch');
 // Control: without the fresh refusal, the stripped legacy row is selected.
 const control=synthetic({legacy:w=>w.includes('主题曲')?[]:[row(123)],sheets:{123:f.providerQRC}});
 assert.equal((await new QQMusicAPI().searchSong('Test',themed.title,{...themed,fetchFn:control.fetchFn})).id,'123');
});

test('an ID the first search excluded by its fresh interval stays excluded in the recovery search',async()=>{
 // A fresh detail with an unusable singer list but a valid 140 s interval
 // excludes 123; the stripped legacy search echoes it at 120 s.
 const hint={id:'123',docid:'123',mid:'00000000000123',name:'Synthetic',singer:'Test'};
 const catalog=synthetic({smartbox:key=>key.includes('主题曲')?[structuredClone(hint)]:[],legacy:w=>w.includes('主题曲')?[]:[row(123)],
  details:{123:trackInfo(row(123),{interval:140,singer:[]})},sheets:{123:f.providerQRC}});
 // Both searches find no usable row: QQ answers "nothing found".
 assert.equal(await new QQMusicAPI().searchSong('Test',themed.title,{...themed,fetchFn:catalog.fetchFn}),null);
 assert.equal(queries(catalog.calls).length,4);
 assert.equal(sheetRequests(catalog.calls).length,1,'only the Smartbox batch');
});

// S2-R2: a competing rendition's dialect suffix in any spelling.
test('album uniqueness: a competing track spelled 红日-国语版, 红日：国语版 and the like blocks marker admission',async()=>{
 const spellings=['红日-国语版','红日：国语版','红日:国语版','红日－国语','红日-国语','红日 -国语版','紅日-國語版','红日-粤语版','紅日：粵語','红日 国语版','红日国语','红日 - 国语版'];
 for(const spelling of spellings)assert.ok(albumTrackStems(spelling).includes('红日'),spelling);
 // A different song that only starts the same is not a rendition of it.
 assert.deepEqual(albumTrackStems('红日初升'),['红日初升']);
 const hongri={recordingProvider:'spotify',title:'紅日 - 電視劇「他來自天堂」主題曲',album:'紅日',duration:287.173,artist:'李克勤',creditedArtistNames:['李克勤'],creditedArtistsComplete:false};
 for(const spelling of spellings) {
  const album=value=>({...value,totalNum:value.totalNum+1,songList:[...value.songList,{songInfo:{id:1829699,mid:'000000000AAAAA',name:spelling,title:spelling,subtitle:''}}]});
  const replayed=qqReplay(replay.hongri,{album});
  await assert.rejects(replayed.api.searchSong(hongri.artist,hongri.title,hongri),{code:'recording_mismatch'},spelling);
  assert.equal(replayed.calls.filter(c=>isAlbumRead(c.payload)).length,1,spelling);
 }
 // Control: the real album still admits 1829615.
 const song=await qqReplay(replay.hongri).api.searchSong(hongri.artist,hongri.title,hongri);
 assert.equal(song.id,'1829615');
});

// S2-R3: optional marker proof never costs the eligible unmarked result.
// 相思風雨中: a marked row on the request's album joins the unchanged search's
// legacy rows; QQ's real unmarked 164395 is the answer whenever that row is
// not admitted.
const xiangsi={recordingProvider:'spotify',recordingItemID:'7hy3flRwOGhxa2YJKbgjPl',title:'相思風雨中 - 電視劇「出位江湖」插曲',album:'真情流露-張學友',
 duration:252.6,artist:'湯寶如',creditedArtistNames:['湯寶如'],creditedArtistsComplete:false};
const xiangsiLegacyKey='汤宝如 相思风雨中 - 电视剧「出位江湖」插曲';
test('with 650 ms left, a 350 ms QRC and a stalled album read, QQ still returns the unmarked 164395',async()=>{
 const legacy=replay.xiangsi.legacyByQuery[xiangsiLegacyKey],base=legacy.find(r=>r.songid===164395);
 const marked={...structuredClone(base),songid:900000001,songmid:'000000000MARK1',songname:'相思风雨中 (粤语)',albumid:900001,albummid:'000000000ALBM1',
  albumname:'真情流露-张学友',interval:252};
 const replayed=qqReplay({...replay.xiangsi,legacyByQuery:{...replay.xiangsi.legacyByQuery,[xiangsiLegacyKey]:[marked,...legacy]}});
 let albumReads=0;
 const fetchFn=async(url,init={})=>{
  const payload=init.body?JSON.parse(init.body):null;
  if(isAlbumRead(payload)){albumReads++;return hangUntilAbort(init.signal);}
  if(isSheetRead(payload))await sleep(350,init.signal);
  return replayed.fetchFn(url,init);
 };
 // QQ's provider deadline: the hedged lookup aborts QQ 650 ms from now.
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),650);
 try {
  const song=await new QQMusicAPI().searchSong(xiangsi.artist,xiangsi.title,{...xiangsi,fetchFn,signal:controller.signal,providerDeadlineAtMS:Date.now()+650});
  assert.equal(song.id,'164395');assert.equal(song.qqLanguageMarkerEvidence,undefined);
  assert.equal(song.lyricsData.timingSource.source,'qq:164395:qrc');
  assert.equal(albumReads,1);
 }finally{clearTimeout(timer);}
});

// S2-R4: a failed lyric subresponse in a successful Spotify batch.
const spotify={recordingProvider:'spotify',creditedArtistsComplete:true,creditedArtistNames:['Test'],title:'Synthetic',album:'Example',duration:120};
test('a Spotify batch whose lyric subresponse fails (code 2001) falls back to the standalone QRC request, as on main',async()=>{
 const catalog=synthetic({legacy:()=>[row(123)],sheets:{123:f.providerQRC},batchLyric:()=>({code:2001})});
 const song=await new QQMusicAPI().searchSong('Test','Synthetic',{...spotify,fetchFn:catalog.fetchFn});
 assert.equal(song.lyricsData.timingSource.source,'qq:123:qrc');
 assert.deepEqual(sheetRequests(catalog.calls),['details:get_song_detail_yqq:,lyric:GetPlayLyricInfo:1','req:GetPlayLyricInfo:1']);
 // The batch's detail still binds the language evidence to this ID.
 assert.deepEqual(song.lyricsData.providerLanguageEvidence.source,{provider:'qq',id:'123'});
});

test('a batch lyric subresponse that names another song stays a refusal: no standalone retry',async()=>{
 const catalog=synthetic({legacy:()=>[row(123)],sheets:{123:f.providerQRC},batchLyric:value=>({...value,data:{...value.data,songID:999}})});
 await assert.rejects(new QQMusicAPI().searchSong('Test','Synthetic',{...spotify,fetchFn:catalog.fetchFn}),{code:'recording_mismatch'});
 assert.deepEqual(sheetRequests(catalog.calls),['details:get_song_detail_yqq:,lyric:GetPlayLyricInfo:1']);
});
