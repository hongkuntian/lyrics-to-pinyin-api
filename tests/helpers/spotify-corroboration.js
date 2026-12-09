import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseYRC} from '../../api/utils/netease-yrc.js';
import {createSpotifyLyricsService} from '../../api/utils/spotify-lyrics.js';
import {formatMusicResponse} from '../../api/utils/response-formatter.js';
import {createMockReq,createMockRes} from './mock-http.js';

export const recording={version:3,provider:'spotify',item_id:'0123456789ABCDEFGHIJKL',metadata:{
  origin:'spotify',observation:'web_api',artists_complete:true,title:'Paper Boats',artists:['Arlen'],album:'Harbor',duration_ms:100000}};
const primary={id:101,title:'Paper Boats',artist:'Arlen',album:'Harbor',duration:100,source:'netease'};
export const words=['amber','blue','coral','dawn','elm','fern','green','honey','iris','jade'];
export const starts=words.map((_,i)=>1000+9500*i);
const primarySheet={songId:101,source:'netease',lines:words.map((text,i)=>({text,timestamp:starts[i]/1000}))};
const nativeYRC=(id,delta=0)=>parseYRC(words.map((text,i)=>{
 const start=starts[i]-200+delta;
 return '['+start+',800]('+start+',800,0)'+text;
}).join('\n'),{songId:id,duration:106});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function supplement(){
 const donor=nativeYRC(202);
 const proof={version:1,primaryID:'101',primaryDurationMS:100000,targetDurationMS:100000,donorDurationMS:106000,
   primaryStartsMS:starts,primaryRevision:digest(['primary-line-anchors-ms-1',words.map((word,i)=>[word,starts[i]])]),
   timelineRevision:digest(['performed-timeline-ms-1',words.map((word,i)=>{
     const start=starts[i]-200;return [word,start,start+800,[[word,0,word.length,start,start+800,null]]];
   })])};
 return {...donor,songId:101,timingSource:{...donor.timingSource,corroboration:proof},corroborationPrimary:primarySheet};
}
export function harness({persisted=new Map(),formatMusicResponseFn=formatMusicResponse,direct=false,setCachedFn}={}){
 const state={mode:'supplement',reads:[],seenHints:[]};
 const api={name:'NeteaseAPI',supportsVocalTiming:true,async searchSong(_a,_t,ctx){
   state.reads.push(ctx.corroboratedWordTiming);
   if(state.beforeSearch)await state.beforeSearch();
   const sheet=ctx.corroboratedWordTiming&&['supplement','tamper'].includes(state.mode)?supplement():structuredClone(primarySheet);
   if(state.mode==='tamper')sheet.timingSource.corroboration.primaryRevision='f'.repeat(64);
   if(state.mode==='changed')sheet.lines[0].timestamp+=0.1;
   return {...primary,lyricsData:sheet,...(ctx.corroboratedWordTiming&&['inconclusive','decisive','changed'].includes(state.mode)
     ?{corroborationCheck:state.mode==='changed'?'inconclusive':state.mode}:{})};
 },async getLyrics(_,ctx){return ctx.song.lyricsData;},
 async getRecording(id){state.seenHints.push(id);return {song:{...primary},lyrics:primarySheet};}};
 const other={name:'QQMusicAPI',supportsVocalTiming:true,async searchSong(){
   await new Promise(resolve=>setTimeout(resolve,20));return {...primary,id:303,source:'qq'};
 },async getLyrics(){const sheet=nativeYRC(303);return {...sheet,source:'qq',timingSource:{source:'qq:303:qrc',revision:sheet.timingSource.revision}};}};
 const service=createSpotifyLyricsService({redis:{},logger:{info(){},error(){}},getAvailableAPIsFn:()=>direct?[api,other]:[api],
   detectLanguageFn:async()=>'en',getDefaultRomanizationSystemFn:()=>'none',formatMusicResponseFn,
   hedgeDelayMs:5,wordTimingGraceMs:1000,waitUntilFn:p=>p,
   getCachedFn:async(_,key)=>structuredClone(persisted.get(key)??null),
   setCachedFn:setCachedFn??(async(_,key,data)=>persisted.set(key,structuredClone(data)))});
 async function call(version=3,refresh=false){
   const res=createMockRes();
   await service(createMockReq({body:{recording,options:{lyric_sources_version:version,refresh}}}),res);
   assert.equal(res.statusCode,200,JSON.stringify(res.body));
   return res;
 }
 return {state,call,persisted};
}
export const times=body=>body.lines.map(row=>Math.round(row.timestamp*1000));
export const wordsOf=body=>body.lines.flatMap(row=>row.vocalTiming?.segments??[]);
