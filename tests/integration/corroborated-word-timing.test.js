import test from 'node:test';
import assert from 'node:assert/strict';
import {NeteaseAPI} from '../../api/music-apis/netease.js';
import {createSpotifyLyricsService} from '../../api/utils/spotify-lyrics.js';
import {harness} from '../helpers/spotify-corroboration.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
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
async function attempt({donors=[120,110],sources={},metadata={},context={},anchor=plain(),atRequest=request,resolve, mutatePrimary,fail,beforeLyrics}={}) {
 const base={...primary,...mutatePrimary},records=new Map(),calls=[];
 for(const id of [100,...donors]) {
  const song=id===100?base:{...base,id,album:'Another album',duration:126,...metadata[id]};
  records.set(id,{song,raw:{id,artists:[{id:5,name:'Test artist'}],...metadata[id]?.raw}});
 }
 const api=new NeteaseAPI();
 api.getLyrics=async(id,opts)=>{calls.push(id);if(fail===id)throw Error('upstream');if(resolve)await resolve(id,opts);
  return id===100?anchor:Object.hasOwn(sources,id)?sources[id]:nativeSheet(id);};
 const found=await api.measuredRelease(base,records,atRequest,{corroboratedWordTiming:true,...context});
 beforeLyrics?.();
 const raw=found.lyricsData??await api.getLyrics(found.id,{song:found,...context});
 const checked=await api.corroborateLyrics(found,raw,context);
 return {result:{...found,lyricsData:checked?.lyrics??raw,...(checked?{corroborationCheck:checked.check}:{})},calls,base};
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

test('a strict catalog match near the search deadline keeps its separate lyric acquisition and donor budget',async()=>{
 const recording={version:3,provider:'spotify',item_id:request.recordingItemID,metadata:{origin:'spotify',observation:'web_api',
  artists_complete:true,title:primary.title,artists:[primary.artist],album:primary.album,duration_ms:120000}};
 const makeRow=(id,album,duration)=>({id,name:primary.title,artists:[{id:5,name:primary.artist}],album:{name:album},duration});
 for(const version of [2,3]){
  const api=new NeteaseAPI(),calls=[];
  const search=api.searchSong.bind(api);
  api.searchSong=(artist,title,context)=>search(artist,title,{...context,fetchFn:async()=>{
   // Hold the exact metadata until the search has less time left than the primary read needs.
   await new Promise(resolve=>setTimeout(resolve,Math.max(0,context.providerDeadlineAtMS-Date.now()-160)));
   return {ok:true,json:async()=>({code:200,result:{songs:[makeRow(100,primary.album,120000),makeRow(110,'Another album',126000)]}})};
  }});
  api.getLyrics=async(id,context)=>{
   calls.push(id);
   if(id===100){await new Promise(resolve=>setTimeout(resolve,280));context.signal.throwIfAborted();return plain();}
   return nativeSheet(id);
  };
  const service=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>[api],detectLanguageFn:async()=>'en',
   getDefaultRomanizationSystemFn:()=>'none',providerTimeoutMs:850,logger:{info(){},error(){}}});
  const res=createMockRes();await service(createMockReq({body:{recording,options:{lyric_sources_version:version}}}),res);
  assert.equal(res.statusCode,200,JSON.stringify(res.body));assert.equal(res.body.song_details.source_id,'100');
  assert.deepEqual(res.body.lines.map(l=>l.original),texts);assert.equal(res.body.quality.synced,true);
  assert.deepEqual(calls,version===3?[100,110]:[100]);
  assert.equal(res.body.metadata.lyric_timing?.source,version===3?'netease:110:yrc':undefined);
 }
});

test('after a failed measured endpoint only independently measured legacy data can settle a donor',async()=>{
 const api=new NeteaseAPI(),song={...primary,id:110,duration:126};
 const lrc=texts.map((text,i)=>'['+Math.floor(starts[i]/60)+':'+String(starts[i]%60).padStart(2,'0')+'.20]'+text).join('\n');
 const yrc=texts.map((text,i)=>{const ms=starts[i]*1000+200;return '['+ms+',1000]('+ms+',1000,0)'+text;}).join('\n');
 const read=(legacy,corroboratedDonor=true)=>api.getLyrics(110,{song,corroboratedDonor,fetchFn:async url=>{
  if(url.includes('/lyric/new'))throw new Error('normal measured endpoint unavailable');
  return {ok:true,json:async()=>({code:200,...legacy})};
 }});
 for(const payload of [{lrc:{lyric:lrc}},{nolyric:true},{yrc:{lyric:'malformed'}}])await assert.rejects(read(payload));
 song.lyricsData=plain(); // A readable search tie-break can be an ordinary legacy fallback.
 await assert.rejects(read({lrc:{lyric:lrc}}));
 delete song.lyricsData;
 assert.equal((await read({lrc:{lyric:lrc}},false)).lines.length,texts.length);
 assert.equal((await read({lrc:{lyric:lrc},yrc:{lyric:yrc}})).timingSource.source,'netease:110:yrc');
});

test('a pending held primary keeps its handed read and marks its unchecked donors as inconclusive',async()=>{
 const base={...primary},records=new Map();
 for(const song of [base,{...base,id:101},{...base,id:110,duration:126,album:'Another album'}])
  records.set(song.id,{song,raw:{artists:[{id:5,name:primary.artist}]}});
 const api=new NeteaseAPI();api.getLyrics=()=>assert.fail('discovery must hand the pending sheet to lyric acquisition');
 const held=await api.measuredRelease(base,records,request,{corroboratedWordTiming:true},()=>true,async()=>false);
 assert.equal(held,base);assert.equal(held.corroborationCheck,'inconclusive');
});

test('an independently verified matching primary hint keeps its unexpired proof when ordinary search fails',async()=>{
 const h=harness(),initial=(await h.call()).body;
 h.state.beforeSearch=async()=>{throw new Error('transient catalog failure');};
 const fresh=(await h.call(3,true)).body;
 assert.ok(h.state.seenHints.includes('101'));
 assert.equal(fresh.metadata.lyric_timing?.source,initial.metadata.lyric_timing.source);
 assert.equal(fresh.metadata.corroboration_verified_at_ms,initial.metadata.corroboration_verified_at_ms);
});

test('waiting for an optional donor preserves the ordinary hedge winner and the direct measured opportunity',async()=>{
 const recording={version:3,provider:'spotify',item_id:request.recordingItemID,metadata:{origin:'spotify',observation:'web_api',
  artists_complete:true,title:primary.title,artists:[primary.artist],album:primary.album,duration_ms:120000}};
 for(const direct of [false,true])for(const version of [2,3]){
  const api=new NeteaseAPI(),resolvedPrimary=Promise.withResolvers(),resolvedOther=Promise.withResolvers();
  const base={...primary};
  const donor={...primary,id:110,album:'Another album',duration:126};
  const records=new Map([base,donor].map(song=>[song.id,{song,raw:{artists:[{id:5,name:primary.artist}]}}]));
  api.searchSong=(_artist,_title,context)=>api.measuredRelease(base,records,request,context);
  api.getLyrics=async id=>{
   if(id===100){resolvedPrimary.resolve();return plain();}
   await resolvedOther.promise;return null;
  };
  const other={name:'QQMusicAPI',supportsVocalTiming:true,
   searchSong:async()=>({...primary,id:303,source:'qq'}),
   getLyrics:async()=>{await resolvedPrimary.promise;setImmediate(()=>resolvedOther.resolve());
    if(!direct)return {...plain(),songId:303,source:'qq'};
    return {...nativeSheet(303),source:'qq',timingSource:{source:'qq:303:qrc',revision:'a'.repeat(64)}};
   }};
  const service=createSpotifyLyricsService({redis:null,getAvailableAPIsFn:()=>[api,other],detectLanguageFn:async()=>'en',
   getDefaultRomanizationSystemFn:()=>'none',hedgeDelayMs:1,providerTimeoutMs:1000,logger:{info(){},error(){}}});
  const res=createMockRes();await service(createMockReq({body:{recording,options:{lyric_sources_version:version}}}),res);
  assert.equal(res.statusCode,200);assert.equal(res.body.song_details.source_id,direct?'303':'100');
  assert.equal(res.body.metadata.lyric_timing?.source,direct?'qq:303:qrc':undefined);
  if(version===3&&!direct)assert.equal(res.body.metadata.corroboration_check,'decisive');
 }
});

test('crossing the lyric-stage boundary cannot restart a same-duration companion clock',async testContext=>{
 let elapsed=100;
 testContext.mock.method(performance,'now',()=>elapsed);
 const sibling={...primary,id:101,duration:120.1};
 const {calls,result}=await attempt({donors:[101,110],metadata:{101:sibling},sources:{101:null},beforeLyrics:()=>{elapsed+=1501;}});
 assert.deepEqual(calls,[100,101]);assert.equal(result.corroborationCheck,'inconclusive');
});
