// Live, recorded and replayed provider HTTP for scripts and tests.
// A run is routed through AsyncLocalStorage, so concurrent corpus cases each
// see only their own cassette. Production never loads this module.
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {AbortError,FetchError,Response} from './cassette-fetch.mjs';
import {TRAFFIC} from './cassette-fetch.mjs';
import {pairDigests} from './content-digests.mjs';

export const CASSETTE_VERSION=1;
const storage=new AsyncLocalStorage();
// Cache-busting and callback parameters never identify provider content.
const VOLATILE_QUERY=new Set(['_','t','timestamp','callback','jsonpCallback']);
// Per-candidate download capabilities are stored only as a digest.
const CAPABILITY_FIELDS=new Set(['accesskey']);
const MAX_REPLAY_HANG_MS=30000;

const sortObject=value=>Array.isArray(value)?value.map(sortObject)
 :value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sortObject(value[key])])):value;
const digest=value=>createHash('sha256').update(value).digest('hex');
export const capabilityDigest=value=>'cassette'+digest(String(value)).slice(0,24);

function canonicalBody(body) {
 if(body==null)return null;
 const text=Buffer.isBuffer(body)?body.toString('utf8'):String(body);
 try{return JSON.stringify(sortObject(JSON.parse(text)));}catch{return text;}
}
export function requestKey(method,url,body) {
 const address=new URL(String(url));
 const params=[...address.searchParams].filter(([name])=>!VOLATILE_QUERY.has(name))
  .sort(([a,av],[b,bv])=>a===b?av.localeCompare(bv):a.localeCompare(b));
 const query=new URLSearchParams(params).toString(),payload=canonicalBody(body);
 return `${(method??'GET').toUpperCase()} ${address.origin}${address.pathname}${query?'?'+query:''}${payload==null?'':' body:'+digest(payload).slice(0,16)}`;
}
// Printable address: capabilities and long values are elided.
export function displayAddress(url) {
 try {
  const address=new URL(String(url));
  for(const [name,value] of address.searchParams)
   if(CAPABILITY_FIELDS.has(name))address.searchParams.set(name,'…');
   else if(value.length>80)address.searchParams.set(name,value.slice(0,77)+'…');
  return decodeURIComponent(address.host+address.pathname+(address.search||''));
 }catch{return '(invalid url)';}
}

function abortError(){return new AbortError('The operation was aborted.');}
function abortable(promise,signal) {
 if(!signal)return promise;
 if(signal.aborted)return Promise.reject(abortError());
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(abortError());
  signal.addEventListener('abort',abort,{once:true});
  promise.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
 });
}
function wait(ms,signal) {
 if(!(ms>0))return signal?.aborted?Promise.reject(abortError()):Promise.resolve();
 return abortable(new Promise(resolve=>{const timer=setTimeout(resolve,ms);timer.unref?.();}),signal);
}
const textual=type=>/json|text|xml|javascript|html/i.test(type??'');
function encodeBody(buffer,type) {
 const text=buffer.toString('utf8');
 return textual(type)&&Buffer.from(text,'utf8').equals(buffer)?{body:text}:{bodyBase64:buffer.toString('base64')};
}
export const decodeBody=entry=>entry.bodyBase64!=null?Buffer.from(entry.bodyBase64,'base64'):Buffer.from(entry.body??'','utf8');
const keptHeaders=['content-type','retry-after'];
function pickHeaders(headers) {
 const out={};for(const name of keptHeaders){const value=headers?.get?.(name);if(value!=null)out[name]=value;}return out;
}
function toResponse(entry) {
 return new Response(decodeBody(entry),{status:entry.status,statusText:entry.statusText??'',headers:entry.headers??{},url:entry.finalURL??entry.url});
}
function errorCode(error) {
 if(error?.name==='AbortError'||error?.name==='TimeoutError'||error?.type==='aborted')return 'timeout';
 return error?.code??error?.type??error?.name??'network_error';
}
function rebuiltError(code){return new FetchError(`recorded provider failure: ${code}`,'system',{code});}
function bodyOf(init){const body=init?.body;return body==null?null:Buffer.isBuffer(body)?body.toString('utf8'):typeof body==='string'?body:String(body);}

// Records every request a run makes, with its complete response, even when
// the caller gives up first. The caller still sees its own abort or deadline.
export class TrafficRecorder {
 constructor({backgroundTimeoutMs=20000}={}) {this.entries=[];this.pending=new Set();this.backgroundTimeoutMs=backgroundTimeoutMs;this.t0=performance.now();}
 fetch(url,init={},realFetch) {
  const started=performance.now(),method=(init.method??'GET').toUpperCase();
  const entry={method,url:String(url),requestBody:bodyOf(init),startedAtMs:Math.round(started-this.t0)};
  this.entries.push(entry);
  const {signal,...rest}=init;
  const work=realFetch(url,{...rest,signal:AbortSignal.timeout(this.backgroundTimeoutMs)}).then(async response=>{
   const buffer=Buffer.from(await response.arrayBuffer()),headers=pickHeaders(response.headers);
   Object.assign(entry,{status:response.status,statusText:response.statusText,headers,
    ...(response.url&&response.url!==entry.url?{finalURL:response.url}:{}),...encodeBody(buffer,headers['content-type']),
    bytes:buffer.length,latencyMs:Math.round(performance.now()-started)});
   return entry;
  },error=>{entry.error=errorCode(error);entry.latencyMs=Math.round(performance.now()-started);throw error;});
  this.pending.add(work);work.catch(()=>{}).finally(()=>this.pending.delete(work));
  return abortable(work.then(toResponse),signal);
 }
 async settle(){while(this.pending.size)await Promise.allSettled([...this.pending]);}
}

// Replays a cassette. Identical requests are served in recorded order and the
// last one repeats; an unrecorded request fails like an unreachable provider.
export class CassettePlayer {
 constructor(cassette,{latency=cassette.replay?.latency??'recorded'}={}) {
  if(cassette?.version!==CASSETTE_VERSION||!Array.isArray(cassette.interactions))throw new Error('invalid_cassette');
  if(!['recorded','instant'].includes(latency))throw new Error('invalid_replay_latency');
  this.latency=latency;this.byKey=new Map();this.cursor=new Map();this.misses=[];this.served=0;this.entries=[];
  for(const entry of cassette.interactions){if(!this.byKey.has(entry.key))this.byKey.set(entry.key,[]);this.byKey.get(entry.key).push(entry);}
 }
 fetch(url,init={}) {
  const method=(init.method??'GET').toUpperCase(),key=requestKey(method,url,bodyOf(init));
  const queue=this.byKey.get(key),index=this.cursor.get(key)??0;
  const entry=queue?.[Math.min(index,queue.length-1)];
  this.entries.push({method,url:String(url),key,...(entry?{status:entry.status,bytes:entry.bytes,latencyMs:entry.latencyMs,error:entry.error,replayed:index<queue.length?'recorded':'repeated'}:{error:'cassette_miss'})});
  if(!entry){this.misses.push(key);return Promise.reject(new FetchError('provider cassette has no recorded response','system',{code:'ECASSETTEMISS'}));}
  this.cursor.set(key,index+1);this.served++;
  if(entry.error==='timeout')return wait(MAX_REPLAY_HANG_MS,init.signal).then(()=>{throw rebuiltError('ETIMEDOUT');});
  return wait(this.latency==='instant'?0:entry.latencyMs,init.signal).then(()=>{
   if(entry.error)throw rebuiltError(entry.error);
   return toResponse(entry);
  });
 }
 async settle(){}
}

// Every provider request fails at once, like an unreachable network.
export const refusedTraffic={fetch:()=>Promise.reject(new FetchError('provider requests are refused in this run','system',{code:'EREFUSED'})),settle:async()=>{}};

let dispatcher=null;
// offline: a request outside any run fails instead of reaching the network.
export function routeProviderTraffic({offline=false}={}) {
 if(!dispatcher) {
  dispatcher={offline,fetch(url,init,realFetch){
   const traffic=storage.getStore();
   if(traffic)return traffic.fetch(url,init,realFetch);
   if(dispatcher.offline)return Promise.reject(new FetchError('provider network is disabled outside a recorded run','system',{code:'ECASSETTEOFFLINE'}));
   return realFetch(url,init);
  }};
  globalThis[TRAFFIC]=dispatcher;
 }
 dispatcher.offline=offline||dispatcher.offline;
 return dispatcher;
}
export const withTraffic=(traffic,work)=>storage.run(traffic,work);

// Build the stored cassette from a finished recording. Capabilities in
// response bodies become digests; later requests that carried them are keyed
// by the same digest, which is what a replayed run sends.
export function cassetteFromRecording(recorder,{caseID,request,redact=null,recordedAt=new Date().toISOString(),backendCommit=null,notes=[]}={}) {
 const capabilities=new Map();
 const scrub=value=>{
  if(Array.isArray(value))return value.map(scrub);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).map(([name,item])=>{
   if(CAPABILITY_FIELDS.has(name)&&typeof item==='string'){const replacement=capabilityDigest(item);capabilities.set(item,replacement);return [name,replacement];}
   return [name,scrub(item)];
  }));
 };
 const completed=recorder.entries.filter(entry=>entry.status!=null||entry.error);
 // Either body form: JSON served under a binary content type is kept as base64.
 const bodies=completed.map(entry=>{
  if(entry.status==null||entry.body==null&&entry.bodyBase64==null)return entry;
  const buffer=decodeBody(entry),text=buffer.toString('utf8');
  if(!Buffer.from(text,'utf8').equals(buffer))return entry;
  let json;try{json=JSON.parse(text);}catch{return entry;}
  const {bodyBase64,...rest}=entry;return {...rest,body:JSON.stringify(scrub(json))};
 });
 // A capability a request carries, checked on the request as sent: it appears
 // once and is one a response handed out; it is stored as that digest.
 const replaceCapabilities=url=>{
  const address=new URL(url);let replaced=false;
  for(const name of CAPABILITY_FIELDS) {
   const values=address.searchParams.getAll(name);
   if(values.length>1)throw new Error(`a request to ${address.host} carries ${name} ${values.length} times; this recording is not stored`);
   if(!values[0])continue;
   if(!capabilities.has(values[0]))throw new Error(`a ${name} in a request to ${address.host} came from no recorded response, so it cannot be replaced; this recording is not stored`);
   address.searchParams.set(name,capabilities.get(values[0]));replaced=true;
  }
  return replaced?address.toString():url;
 };
 let interactions=bodies.map(entry=>{
  const url=replaceCapabilities(entry.url);
  return {key:requestKey(entry.method,url,entry.requestBody),method:entry.method,url,
   ...(entry.requestBody!=null?{requestBodyDigest:digest(canonicalBody(entry.requestBody)).slice(0,16)}:{}),
   startedAtMs:entry.startedAtMs,latencyMs:entry.latencyMs,
   ...(entry.error?{error:entry.error}:{status:entry.status,statusText:entry.statusText,headers:entry.headers,
    ...(entry.finalURL?{finalURL:replaceCapabilities(entry.finalURL)}:{}),bytes:entry.bytes,
    ...(entry.bodyBase64!=null?{bodyBase64:entry.bodyBase64}:{body:entry.body})})};
 }).sort((a,b)=>a.startedAtMs-b.startedAtMs);
 let redaction=null;
 if(redact)({interactions,redaction}=redact(interactions,{request}));
 return {version:CASSETTE_VERSION,kind:'lyrica-provider-cassette',caseID,recordedAt,backendCommit,request,
  requestDigest:digest(JSON.stringify(sortObject(request))).slice(0,16),redaction,notes,interactions};
}
// Server errors and transport failures a recording captured, as "host status×n".
// A case recorded while a provider is failing replays that failure, so its
// result measures the outage; re-record it once the provider answers again.
export function recordedFailures(cassette) {
 const counts=new Map();
 for(const entry of cassette.interactions) {
  const status=entry.error?'error':Number(entry.status)>=500?String(entry.status):null;if(!status)continue;
  const label=`${new URL(entry.url).host} ${status}`;counts.set(label,(counts.get(label)??0)+1);
 }
 return [...counts].map(([label,n])=>`${label}×${n}`);
}
export const cassetteRequestDigest=request=>digest(JSON.stringify(sortObject(request))).slice(0,16);

export function trafficSummary(entries) {
 return entries.map(entry=>({method:entry.method,address:displayAddress(entry.url),status:entry.status??null,
  bytes:entry.bytes??(entry.body!=null?Buffer.byteLength(entry.body):entry.bodyBase64!=null?Buffer.from(entry.bodyBase64,'base64').length:null),
  latencyMs:entry.latencyMs??null,...(entry.error?{error:entry.error}:{}),...(entry.replayed?{replayed:entry.replayed}:{})}));
}

// Prove a fresh cassette reproduces its live run, and teach it the content
// digests production pins (see content-digests.mjs). `replay(cassette,latency)`
// runs one replay in a fresh process and returns {same, misses, digests}.
// The same live traffic redacted under several keys: a permuted sheet can, by
// chance, read differently to production (an opening heading, a language
// guess). Keep the first redaction whose replay reproduces the live result.
export const REDACTION_KEYS=3;
export async function calibrateCandidates(candidates,options) {
 let result;
 for(const [index,cassette] of candidates.entries()) {
  result={cassette,...await calibrateCassette(cassette,options),redactionKeysTried:index+1};
  if(result.faithful)break;
 }
 return result;
}
export async function calibrateCassette(cassette,{liveDigests=[],replay,latencies=['instant','recorded'],attempts=4}) {
 let divergence=null;
 for(const latency of latencies) {
  for(let attempt=0;attempt<attempts;attempt++) {
   const result=await replay(cassette,latency);
   if(result.same&&!result.misses.length)return {faithful:true,latency,divergence:null};
   divergence=`${latency} replay: ${result.difference??'different result'}${result.misses.length?`; ${result.misses.length} unrecorded requests`:''}`;
   const pairs=pairDigests(liveDigests,result.digests??[],cassette.contentDigests??{});
   if(!Object.keys(pairs).length)break;
   cassette.contentDigests={...cassette.contentDigests,...pairs};
  }
 }
 return {faithful:false,latency:latencies.at(-1),divergence};
}
