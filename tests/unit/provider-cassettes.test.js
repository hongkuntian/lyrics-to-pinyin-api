// Recorded provider traffic for the reported-song corpus (scripts/lib/provider-traffic.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {Response} from 'node-fetch';
import {readdir,readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {requestKey,CassettePlayer,TrafficRecorder,cassetteFromRecording,capabilityDigest,CASSETTE_VERSION,recordedFailures} from '../../scripts/lib/provider-traffic.mjs';
import {assertRecordingRedacted,REDACTION_VERSION} from '../../scripts/lib/lyric-redaction.mjs';

const cassette=interactions=>({version:CASSETTE_VERSION,kind:'lyrica-provider-cassette',interactions});
const entry=(url,body,extra={})=>({key:requestKey('GET',url),method:'GET',url,status:200,headers:{'content-type':'application/json'},body:JSON.stringify(body),bytes:1,latencyMs:5,...extra});

test('request keys ignore query order, cache busters and JSON key order',()=>{
 assert.equal(requestKey('get','https://p.example/search?b=2&a=1&_=123'),requestKey('GET','https://p.example/search?a=1&b=2&timestamp=9'));
 assert.notEqual(requestKey('GET','https://p.example/search?a=1'),requestKey('GET','https://p.example/search?a=2'));
 assert.equal(requestKey('POST','https://p.example/q','{"x":1,"y":2}'),requestKey('POST','https://p.example/q','{"y":2,"x":1}'));
 assert.notEqual(requestKey('POST','https://p.example/q','{"x":1}'),requestKey('POST','https://p.example/q','{"x":2}'));
});

test('replay serves identical requests in recorded order, then repeats the last',async()=>{
 const url='https://p.example/lyric?id=1';
 const player=new CassettePlayer(cassette([entry(url,{n:1}),entry(url,{n:2})]),{latency:'instant'});
 const read=async()=>(await (await player.fetch(url)).json()).n;
 assert.deepEqual([await read(),await read(),await read()],[1,2,2]);
 assert.deepEqual(player.misses,[]);
});

test('an unrecorded request fails like an unreachable provider and is reported',async()=>{
 const player=new CassettePlayer(cassette([]),{latency:'instant'});
 await assert.rejects(player.fetch('https://p.example/other?id=2'),error=>error.code==='ECASSETTEMISS');
 assert.deepEqual(player.misses,['GET https://p.example/other?id=2']);
});

test('recorded failures replay as failures; recorded timeouts hang until the caller gives up',async()=>{
 const player=new CassettePlayer(cassette([
  {key:requestKey('GET','https://p.example/a'),method:'GET',url:'https://p.example/a',error:'ECONNRESET',latencyMs:3},
  {key:requestKey('GET','https://p.example/b'),method:'GET',url:'https://p.example/b',error:'timeout',latencyMs:6000},
 ]),{latency:'instant'});
 await assert.rejects(player.fetch('https://p.example/a'),error=>error.code==='ECONNRESET');
 const started=Date.now();
 await assert.rejects(player.fetch('https://p.example/b',{signal:AbortSignal.timeout(30)}),error=>error.name==='AbortError');
 assert.ok(Date.now()-started<1000);
});

test('the recorder keeps a response the caller abandoned, and capabilities become digests',async()=>{
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 const realFetch=async url=>{
  if(String(url).includes('/search'))return new Response(JSON.stringify({candidates:[{id:'7',accesskey:'SECRET-KEY'}]}),{headers:{'content-type':'application/json'}});
  await gate;return new Response(JSON.stringify({content:'sheet'}),{headers:{'content-type':'application/json'}});
 };
 const recorder=new TrafficRecorder();
 await (await recorder.fetch('https://p.example/search?q=x',{},realFetch)).json();
 const caller=new AbortController();
 const download=recorder.fetch('https://p.example/download?id=7&accesskey=SECRET-KEY',{signal:caller.signal},realFetch);
 caller.abort();
 await assert.rejects(download,error=>error.name==='AbortError');
 release();await recorder.settle();
 const stored=cassetteFromRecording(recorder,{caseID:'unit',request:{title:'x'}});
 const text=JSON.stringify(stored);
 assert.ok(!text.includes('SECRET-KEY'),'a capability never reaches the cassette');
 assert.equal(stored.interactions.length,2);
 const digest=capabilityDigest('SECRET-KEY');
 // A replayed run sends the digest it read from the recorded search, so the download is found.
 const player=new CassettePlayer(stored,{latency:'instant'});
 const found=await (await player.fetch(`https://p.example/download?id=7&accesskey=${digest}`)).json();
 assert.equal(found.content,'sheet');
});

test('a capability in a binary-typed JSON body becomes a digest, and an unknown one refuses the recording',async()=>{
 const binary={'content-type':'application/octet-stream'};
 const realFetch=async url=>String(url).includes('/search')
  ?new Response(JSON.stringify({candidates:[{id:'7',accesskey:'SECRET-KEY'}]}),{headers:binary})
  :new Response(JSON.stringify({content:'sheet'}),{headers:binary});
 const record=async download=>{
  const recorder=new TrafficRecorder();
  await (await recorder.fetch('https://p.example/search?q=x',{},realFetch)).arrayBuffer();
  await (await recorder.fetch(download,{},realFetch)).arrayBuffer();
  return cassetteFromRecording(recorder,{caseID:'unit',request:{title:'x'}});
 };
 const stored=await record('https://p.example/download?id=7&accesskey=SECRET-KEY');
 assert.ok(!JSON.stringify(stored).includes('SECRET-KEY'),'the body, URL and replay key carry the digest');
 const player=new CassettePlayer(stored,{latency:'instant'});
 assert.equal((await (await player.fetch(`https://p.example/download?id=7&accesskey=${capabilityDigest('SECRET-KEY')}`)).json()).content,'sheet');
 await assert.rejects(record('https://p.example/download?id=8&accesskey=OTHER-KEY'),/came from no recorded response/);
 // Every occurrence is checked, on the request as sent: a second, unknown
 // value (or the digest itself, which no live request carries) refuses it.
 await assert.rejects(record('https://p.example/download?id=7&accesskey=SECRET-KEY&accesskey=OTHER-KEY'),/carries accesskey 2 times/);
 await assert.rejects(record('https://p.example/download?id=7&accesskey=OTHER-KEY&accesskey=SECRET-KEY'),/carries accesskey 2 times/);
 await assert.rejects(record(`https://p.example/download?id=7&accesskey=${capabilityDigest('SECRET-KEY')}`),/came from no recorded response/);
});

test('replay refuses an unknown cassette version or latency',()=>{
 assert.throws(()=>new CassettePlayer({version:99,interactions:[]}),/invalid_cassette/);
 assert.throws(()=>new CassettePlayer(cassette([]),{latency:'slow'}),/invalid_replay_latency/);
});

test('recording keeps the first redaction whose replay reproduces the live result',async()=>{
 const {calibrateCandidates}=await import('../../scripts/lib/provider-traffic.mjs');
 const candidates=['a','b','c'].map(id=>({id,interactions:[]}));
 const tried=[];
 const result=await calibrateCandidates(candidates,{replay:async cassette=>{tried.push(cassette.id);return {same:cassette.id==='b',misses:[],digests:[]};}});
 assert.equal(result.cassette.id,'b');
 assert.equal(result.faithful,true);
 assert.equal(result.redactionKeysTried,2);
 const none=await calibrateCandidates(candidates,{replay:async()=>({same:false,misses:[],digests:[],difference:'x'})});
 assert.equal(none.faithful,false);
 assert.equal(none.redactionKeysTried,3);
});

test('a recording names the provider failures it captured',()=>{
 const failing=cassette([entry('https://c.y.qq.com/search?w=a',{},{status:500}),entry('https://c.y.qq.com/search?w=b',{},{status:500}),
  entry('https://lrclib.net/api/get?x=1',{},{status:404}),{key:'k',method:'GET',url:'https://p.example/x',error:'timeout'},entry('https://lrclib.net/api/get?x=2',{n:1})]);
 assert.deepEqual(recordedFailures(failing),['c.y.qq.com 500×2','p.example error×1']);
 assert.deepEqual(recordedFailures(cassette([entry('https://lrclib.net/api/get?x=2',{n:1})])),[]);
});

// This repository is public: every committed recording must meet the current
// redaction rules, not the rules of the commit that recorded it.
test('every committed recording is redacted under the current rules',async()=>{
 const root=new URL('../fixtures/provider-cassettes/',import.meta.url);
 const files=(await readdir(root,{recursive:true})).filter(name=>name.endsWith('.json.gz'));
 assert.ok(files.length>0);
 const stale=[];
 for(const name of files) {
  const recorded=JSON.parse(gunzipSync(await readFile(new URL(name,root))).toString('utf8'));
  try {
   assert.equal(recorded.redaction?.version,REDACTION_VERSION,'recorded under older redaction rules');
   assertRecordingRedacted(recorded.interactions);
  }catch(error){stale.push(`${name}: ${error.message.split('\n')[0]}`);}
 }
 assert.deepEqual(stale,[],'re-record these cases with the current redactor');
});
