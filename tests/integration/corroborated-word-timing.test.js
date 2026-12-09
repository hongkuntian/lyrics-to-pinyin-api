import test from 'node:test';
import assert from 'node:assert/strict';
import {NeteaseAPI} from '../../api/music-apis/netease.js';
import {validCorroboratedTiming} from '../../api/utils/corroborated-word-timing.js';

// A repeated synthetic verse at two distinct source times. No real lyric bodies.
const texts=['One','Two','Three','Four','One','Two','Three','Four'];
const starts=texts.map((_,i)=>5+i*12);
const primary={id:100,title:'Test song',artist:'Test artist',album:'Test album (2nd Edition)',duration:120,source:'netease',creditedArtistNames:['Test artist'],creditedArtistIDs:['5']};
const request={...primary,recordingProvider:'spotify',recordingItemID:'1234567890123456789012',creditedArtistsComplete:true};
const nativeSheet=(id,custom={})=>{
 const lines=texts.map((t,i)=>{const text=custom.text?.(t,i)??t;const start=starts[i]+(custom.offset?.(i)??0.2);
  const end=(Math.round(start*1000)+1000)/1000;
  return {text,timestamp:start,vocalTiming:{end,segments:[{text,utf16Start:0,utf16Length:text.length,start,end}]}};
 });
 return {lines,source:'netease',songId:id,timingSource:{source:'netease:'+id+':yrc',revision:'a'.repeat(64)}};
};
const plain=()=>({source:'netease',songId:100,lines:texts.map((text,i)=>({text,timestamp:starts[i]}))});
async function attempt({donors=[120,110],sources={},metadata={},context={},anchor=plain(),atRequest=request,resolve, mutatePrimary,fail}={}) {
 const base={...primary,...mutatePrimary},records=new Map(),calls=[];
 for(const id of [100,...donors]) {
  const song=id===100?base:{...base,id,album:'Another album',duration:126,...metadata[id]};
  records.set(id,{song,raw:{id,artists:[{id:5,name:'Test artist'}],...metadata[id]?.raw}});
 }
 const api=new NeteaseAPI();
 api.getLyrics=async(id,opts)=>{calls.push(id);if(fail===id)throw Error('upstream');if(resolve)await resolve(id,opts);
  return id===100?anchor:Object.hasOwn(sources,id)?sources[id]:nativeSheet(id);};
 const result=await api.measuredRelease(base,records,atRequest,{corroboratedWordTiming:true,...context});
 return {result,calls,base};
}
test('all independently qualifying equal timelines choose the lowest donor ID under the exact primary',async()=>{
 const raw=plain(),{result,calls}=await attempt({anchor:raw});
 assert.deepEqual(calls,[100,120,110]);assert.equal(result.id,100);
 assert.equal(result.lyricsData.timingSource.source,'netease:110:yrc');assert.equal(result.lyricsData.corroborationPrimary,raw);
 const args={lines:result.lyricsData.lines,timing:result.lyricsData.timingSource,primaryID:'100',primaryDurationMS:120000,targetDurationMS:120000};
 assert.ok(validCorroboratedTiming(args));assert.ok(validCorroboratedTiming({...args,lines:args.lines.map(({text,...line})=>({original:text,...line}))}));
 for(const change of [{targetDurationMS:120001},{primaryID:'101'},{primaryDurationMS:120001},
  {lines:args.lines.map((l,i)=>i===3?{...l,timestamp:l.timestamp+0.01}:l)},
  {timing:{...args.timing,source:'netease:100:yrc'}},{timing:{...args.timing,corroboration:{...args.timing.corroboration,primaryRevision:'f'.repeat(64)}}}
 ])assert.equal(validCorroboratedTiming({...args,...change}),false);
 assert.deepEqual(raw,plain());
});
test('an available different timeline or failed eligible read leaves the original primary intact',async()=>{
 for(const args of [
  {sources:{120:nativeSheet(120,{offset:()=>0.3})}},
  {donors:[110],sources:{110:nativeSheet(110,{offset:i=>i===3?0.401:0.2})}},
  {donors:[110],sources:{110:nativeSheet(110,{text:(s,i)=>i===4?'Two':s})}},
  {donors:[110],sources:{110:nativeSheet(110,{text:(s,i)=>i===4?'Ｏｎｅ':s})}},
  {donors:[110],sources:{110:null}},{fail:110},{donors:[110,111,112,113]}
 ]){const {result}=await attempt(args);assert.equal(result.id,100);assert.equal(result.lyricsData?.timingSource,undefined);}
 assert.equal((await attempt({fail:110})).result.corroborationCheck,'inconclusive');
});
test('scope, cardinality, packaging and source identity fail closed before corridor acquisition',async()=>{
 for(const changes of [
  {context:{corroboratedWordTiming:false}},{atRequest:{...request,recordingProvider:'appleMusic'}},
  {metadata:{110:{album:'Acoustic sessions'}}},{metadata:{110:{album:'Album (mystery)'}}},{metadata:{110:{title:'Test song - Re-recording'}}},
  {metadata:{110:{raw:{artists:[{id:9,name:'Test artist'}]}}}},{metadata:{110:{raw:{originCoverType:2}}}},
  {atRequest:{...request,isrc:'AA1234567890'},metadata:{110:{raw:{isrc:'BB1234567890'}}}},
  {atRequest:{...request,explicit:false},metadata:{110:{raw:{explicit:true}}}},
  {metadata:{110:{duration:123}}},{metadata:{110:{duration:129}}}
 ]){const {calls,result}=await attempt({donors:[110],...changes});assert.equal(result.id,100);assert.ok(!calls.includes(110));}
});

test('same-duration selection runs first and shares the sheet cap with the corridor',async()=>{
 const sibling={...primary,id:101,duration:120.1};
 const direct=await attempt({donors:[101,110,120],metadata:{101:sibling}});
 assert.deepEqual(direct.calls,[100,101]);assert.equal(direct.result.id,101);
 const remaining=await attempt({donors:[101,110,120],metadata:{101:sibling},sources:{101:null}});
 assert.deepEqual(remaining.calls,[100,101,110,120]);assert.equal(remaining.result.lyricsData.timingSource.source,'netease:110:yrc');
 const capped=await attempt({donors:[101,110,120,130],metadata:{101:sibling},sources:{101:null}});
 assert.deepEqual(capped.calls,[100,101]);assert.equal(capped.result.corroborationCheck,'inconclusive');
});
test('a pending peer cannot select a subset, replace the baseline late, or outlive cancellation',async()=>{
 for(const cancel of [false,true]){
  const control=new AbortController();let began,aborted=false;
  const started=new Promise(resolve=>{began=resolve;});
  const work=attempt({context:{signal:control.signal,providerDeadlineAtMS:Date.now()+500},resolve:(id,ctx)=>{
   if(id!==120)return;
   return new Promise((resolve,reject)=>{ctx.signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'));},{once:true});began();});
  }});
  await started;
  if(cancel){control.abort();await assert.rejects(work,{name:'AbortError'});}
  else {const {result}=await work;assert.equal(result.corroborationCheck,'inconclusive');assert.equal(result.lyricsData.timingSource,undefined);}
  assert.equal(aborted,true);
 }
});
test('preserve the complete original primary for a direct or attributed sheet and unsafe envelopes',async()=>{
 const attributed=plain();attributed.lines[0].text='Test artist: '+texts[0];
 const incomplete=plain();incomplete.lines.splice(3,2);
 const short=plain();short.lines.forEach((l,i)=>{l.timestamp=i;});
 const repetitive=plain();repetitive.lines.forEach(l=>{l.text='Again';});
 for(const anchor of [nativeSheet(100),attributed,incomplete,short,repetitive,{...plain(),partial:true}]) {
  const {result,calls}=await attempt({anchor});assert.deepEqual(calls,[100]);assert.equal(result.lyricsData,anchor);
 }
 const fractional=nativeSheet(110);fractional.lines[3].vocalTiming.segments[0].start+=0.00001;
 const overlap=nativeSheet(110);overlap.lines[3].vocalTiming.end=overlap.lines[4].timestamp+0.01;
 const beyondTarget=nativeSheet(110);beyondTarget.lines.at(-1).vocalTiming.end=123;
 for(const invalid of [fractional,overlap,beyondTarget]){
  const {result}=await attempt({donors:[110],sources:{110:invalid}});
  assert.equal(result.corroborationCheck,'decisive');assert.equal(result.lyricsData.timingSource,undefined);
 }
});
