import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {QQMusicAPI} from '../../api/music-apis/qq.js';
import {replay,qqReplay} from '../helpers/provider-dialect-replay.js';

// Code-council round 1 on the provider-dialect branch: the theme-title
// recovery search, marker admission's album read and the B1 detail batch.
const f=JSON.parse(readFileSync(new URL('../fixtures/qrc-codec-fixtures.json',import.meta.url)));
const abortError=()=>Object.assign(new Error('cancelled'),{name:'AbortError'});
const hangUntilAbort=signal=>new Promise((_,reject)=>{if(signal?.aborted)return reject(abortError());signal?.addEventListener('abort',()=>reject(abortError()),{once:true});});
const isAlbumRead=payload=>!!payload&&Object.values(payload).some(entry=>entry?.method==='GetAlbumSongList');
const queries=calls=>calls.filter(c=>!c.payload).map(c=>c.url.searchParams.get('key')??c.url.searchParams.get('w'));

// A synthetic QQ catalog: Smartbox answers nothing, the legacy search answers
// `legacy(w)`, details echo the legacy rows and sheets come from `sheets`.
const singer=[{id:1,mid:'00000000000001',name:'Test'}];
const row=(value,changes={})=>({songid:Number(value),songmid:String(value).padStart(14,'0'),songname:'Synthetic',albumid:2,albummid:'00000000000002',albumname:'Example',
 interval:120,singer,...changes});
function synthetic({legacy,sheets={},failBatch=false}) {
 const calls=[],rows=new Map();
 const fetchFn=async(url,init={})=>{
  const u=new URL(url),payload=init.body?JSON.parse(init.body):null;calls.push({url:u,payload});
  if(failBatch&&payload?.details&&payload?.lyric)return {ok:false,status:500,url:String(url),headers:new Map(),json:async()=>({})};
  let body;
  if(!payload) {
   if(u.pathname.endsWith('smartbox_new.fcg'))body={code:0,data:{song:{count:0,itemlist:[]}}};
   else {const list=legacy(u.searchParams.get('w'));for(const item of list)rows.set(String(item.songid),item);body={code:0,data:{song:{list:structuredClone(list)}}};}
  }else {
   body={code:0};
   for(const [key,entry] of Object.entries(payload)) {
    if(key==='comm')continue;
    if(entry.method==='get_song_detail_yqq') {
     const item=rows.get(String(entry.param.song_id));
     body[key]=item?{code:0,data:{track_info:{id:item.songid,mid:item.songmid,name:item.songname,title:item.songname,subtitle:'',interval:item.interval,
      album:{id:item.albumid,mid:item.albummid,name:item.albumname},singer:item.singer}}}:{code:2001};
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
const themed={recordingProvider:'spotify',creditedArtistsComplete:false,creditedArtistNames:['Test'],title:'Synthetic - 電視劇「Example」主題曲',
 album:'Example',duration:120,artist:'Test'};

// S-R1 / O-R1: the recovery search runs only after a pure discovery miss.
test('a proven sheet conflict between equal rows in the unchanged search stays final: no recovery search',async()=>{
 // The unchanged search finds two equal rows whose sheets disagree; the
 // stripped search would find a third row with a clean sheet.
 const catalog=synthetic({legacy:w=>w.includes('主题曲')?[row(123),row(124)]:[row(125)],
  sheets:{123:f.providerQRC,124:f.providerWordConflict,125:f.providerQRC}});
 await assert.rejects(new QQMusicAPI().searchSong('Test',themed.title,{...themed,fetchFn:catalog.fetchFn}),{code:'recording_mismatch'});
 assert.deepEqual(queries(catalog.calls),['Synthetic - 电视剧「Example」主题曲 Test','Test Synthetic - 电视剧「Example」主题曲']);
 // Control: with no row in the unchanged search, the stripped search runs and selects 125.
 const missed=synthetic({legacy:w=>w.includes('主题曲')?[]:[row(125)],sheets:{125:f.providerQRC}});
 const song=await new QQMusicAPI().searchSong('Test',themed.title,{...themed,fetchFn:missed.fetchFn});
 assert.equal(song.id,'125');assert.equal(queries(missed.calls).length,4);
});

test('unresolved metadata in the unchanged search (a Smartbox detail answering 2001) stays final: no recovery search',async()=>{
 const fullKey='红日 - 电视剧「他来自天堂」主题曲 李克勤';
 const section={...replay.hongri,smartboxByQuery:{...replay.hongri.smartboxByQuery,
  [fullKey]:[{id:'999999001',docid:'999999001',mid:'000000000ZZZZZ',name:'红日',singer:'李克勤'}]}};
 const replayed=qqReplay(section);
 await assert.rejects(replayed.api.searchSong('李克勤',replay.hongri.recording.metadata.title,{recordingProvider:'spotify',creditedArtistsComplete:false,
  creditedArtistNames:['李克勤'],title:replay.hongri.recording.metadata.title,album:'紅日',duration:287.173}),{code:'recording_mismatch'});
 assert.deepEqual(queries(replayed.calls),[fullKey,'李克勤 红日 - 电视剧「他来自天堂」主题曲']);
 assert.ok(replayed.calls.every(c=>!isAlbumRead(c.payload)));
});

// S-R3: marker admission's album read.
// 相思風雨中: a marked row on the request's album (相思风雨中 (粤语), album
// 真情流露-张学友) joins the unchanged search's legacy rows. QQ's real
// unmarked row 164395 is the answer whenever that row is not admitted.
const xiangsi={recordingProvider:'spotify',recordingItemID:'7hy3flRwOGhxa2YJKbgjPl',title:'相思風雨中 - 電視劇「出位江湖」插曲',album:'真情流露-張學友',
 duration:252.6,artist:'湯寶如',creditedArtistNames:['湯寶如'],creditedArtistsComplete:false};
const xiangsiLegacyKey='汤宝如 相思风雨中 - 电视剧「出位江湖」插曲';
function withMarkedRow(interval) {
 const legacy=replay.xiangsi.legacyByQuery[xiangsiLegacyKey],base=legacy.find(r=>r.songid===164395);
 const marked={...structuredClone(base),songid:900000001,songmid:'000000000MARK1',songname:'相思风雨中 (粤语)',albumid:900001,albummid:'000000000ALBM1',
  albumname:'真情流露-张学友',interval};
 const replayed=qqReplay({...replay.xiangsi,legacyByQuery:{...replay.xiangsi.legacyByQuery,[xiangsiLegacyKey]:[marked,...legacy]}});
 let albumReads=0;
 // The album list never answers (until the caller aborts).
 const fetchFn=async(url,init={})=>{
  if(isAlbumRead(init.body?JSON.parse(init.body):null)){albumReads++;replayed.calls.push({url:new URL(url),payload:JSON.parse(init.body)});return hangUntilAbort(init.signal);}
  return replayed.fetchFn(url,init);
 };
 return {fetchFn,calls:replayed.calls,albumReads:()=>albumReads};
}
test('a marked row the duration gate refuses never reads its album, so a stalled album list cannot cost the unmarked 164395',async()=>{
 const catalog=withMarkedRow(200),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),3000);
 try {
  const song=await new QQMusicAPI().searchSong(xiangsi.artist,xiangsi.title,{...xiangsi,fetchFn:catalog.fetchFn,signal:controller.signal});
  assert.equal(song.id,'164395');assert.equal(catalog.albumReads(),0);
 }finally{clearTimeout(timer);}
});

test('a stalled album read for a marked row that passes the gates is bounded and leaves the unmarked 164395',async()=>{
 const catalog=withMarkedRow(252),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),3000);
 const started=Date.now();
 try {
  const song=await new QQMusicAPI().searchSong(xiangsi.artist,xiangsi.title,{...xiangsi,fetchFn:catalog.fetchFn,signal:controller.signal,providerDeadlineAtMS:Date.now()+6000});
  assert.equal(song.id,'164395');assert.equal(song.qqLanguageMarkerEvidence,undefined);
  assert.equal(catalog.albumReads(),1);
  assert.ok(Date.now()-started<2500,`the album read stopped at its own bound (${Date.now()-started} ms)`);
 }finally{clearTimeout(timer);}
});

// S-R5: Apple Music's QQ requests are main's, byte for byte.
const sheetRequests=calls=>calls.filter(c=>c.payload).map(c=>Object.keys(c.payload).filter(k=>k!=='comm').map(k=>`${k}:${c.payload[k].method}:${c.payload[k].param.qrc??''}`).join(','));
test('an Apple-style request reads a legacy row\'s QRC with the standalone sheet request, as on main, even when a detail batch would fail',async()=>{
 const catalog=synthetic({legacy:()=>[row(123)],sheets:{123:f.providerQRC},failBatch:true});
 const song=await new QQMusicAPI().searchSong('Test','Synthetic',{title:'Synthetic',album:'Example',duration:120,fetchFn:catalog.fetchFn});
 assert.equal(song.lyricsData.timingSource.source,'qq:123:qrc');
 assert.deepEqual(queries(catalog.calls),['Synthetic Test','Test Synthetic']);
 assert.deepEqual(sheetRequests(catalog.calls),['req:GetPlayLyricInfo:1']);
 // No detail was read, so no language label is observed, as on main.
 assert.deepEqual(song.lyricsData.providerLanguageEvidence.observations,[]);
});

test('a Spotify request batches the legacy row\'s detail with its QRC, and a failed batch still reads the QRC',async()=>{
 const spotify={recordingProvider:'spotify',creditedArtistsComplete:true,creditedArtistNames:['Test'],title:'Synthetic',album:'Example',duration:120};
 const ok=synthetic({legacy:()=>[row(123)],sheets:{123:f.providerQRC}});
 const batched=await new QQMusicAPI().searchSong('Test','Synthetic',{...spotify,fetchFn:ok.fetchFn});
 assert.equal(batched.lyricsData.timingSource.source,'qq:123:qrc');
 assert.deepEqual(sheetRequests(ok.calls),['details:get_song_detail_yqq:,lyric:GetPlayLyricInfo:1']);
 assert.deepEqual(batched.lyricsData.providerLanguageEvidence.source,{provider:'qq',id:'123'});
 const failing=synthetic({legacy:()=>[row(123)],sheets:{123:f.providerQRC},failBatch:true});
 const fallback=await new QQMusicAPI().searchSong('Test','Synthetic',{...spotify,fetchFn:failing.fetchFn});
 assert.equal(fallback.lyricsData.timingSource.source,'qq:123:qrc');
 assert.deepEqual(sheetRequests(failing.calls),['details:get_song_detail_yqq:,lyric:GetPlayLyricInfo:1','req:GetPlayLyricInfo:1']);
});
