import {readFileSync} from 'node:fs';

// A synthetic QQ catalog for QQ's legacy-search outage (2026-12-09 on): the
// legacy search (client_search_cp) answers HTTP 500 after about 5.7 s, while
// Smartbox and musicu answer.
export const f=JSON.parse(readFileSync(new URL('../fixtures/qrc-codec-fixtures.json',import.meta.url)));
const abortError=()=>Object.assign(new Error('cancelled'),{name:'AbortError'});
export const wait=(ms,signal)=>new Promise((resolve,reject)=>{
 if(signal?.aborted)return reject(abortError());
 const timer=setTimeout(resolve,ms);
 signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(abortError());},{once:true});
});
export const failure=url=>({ok:false,status:500,url:String(url),headers:new Map(),json:async()=>{throw new SyntaxError('empty body');}});
export const legacyURL='https://c.y.qq.com/soso/fcgi-bin/client_search_cp';
// The legacy search waits `ms` (until the caller aborts), then answers 500.
export const stalled=ms=>async(w,init)=>{await wait(ms,init.signal);return failure(legacyURL);};
export const hangs=async(w,init)=>{await wait(1e9,init.signal);};
export const fails=async()=>failure(legacyURL);
// QQ's provider deadline as both services set it: an abort at the deadline
// and the same instant as providerDeadlineAtMS.
export function deadline(ms) {
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),ms);
 return {signal:controller.signal,providerDeadlineAtMS:Date.now()+ms,clear:()=>clearTimeout(timer)};
}

export const singer=[{id:1,mid:'00000000000001',name:'Test'}];
export const row=(value,changes={})=>({songid:Number(value),songmid:String(value).padStart(14,'0'),songname:'Synthetic',albumid:2,albummid:'00000000000002',albumname:'Example',
 interval:120,singer,...changes});
// A long-audio item as QQ lists it: no singer in its Smartbox hint, and a
// detail with no album and a singer whose ID is 0, so it never parses.
export const longAudio=(value,interval=563)=>({songid:value,songmid:String(value).padStart(14,'0'),songname:'《Synthetic》Test：a talk about the song',albumid:0,albummid:'',albumname:'',
 interval,singer:[{id:0,mid:'',name:'Narrator'}],hint:''});
// A synthetic QQ catalog. `smartbox(key)` lists rows as Smartbox hints (a
// row's `hint` is its singer text, `Test` by default); `legacy(w,init)`
// answers the legacy search with rows or a response; details echo every row
// listed; `sheets` holds each ID's QRC (absent: code 24001, so the sheet is
// the line-timed LRC); `albums` answers album track-list reads.
export function catalog({smartbox=()=>[],legacy,sheets={},details={},albums=async()=>null}) {
 const calls=[],rows=new Map(Object.entries(details));
 const fetchFn=async(url,init={})=>{
  const u=new URL(url),payload=init.body?JSON.parse(init.body):null;calls.push({url:u,payload,at:Date.now(),signal:init.signal});
  let body;
  if(!payload) {
   if(u.pathname.endsWith('smartbox_new.fcg')) {
    const hints=smartbox(u.searchParams.get('key'));
    for(const item of hints)if(!rows.has(String(item.songid)))rows.set(String(item.songid),item);
    body={code:0,data:{song:{count:hints.length,itemlist:hints.map(item=>({id:String(item.songid),docid:String(item.songid),mid:item.songmid,name:item.songname,singer:item.hint??'Test'}))}}};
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
     const item=rows.get(String(entry.param.song_id));
     body[key]=item?{code:0,data:{track_info:{id:item.songid,mid:item.songmid,name:item.songname,title:item.songname,subtitle:'',interval:item.interval,
      album:{id:item.albumid,mid:item.albummid,name:item.albumname},singer:item.singer}}}:{code:2001};
    }else if(entry.method==='GetAlbumSongList') {
     const value=entry.param.albumMid,tracks=await albums(value,init);
     body[key]=tracks?{code:0,data:{albumMid:value,totalNum:tracks.length,songList:tracks.map(item=>({songInfo:{id:item.songid,mid:item.songmid,name:item.songname}}))}}
      :{code:2001};
    }else {
     const value=String(entry.param.songId),qrc=entry.param.qrc,lyric=qrc===1?sheets[value]:f.providerLRC;
     body[key]=lyric?{code:0,data:{songID:entry.param.songId,songName:'',singerName:'',qrc,crypt:1,lyric}}:{code:24001};
    }
   }
  }
  return {ok:true,status:200,url:String(url),headers:new Map(),json:async()=>body};
 };
 return {calls,fetchFn};
}
export const isLegacy=c=>!c.payload&&c.url.pathname.endsWith('client_search_cp');
export const isSmartbox=c=>!c.payload&&c.url.pathname.endsWith('smartbox_new.fcg');
// The Smartbox batch: one detail and one sheet read per hint.
export const isHintBatch=c=>!!c.payload&&Object.keys(c.payload).some(key=>key.startsWith('details_'));
// What QQ sent, in order: each search's query, or each musicu request's keys.
export const ledger=calls=>calls.map(c=>c.payload?Object.keys(c.payload).filter(key=>key!=='comm').join(','):`${c.url.pathname.split('/').pop()} ${c.url.searchParams.get('key')??c.url.searchParams.get('w')}`);

