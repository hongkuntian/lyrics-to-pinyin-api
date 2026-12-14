// Runs the production lyric acquisition path for one recording and explains it:
// what every provider returned, which candidates were admitted, each pairwise
// selection and the rule that decided it, the cache state, and the document
// production would serve. Import only after provider-hooks.mjs is installed.
import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {createMusicRomanizeService,SELECTION_REVISION} from '../../api/music-romanize.js';
import {getAvailableAPIs,getMusicAPI} from '../../api/music-apis/index.js';
import {applyTimingCorrection,lyricSourceNeedsRefresh} from '../../api/utils/timing-corrections.js';
import {getCached} from '../../api/utils/cache.js';
import {createRedisFromEnv} from '../../api/utils/redis-client.js';
import {lyricScriptFit,isLatinScriptFallback} from '../../api/utils/lyric-script.js';
import {timingQuality,measuredVocalCoverage,measuredSelectionProtected,lyricResponseLifetimeMs} from '../../api/utils/lyric-selection.js';
import {qualifyLyricCompleteness} from '../../api/utils/lyric-completeness.js';
import {analyzeLyricLanguage,scriptsOf} from '../../api/utils/lyric-language.js';
import {lyricLoader} from '../../api/song-library.js';
import {lyricRequestKey,requestKey as libraryRequestKey,recordingRequest} from '../../api/utils/song-library/document.js';
import {missingSpotifyTimingDefault,isSpotifyRecording,spotifyLyricPointer,spotifyBinding,verifySpotifyBinding,sourceCapsule} from '../../api/utils/song-library/spotify-recording.js';
import {SongLibraryStore,digest} from '../../api/utils/song-library/store.js';
import {summarizeResponse} from '../benchmark-catalog-word-timing.mjs';
import {readableProviderDialect} from '../../api/utils/provider-dialect.js';
import {validCorroboratedResponse,remainingCorroborationMs,permitsSpotifyTiming} from '../../api/utils/spotify-corroboration-cache.js';
import {reviewedWordTimingMarker,matchesReviewedWordTiming} from '../../api/utils/reviewed-word-timing.js';
import {publicDocument} from '../../api/utils/song-library/public-content.js';
import {vocalCoverage} from '../../api/utils/vocal-timing.js';
import {SELECTION_TRACE} from './selection-trace.mjs';
import {withTraffic,trafficSummary,refusedTraffic} from './provider-traffic.mjs';

export {SELECTION_REVISION};
const runs=new AsyncLocalStorage();
globalThis[SELECTION_TRACE]=()=>runs.getStore()?.onSelection;
const TRACED_METHODS=new Set(['searchSong','getLyrics','getRecording','searchLyrics','previewLyrics']);
// The app's own request: Spotify recordings use source version 3 (SongLibraryClient).
export const appSourceVersion=recording=>isSpotifyRecording(recording)?3:2;

const timed=value=>Number.isFinite(value);
const words=lines=>lines.reduce((n,line)=>n+(line.vocalTiming?.segments?.length??0),0);
function languageOf(texts) {
 const lines=texts.filter(text=>typeof text==='string'&&text.trim());
 if(!lines.length)return null;
 const analysis=analyzeLyricLanguage(lines);
 return {primary:analysis.primary,pronunciation:analysis.pronunciation_language,basis:analysis.pronunciation_basis,scripts:analysis.scripts};
}
const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>value?.[key]!==undefined&&value[key]!==null).map(key=>[key,value[key]]));
const SONG_KEYS=['id','title','artist','creditedArtistNames','album','duration','explicit','isrc','language','providerLanguage','releaseDate','alias','version'];
function describeSong(song) {
 if(!song||typeof song!=='object')return song??null;
 const value=pick(song,SONG_KEYS);
 for(const [key,item] of Object.entries(song))
  if(/lang/i.test(key)&&!(key in value)&&(typeof item==='string'||Array.isArray(item)&&item.every(v=>typeof v==='string')))value[key]=item;
 if(value.id!=null)value.id=String(value.id);
 return value;
}
export function describeLyrics(lyrics) {
 if(!lyrics||typeof lyrics!=='object')return lyrics??null;
 const lines=Array.isArray(lyrics.lines)?lyrics.lines:[];
 return {source:lyrics.source??null,songID:lyrics.songId!=null?String(lyrics.songId):null,
  format:lyrics.timingSource?.source??(lines.some(l=>timed(l.timestamp))?'line-timed':lines.length?'untimed':'none'),
  lines:lines.length,timedLines:lines.filter(l=>timed(l.timestamp)).length,wordCues:words(lines),
  ...(lyrics.timingSource?.corroboration?{corroborated:true}:{}),...(lyrics.instrumental?{instrumental:true}:{}),...(lyrics.partial?{partial:true}:{}),
  ...(lyrics.translation?.lines?.length?{translationLines:lyrics.translation.lines.length}:{}),
  language:languageOf(lines.map(l=>l.text))};
}
export function describeCandidate(candidate) {
 const lyrics=candidate?.lyrics??{},song=candidate?.song??{};
 let coverage=null,quality=null,scriptFit=null;
 try{coverage=measuredVocalCoverage(candidate);}catch{}
 try{quality=timingQuality(candidate);}catch{}
 try{scriptFit=lyricScriptFit(candidate);}catch{}
 return {provider:lyrics.source??candidate?.api?.name??null,songID:song.id!=null?String(song.id):null,title:song.title??null,
  artist:song.artist??null,album:song.album??null,duration:song.duration??null,...describeLyrics(lyrics),
  measuredWords:coverage?{covered:coverage.covered,total:coverage.total,complete:coverage.complete}:null,
  lineTimingUsable:quality?.usable??null,scriptFit,timingCorrection:candidate?.timingCorrection?.status??null};
}
export function describeError(error) {
 const reason=error?.reason!=null?scrubMessage(error.reason):null;
 return {code:error?.code??error?.type??error?.name??'error',...(reason&&reason!==error.code?{reason}:{}),
  ...(error?.matchDiagnostics?{match:error.matchDiagnostics}:{}),...(error?.status?{status:error.status}:{})};
}
// JSON and transport errors quote the body they failed on (V8's
// `Unexpected token 'x', "…"... is not valid JSON`, node-fetch's
// `invalid json response body at URL reason: …`). A report keeps what failed,
// never the quoted text, which can be a lyric.
export function scrubMessage(value) {
 return String(value)
  .replace(/(invalid json response body at \S+) reason:[\s\S]*/gi,'$1 reason: unparseable body (text withheld)')
  .replace(/(?:Unexpected token [\s\S]*?, )?"[\s\S]*?"(?:\.\.\.)? is not valid JSON/g,'response text (withheld) is not valid JSON');
}
const scrubDetails=value=>typeof value==='string'?scrubMessage(value)
 :Array.isArray(value)?value.map(scrubDetails)
 :value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,scrubDetails(item)])):value;

// The production rule that decided chooseLyricCandidate/chooseMeasuredLyricCandidate,
// re-derived from the same predicates. The decision itself comes from production;
// a re-derivation that disagrees is reported as unexplained, never substituted.
export function explainChoice(kind,current,candidate,selected) {
 if(!current)return {rule:'first_candidate',winner:'candidate'};
 if(!candidate)return {rule:'nothing_new',winner:'current'};
 let winner='current',rule='tie_keeps_earlier',detail;
 const currentPartial=Boolean(qualifyLyricCompleteness(current,candidate).lyrics.partial);
 const candidatePartial=Boolean(qualifyLyricCompleteness(candidate,current).lyrics.partial);
 const a=timingQuality(current),b=timingQuality(candidate);
 const fit=[lyricScriptFit(current),lyricScriptFit(candidate)];
 if(candidate.lyrics.instrumental)rule='candidate_is_instrumental';
 else if(current.lyrics.instrumental)[winner,rule]=['candidate','replaces_instrumental'];
 else if(fit[0]===-1&&fit[1]===1)[winner,rule]=['candidate','native_script_beats_latin_fallback'];
 else if(fit[0]===1&&fit[1]===-1)rule='latin_fallback_loses_to_native_script';
 else if(currentPartial!==candidatePartial)[winner,rule]=currentPartial?['candidate','complete_beats_partial']:['current','partial_loses_to_complete'];
 else if(a.usable!==b.usable)[winner,rule]=b.usable?['candidate','usable_line_timing_beats_unusable']:['current','unusable_line_timing_loses'];
 if(kind==='measured'&&winner==='current'&&!currentPartial&&!candidatePartial&&!current.lyrics.instrumental&&!candidate.lyrics.instrumental) {
  if(fit[0]===1&&isLatinScriptFallback(candidate))rule='latin_fallback_loses_to_native_script';
  else if(a.usable&&b.usable) {
   if(measuredSelectionProtected(current))rule='earlier_is_listening_reviewed_or_replacement';
   else {
    const left=measuredVocalCoverage(current),right=measuredVocalCoverage(candidate);
    const gain=right.covered*Math.max(1,left.total)-left.covered*Math.max(1,right.total);
    detail={earlierWords:`${left.covered}/${left.total}`,candidateWords:`${right.covered}/${right.total}`};
    if(gain>0)[winner,rule]=['candidate','more_measured_word_coverage'];
    else if(gain===0&&right.covered>0&&current.lyrics.timingSource?.corroboration&&!candidate.lyrics.timingSource?.corroboration)
     [winner,rule]=['candidate','source_bound_timing_beats_corroborated'];
    else rule=gain<0?'less_measured_word_coverage':'equal_measured_word_coverage_keeps_earlier';
   }
  }
 }
 if((winner==='candidate'?candidate:current)!==selected)return {rule:'unexplained',winner:selected===candidate?'candidate':'current',note:`re-derived ${rule} disagrees; update explainChoice`};
 return {rule,winner,...(detail?{detail}:{})};
}

class AcquisitionTrace {
 constructor(){this.t0=performance.now();this.calls=[];this.events=[];this.selections=[];this.candidates=new Map();this.ids=new WeakMap();this.cacheReads=[];this.cacheWrites=[];this.admitted=[];this.responseKey=null;}
 at(){return Math.round(performance.now()-this.t0);}
 id(candidate) {
  if(!candidate||typeof candidate!=='object')return null;
  if(this.ids.has(candidate))return this.ids.get(candidate);
  const summary=describeCandidate(candidate);
  const fingerprint=JSON.stringify([summary.provider,summary.songID,summary.format,summary.lines,summary.timedLines,summary.wordCues,summary.partial??false,summary.timingCorrection]);
  let id=[...this.candidates.entries()].find(([,value])=>value.fingerprint===fingerprint)?.[0];
  if(!id){id=`C${this.candidates.size+1}`;this.candidates.set(id,{...summary,fingerprint});}
  this.ids.set(candidate,id);return id;
 }
 select({kind,current,candidate,selected,caller}) {
  let explanation;
  try{explanation=explainChoice(kind,current,candidate,selected);}catch(error){explanation={rule:'unexplained',note:error.message};}
  this.selections.push({at:this.at(),kind,caller,current:this.id(current),candidate:this.id(candidate),selected:this.id(selected),...explanation});
 }
 get logger() {
  const push=(level,event,details)=>this.events.push({at:this.at(),level,event:scrubMessage(event),
   ...(details!==undefined?{details:scrubDetails(typeof details==='string'?(()=>{try{return JSON.parse(details);}catch{return details;}})():details)}:{})});
  return {info:(event,details)=>push('info',event,details),warn:(...args)=>push('warn',args[0],args.slice(1).map(String)),
   error:(...args)=>push('error',args[0],args.slice(1).map(String)),debug(){}};
 }
}

function tracedProvider(api,trace,proxies) {
 if(!api)return api;
 if(proxies.has(api))return proxies.get(api);
 const proxy=new Proxy(api,{get(target,property) {
  const value=Reflect.get(target,property,target);
  if(typeof value!=='function')return value;
  if(!TRACED_METHODS.has(property))return value.bind(target);
  return async(...args)=>{
   const [first,second,third]=args;
   const call={at:trace.at(),provider:target.name,method:property,
    args:property==='searchSong'?{artist:first,title:second,...pick(third,['album','duration','catalog_id','explicit'])}:{id:first!=null&&typeof first!=='object'?String(first):first}};
   trace.calls.push(call);
   const started=performance.now();
   try {
    const result=await value.apply(target,args);
    call.ms=Math.round(performance.now()-started);
    call.result=property==='getLyrics'||property==='previewLyrics'?describeLyrics(result)
     :result&&typeof result==='object'&&('song' in result||'lyrics' in result)?{song:describeSong(result.song),lyrics:describeLyrics(result.lyrics)}
     :Array.isArray(result)?result.slice(0,10).map(describeSong):describeSong(result);
    return result;
   }catch(error){call.ms=Math.round(performance.now()-started);call.error=describeError(error);throw error;}
  };
 }});
 proxies.set(api,proxy);return proxy;
}

// Production Redis, reads only. Writes are recorded and dropped.
export async function readOnlyRedis(env) {
 const url=env.LYRICA_CACHE_KV_REST_API_URL,token=env.LYRICA_CACHE_KV_REST_API_TOKEN;
 if(!url||!token)return null;
 const {Redis}=await import('@upstash/redis');
 const client=()=>new Redis({url,token,retry:false,signal:AbortSignal.timeout(5000),automaticDeserialization:true});
 return readOnlyCache(key=>client().get(key));
}
// Production's Redis wrapper (api/utils/redis-client.js) over a client that
// reads the cache and records and drops every write. The wrapper decides what
// callers see, as it does in production, and has no other methods. Each
// dropped write answers as the uncontended write would, because callers branch
// on it: the MusicBrainz gate's NX lease is taken ('OK', as when no other
// instance holds its 1.05 s lease, which PTTL reports as absent), and Spotify's
// atomic response write re-reads when its script returns 0.
// A failed read goes on to production's cache code, which logs its message
// (api/utils/cache.js suspendCache); the message can quote the response (an
// error page, a JSON snippet), so only the kind of failure passes.
const cacheReadError=error=>Object.assign(new Error(`cache read failed (${[error?.name,error?.code,error?.status].filter(Boolean).join(' ')||'error'})`),{name:'CacheReadError'});
export function readOnlyCache(get) {
 const writes=[];
 class ReadOnlyClient {
  async get(key){try{return await get(key);}catch(error){throw cacheReadError(error);}}
  async set(key){writes.push({op:'set',key});return 'OK';}
  async setex(key){writes.push({op:'setex',key});return 'OK';}
  async eval(_,keys){writes.push({op:'eval',key:keys?.[0]});return 1;}
  async pttl(){return -2;}
 }
 const wrapper=createRedisFromEnv({LYRICA_CACHE_KV_REST_API_URL:'read-only',LYRICA_CACHE_KV_REST_API_TOKEN:'read-only'},ReadOnlyClient);
 return Object.assign(wrapper,{writes});
}

// One acquisition through the app's request shape (song-library lyricLoader).
// Provider traffic goes through `traffic` (live recorder or cassette player).
export async function acquire(recording,{traffic,redis=null,refresh=true,sourceVersion=appSourceVersion(recording),serviceOptions={}}={}) {
 const trace=new AcquisitionTrace(),pending=[],proxies=new Map();
 const service=createMusicRomanizeService({
  redis,logger:trace.logger,cacheTimeoutMs:redis?5000:300,
  getCachedFn:async(client,key)=>{const started=performance.now(),value=await getCached(client,key);
   trace.cacheReads.push({key,hit:value!=null,ms:Math.round(performance.now()-started),value});return value;},
  setCachedFn:async(_,key,value,ttl)=>{trace.cacheWrites.push({key,ttl:ttl??null});},
  setContextFn:async(_,key)=>{trace.cacheWrites.push({key,context:true});},
  getAvailableAPIsFn:script=>getAvailableAPIs(script).map(api=>tracedProvider(api,trace,proxies)),
  getMusicAPIFn:(script,platform)=>tracedProvider(getMusicAPI(script,platform),trace,proxies),
  applyTimingCorrectionFn:async(...args)=>{const candidate=await applyTimingCorrection(...args);trace.admitted.push({at:trace.at(),id:trace.id(candidate)});return candidate;},
  waitUntilFn:work=>{pending.push(Promise.resolve(work).catch(()=>{}));},
  // The response's own cache key, as production derives it (artist and
  // context caches are written through the same functions).
  observeResponseKeyFn:key=>{trace.responseKey??=key;},
  ...serviceOptions,
 });
 const load=lyricLoader(service);
 const started=performance.now();
 const outcome=await runs.run({onSelection:event=>trace.select(event)},()=>withTraffic(traffic,async()=>{
  try{return {response:await load(recording,{refresh,sourceVersion})};}
  catch(error){return {error:describeError(error)};}
  finally{await Promise.allSettled(pending);}
 }));
 await traffic.settle?.();
 return {...outcome,trace,elapsedMS:Math.round(performance.now()-started)};
}

// What production's service answers a first lookup (one that does not
// refresh) from a response-cache entry. The service itself decides: it runs
// over the read-only cache with every provider request refused, so only an
// entry it accepts comes back (its version, revision, lifetime, language and
// match checks all apply), with the match evidence the library needs to save it.
export async function cachedAnswer(recording,{redis,cached,sourceVersion=appSourceVersion(recording),serviceOptions={}}) {
 if(!redis||!cached?.metadata?.timestamp)return {reused:false,response:null};
 const {response}=await acquire(recording,{traffic:refusedTraffic,redis,refresh:false,sourceVersion,serviceOptions});
 const text=value=>JSON.stringify((value?.lines??[]).map(line=>line.original));
 const reused=response?.metadata?.timestamp===cached.metadata.timestamp&&response.metadata.source===cached.metadata.source&&text(response)===text(cached);
 return {reused,response:reused?response:null};
}

// What the app shows for a response: rows, line and word timing, language.
export function describeResponse(response,recording,{durableBinding=false}={}) {
 if(!response)return null;
 // A library document carries the durable form of its Spotify recording
 // binding (public-content.js). Once that verifies, the response is summarized
 // with the live form the summary checks; otherwise it counts as unverified.
 if(durableBinding&&isSpotifyRecording(recording)) {
  const revision=response.metadata?.selection_revision;
  try{verifySpotifyBinding(response.recordingBinding,recording,sourceCapsule(response),revision,response,{durable:true});
   response={...response,recordingBinding:spotifyBinding(recording,sourceCapsule(response),revision,response)};}
  catch{response={...response,recordingBinding:null};}
 }
 const summary=summarizeResponse(response,isSpotifyRecording(recording)?{recording}:recording);
 const lines=Array.isArray(response.lines)?response.lines:[];
 const timing=response.metadata?.lyric_timing;
 // Spotify corroborated timing is another provider's word timing, proven for
 // this recording by its corroboration (spotify-corroboration-cache.js); the
 // app shows it as word timing, so its words count as measured once the
 // recording binding and the unexpired proof both hold.
 let corroborated=false;
 try{corroborated=summary.recordingVerified&&timing?.corroboration!=null&&validCorroboratedResponse(response,recording)&&remainingCorroborationMs(response)>0;}catch{}
 const coverage=corroborated?vocalCoverage(lines.map(l=>({...l,text:l.original})),{duration:response.song?.duration??7200,durationResolution:timing.durationResolution??0,provenance:true}):summary.coverage;
 return {source:summary.source,provider:response.metadata?.source??null,songID:response.song?.id!=null?String(response.song.id):null,
  title:response.song?.title?.original??response.song?.title??null,artist:response.song?.artist?.original??response.song?.artist??null,
  album:response.song?.album??null,duration:response.song?.duration??null,
  rows:summary.rows,lineTimed:summary.lineTimed,timedRows:lines.filter(l=>timed(l.timestamp)).length,
  wordCues:words(lines),measuredWords:{covered:coverage.covered,total:coverage.total,complete:coverage.complete},
  timing:timing?{provider:timing.provider??null,recordingID:timing.recordingID??null,source:timing.source??null,...(timing.corroboration?{corroborated:true}:{})}:null,
  recordingVerified:summary.recordingVerified,scriptFit:summary.scriptFit,
  language:response.song?.language??null,
  // provider-dialect-1: a Mandarin/Cantonese estimate from the selected source's own label (Spotify only).
  dialect:readableProviderDialect(response)?.metadata?.language_details?.provider_dialect?.language??null,languageAnalysis:response.metadata?.language_analysis?pick(response.metadata.language_analysis,['primary','pronunciation_language','pronunciation_basis','mixed']):null,
  translationRows:response.provider_translation?.lines?.length??0,credits:response.song_details?.credits?.length??0,
  quality:pick(response.quality??{},['synced','partial','instrumental']),
  ...(response.metadata?.timing_correction?.basis==='reviewed_offset'?{offsetMS:response.metadata.timing_correction.offset_ms}:{}),
  timingCorrection:response.metadata?.timing_correction?.status??null,selectionRevision:response.metadata?.selection_revision??null,
  wordTimingUpgradeSupported:response.metadata?.word_timing_upgrade_supported??null,
  lifetimeHours:Math.round(lyricResponseLifetimeMs(response)/360000)/10};
}

// Several call sites re-check the same pair; report each decision once.
function collapseSelections(selections) {
 const out=[];
 for(const entry of selections) {
  const same=out.find(o=>o.current===entry.current&&o.candidate===entry.candidate&&o.selected===entry.selected&&o.rule===entry.rule);
  if(same){if(entry.caller&&!same.callers.includes(entry.caller))same.callers.push(entry.caller);continue;}
  const {caller,...rest}=entry;out.push({...rest,callers:caller?[caller]:[]});
 }
 return out;
}
export function acquisitionReport(result,recording) {
 const {trace}=result;
 const rejections=trace.events.filter(e=>/lookup/.test(e.event)&&e.details?.reason&&!['matched','reviewed_word_timing'].includes(e.details.reason)).map(e=>({at:e.at,provider:e.details.provider,
  ...(e.details.stage?{stage:e.details.stage}:{}),reason:e.details.reason,...(e.details.match?{match:e.details.match}:{})}));
 const failures=trace.events.filter(e=>e.level==='error'||e.level==='warn').map(e=>({at:e.at,event:e.event,details:e.details}));
 const outcome=result.response?describeResponse(result.response,recording):null;
 // The served candidate: same independent provider and item as the response.
 const provider=value=>String(value??'').toLowerCase().replace(/api$/,'').replace(/^lrc$/,'lrclib').replace(/^qqmusic$/,'qq');
 const candidates=[...trace.candidates].map(([id,{fingerprint,...value}])=>({id,...value}));
 const served=outcome&&[...candidates].reverse().find(c=>c.songID===outcome.songID&&provider(c.provider)===provider(outcome.provider)
  &&(outcome.timing?.source?c.format===outcome.timing.source:true));
 return {elapsedMS:result.elapsedMS,
  providerCalls:trace.calls,candidates:candidates.map(c=>({...c,selected:c===served})),
  selections:collapseSelections(trace.selections),rejections,failures,
  cacheReads:trace.cacheReads.map(({value,...read})=>read),cacheWrites:trace.cacheWrites,
  traffic:trafficSummary(result.trafficEntries??[]),
  outcome,error:result.error??null,servedCandidate:served?.id??null};
}

// Production library, read-only: every stored request for this recording, and
// the document behind the app's exact pointer. A Spotify pointer hashes the
// whole observed metadata (ISRC, album, observation), so the stored request
// recording is the app's exact route; an Apple pointer includes the account
// storefront, which is recovered by matching known storefronts.
const ACCOUNT_STOREFRONTS=['us','ca','gb','au','cn','tw','hk','mo','sg','my','jp','kr','fr','de','es','mx','br','in'];
export async function openReadOnlyLibrary(databaseURL) {
 const {default:pg}=await import('pg');
 const client=new pg.Client({connectionString:databaseURL,statement_timeout:10000,connectionTimeoutMillis:8000});
 client.on('error',()=>{});
 await client.connect();
 // The session defaults to read-only and every statement also runs in its own
 // serialized READ ONLY transaction, so the database refuses any write.
 await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
 let queue=Promise.resolve();
 const readOnly=work=>{
  const run=queue.then(async()=>{await client.query('BEGIN READ ONLY');try{return await work(client);}finally{await client.query('ROLLBACK').catch(()=>{});}});
  queue=run.catch(()=>{});return run;
 };
 return {query:(sql,params)=>readOnly(c=>c.query(sql,params)),transaction:fn=>readOnly(fn),close:()=>client.end().catch(()=>{})};
}
const iso=value=>value?.toISOString?.()??value??null;
export async function findStoredRequests(db,recording) {
 if(isSpotifyRecording(recording)) {
  const rows=(await db.query(`SELECT request_key,selection_revision,document_id,checked_at,request_recording FROM lyric_requests
   WHERE request_recording->>'item_id'=$1 ORDER BY checked_at DESC NULLS LAST LIMIT 20`,[recording.item_id])).rows;
  return rows.map(row=>({requestKey:row.request_key,selectionRevision:row.selection_revision,documentID:row.document_id,checkedAt:iso(row.checked_at),recording:row.request_recording}));
 }
 if(!recording.catalog_id)return [];
 const variants=[...new Set([recording.account_storefront,recording.storefront,null,...ACCOUNT_STOREFRONTS])].map(account=>{
  const {account_storefront,...rest}=recording;const value=account?{...rest,account_storefront:account}:rest;
  return {recording:value,key:lyricRequestKey(value,2)};
 });
 const keys=[...new Set([...variants.map(v=>v.key),libraryRequestKey(recording)])];
 // MusicKit localizes names, so the app's title/artist may differ from this
 // lookup; documents for the same catalog item share its recording key.
 const rows=(await db.query(`SELECT r.request_key,r.selection_revision,r.document_id,r.checked_at FROM lyric_requests r
   LEFT JOIN lyric_documents d ON d.id=r.document_id
   WHERE r.request_key=ANY($1) OR d.recording_key=$2 ORDER BY r.checked_at DESC NULLS LAST LIMIT 20`,
  [keys,digest({catalogID:recording.catalog_id,storefront:recording.storefront})])).rows;
 return rows.map(row=>{const variant=variants.find(v=>v.key===row.request_key);
  return {requestKey:row.request_key,selectionRevision:row.selection_revision,documentID:row.document_id,checkedAt:iso(row.checked_at),
   recording:variant?.recording??null,...(variant?{}:{otherMetadata:true})};});
}
// The request the app made most recently that current code still accepts.
// Older stored shapes only lend the facts the public pages lack (the ISRC).
export function appRoute(stored,recording) {
 const valid=stored.filter(row=>{if(!row.recording)return false;try{recordingRequest(row.recording);return true;}catch{return false;}});
 const current=valid.find(row=>row.selectionRevision===SELECTION_REVISION)??valid[0];
 if(current)return {recording:current.recording,source:`the app's stored request (${current.checkedAt})`};
 if(isSpotifyRecording(recording)&&recording.metadata.observation==='web_api') {
  const older=stored.map(row=>row.recording?.metadata).filter(m=>m&&m.duration_ms===recording.metadata.duration_ms);
  const isrc=recording.metadata.isrc??older.find(m=>m.isrc)?.isrc;
  // Public pages cap the artist list; an older app observation of the same track lists them all.
  const full=older.find(m=>Array.isArray(m.artists)&&Array.isArray(m.artist_ids)&&m.artists.length===m.artist_ids.length
   &&m.artists.length>recording.metadata.artists.length&&recording.metadata.artist_ids.every((id,i)=>m.artist_ids[i]===id));
  const borrowed=[...(isrc&&!recording.metadata.isrc?['the ISRC']:[]),...(full?['the full artist list']:[])];
  if(borrowed.length)return {recording:{...recording,metadata:{...recording.metadata,...(isrc?{isrc}:{}),...(full?{artists:full.artists,artist_ids:full.artist_ids}:{})}},
   source:`public pages, with ${borrowed.join(' and ')} from an older stored app request`};
 }
 return {recording,source:null};
}
export async function readLibraryState(recording,{db,stored,sourceVersion=appSourceVersion(recording)}) {
 if(!db)return {read:false,reason:'no library database configured'};
 {
  const key=lyricRequestKey(recording,sourceVersion),legacy=libraryRequestKey(recording);
  const pointers=stored.map(({recording:_,...row})=>({...row,matchesRoute:row.requestKey===key||row.requestKey===legacy}));
  const store=new SongLibraryStore(db);
  const doc=await store.documentForRequest(key,SELECTION_REVISION)??(legacy===key?null:await store.documentForRequest(legacy,SELECTION_REVISION));
  if(!doc)return {read:true,requestKey:key,pointers,document:null};
  const playback=isSpotifyRecording(recording)?recording.metadata.duration_ms/1000:recording.duration;
  const lifetime=lyricResponseLifetimeMs(doc.response,playback);
  const age=Date.now()-new Date(doc.checkedAt??0).getTime();
  // Production judges the stored document against the normalized request (recordingRequest).
  let request=recording;try{request=recordingRequest(recording);}catch{}
  const needsRefresh=lyricSourceNeedsRefresh(doc.response,request)||missingSpotifyTimingDefault(request,doc.response,sourceVersion);
  // Described as production's public-content.js would hand it to this request,
  // so a Spotify document is judged by its durable binding. A document that
  // projection refuses is described as stored, and marked so.
  let described;
  try{const shown=publicDocument(doc,recordingRequest(recording));
   described=describeResponse({...shown.response,recordingBinding:shown.recordingBinding},recording,{durableBinding:true});}
  catch{described={...describeResponse(doc.response,recording),recordingVerified:false,appRefuses:true};}
  // Production's invalid() (api/song-library.js): such a document is stale at any age.
  const invalid=isSpotifyRecording(recording)&&(described.appRefuses||!permitsSpotifyTiming(doc.response,request,sourceVersion))||needsRefresh
   ||Boolean(reviewedWordTimingMarker(doc.response)&&!matchesReviewedWordTiming(doc.response,request));
  // The library's lifetime (judged against this request's playback duration)
  // replaces the response's own, so the row's lifetime is the one `fresh` uses.
  return {read:true,requestKey:key,pointers,document:{...described,id:doc.id,checkedAt:doc.checkedAt?.toISOString?.()??doc.checkedAt,ageHours:Math.round(age/360000)/10,
   lifetimeHours:Math.round(lifetime/360000)/10,fresh:age<lifetime&&!invalid,needsRefresh},value:doc};
 }
}

export async function readResponseCache(redis,key) {
 if(!redis||!key)return {read:false};
 try {
  const value=await redis.get(key);
  if(!value)return {read:true,key,present:false};
  const response=value.response??value;
  const created=Date.parse(response.metadata?.timestamp);
  // The value itself goes to the serving forecast, not into the report.
  return Object.defineProperty({read:true,key,present:true,ageMinutes:Number.isFinite(created)?Math.round((Date.now()-created)/60000):null,
   source:response.metadata?.source??null,songID:response.song?.id!=null?String(response.song.id):null,timing:response.metadata?.lyric_timing?.source??null,
   rows:response.lines?.length??null},'response',{value:response,enumerable:false});
 }catch(error){return {read:false,key,error:scrubMessage(error.message)};}
}

// The production library store over the read-only connection. Reads go to
// production; the lookup lease is taken only in this process, answered as an
// uncontended claim is. A save runs production's own store code in a scratch
// database (an in-memory PGlite with the library schema) seeded with copies of
// the production rows it reads, so the document the service gets back, with
// its stored fields and request binding, is the one production would read back.
function capturedWrites(db,writes) {
 const wrap=client=>({query:async(sql,params)=>{
  // The lease this forecast holds only in memory.
  if(/\bFOR UPDATE\b/i.test(sql)&&/\bFROM lyric_lookups\b/i.test(sql))return {rows:[{owner:params?.[2]}],rowCount:1};
  if(/^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql)){writes.push(sql.trim().split(/\s+/).slice(0,3).join(' '));return {rows:[],rowCount:0};}
  return client.query(sql,params);
 }});
 return {...wrap(db),transaction:work=>db.transaction(client=>work(wrap(client)))};
}
class ForecastStore extends SongLibraryStore {
 constructor(db){const writes=[];super(capturedWrites(db,writes));this.source=db;this.writes=writes;this.saved=null;}
 async claimLookup(){this.writes.push('claim lookup');return randomUUID();}
 async releaseLookup(){}
 // Another storefront's recording head, bound to this request by the service.
 async bindRecordingHead(...args){const doc=await super.bindRecordingHead(...args);this.boundID=doc?.id??null;return doc;}
 async saveDocument(value,options={}){this.writes.push('save document');this.saved=value;return sandboxSave(this.source,'saveDocument',value,options);}
 async saveProviderDialect(value,options={}){this.writes.push('save provider dialect');return sandboxSave(this.source,'saveProviderDialect',value,options);}
}
async function sandboxSave(source,method,value,options) {
 // The schema the tests use; PGlite is a development dependency, like this tool.
 const {libraryDB}=await import('../../tests/helpers/library-db.js');
 const {db,store}=await libraryDB();
 try {
  const revision=value.selectionRevision;
  const pointer=value.sourceCapsule?spotifyLyricPointer(value.requestKey,options.spotifySourceVersion??2):value.requestKey;
  const read=async(sql,params)=>(await source.query(sql,params)).rows;
  const requests=await read('SELECT * FROM lyric_requests WHERE request_key=ANY($1::text[]) AND selection_revision=$2',
   [[pointer,options.legacyRequestKey].filter(Boolean),revision]);
  const heads=value.canonicalRecordingID?await read('SELECT * FROM recording_lyric_heads WHERE canonical_recording_id=$1 AND selection_revision=$2',
   [value.canonicalRecordingID,revision]):[];
  let ids=[value.id,options.replaceID,...requests.map(row=>row.document_id),...heads.map(row=>row.document_id)].filter(Boolean);
  let documents=await read('SELECT * FROM lyric_documents WHERE id=ANY($1::text[])',[[...new Set(ids)]]);
  // One hop of supersession, so a copied document keeps its successor.
  ids=[...new Set([...ids,...documents.map(row=>row.superseded_by).filter(Boolean)])];
  if(ids.length>documents.length)documents=await read('SELECT * FROM lyric_documents WHERE id=ANY($1::text[])',[ids]);
  const copied=new Set(documents.map(row=>row.id));
  await copyRows(db,'lyric_documents',documents.map(row=>({...row,superseded_by:null})));
  for(const row of documents)if(row.superseded_by&&copied.has(row.superseded_by))
   await db.query('UPDATE lyric_documents SET superseded_by=$2 WHERE id=$1',[row.id,row.superseded_by]);
  await copyRows(db,'lyric_document_extras',await read('SELECT * FROM lyric_document_extras WHERE document_id=ANY($1::text[])',[[...copied]]));
  await copyRows(db,'lyric_requests',requests);
  await copyRows(db,'recording_lyric_heads',heads);
  // The lookup lease this forecast holds.
  if(options.lookupOwner)await db.query("INSERT INTO lyric_lookups(request_key,selection_revision,owner,expires_at) VALUES($1,$2,$3,now()+interval '1 minute')",
   [pointer,revision,options.lookupOwner]);
  return await store[method](value,options);
 }finally{await db.close();}
}
// Copies production rows into the scratch database, keeping the columns its
// schema has (JSON values are passed as text, as the store writes them).
async function copyRows(db,table,rows) {
 if(!rows.length)return;
 const columns=new Map((await db.query('SELECT column_name,data_type FROM information_schema.columns WHERE table_name=$1',[table])).rows.map(c=>[c.column_name,c.data_type]));
 for(const row of rows) {
  const names=Object.keys(row).filter(name=>columns.has(name));
  const values=names.map(name=>/json/.test(columns.get(name))&&row[name]!=null?JSON.stringify(row[name]):row[name]);
  await db.query(`INSERT INTO ${table}(${names.join(',')}) VALUES(${names.map((_,i)=>`$${i+1}`).join(',')}) ON CONFLICT DO NOTHING`,values);
 }
}

// Which document the app gets on its next ordinary open, decided by
// production's song-library service (api/song-library.js) over the read-only
// library. The service's lookup is answered as production's would be: a
// refresh of a stored document with this diagnosis's acquisition (`fresh`),
// and a first lookup with `ordinary()`, an acquisition that does not refresh,
// so the response cache and verified contexts apply as they do in production.
// The verdict comes from the HTTP answer and the document it serves.
export async function forecastServing(recording,{db,library,fresh,ordinary=null,sourceVersion=appSourceVersion(recording),selectionRevision=SELECTION_REVISION,serviceOptions={}}) {
 if(!db||!library?.read)return {serves:'unknown',reason:`the library was not read (${library?.error??library?.reason??'no library database'}), so what production stores and serves is unknown`};
 const [{createSongLibraryService},{LibraryError},{makeDocument,recordingRequest}]=await Promise.all([import('../../api/song-library.js'),
  import('../../api/utils/song-library/store.js'),import('../../api/utils/song-library/document.js')]);
 const store=new ForecastStore(db),lookups=[];
 const service=createSongLibraryService({store,selectionRevision,waitUntilFn:()=>{},logger:{error(){},warn(){},info(){}},...serviceOptions,
  loadLyrics:async(_,{refresh}={})=>{
   const result=refresh||!ordinary?fresh:await ordinary();
   const read=refresh?null:responseCacheRead(result);
   lookups.push({refresh:Boolean(refresh),cached:Boolean(read),cacheReadMS:read?.ms??null,response:result?.response??null});
   // Uncloned: the Spotify match evidence the library checks is held per response object.
   if(result?.response)return result.response;
   throw new LibraryError(result?.error?.code??'lyrics_unavailable',result?.error?.status??502);
  }});
 const res={code:200,headers:{},setHeader(name,value){this.headers[name]=value;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await service({method:'POST',lyricaUser:{id:'diagnose-song'},headers:{},body:{action:'lyrics',recording,...(isSpotifyRecording(recording)?{lyric_sources_version:sourceVersion}:{})}},res);
 const storedID=library.document?.id??null,served=res.body?.document?.id??null,lookup=lookups[0],base={status:res.code,simulatedWrites:store.writes};
 const answer=lookup?.cached?'the cached response':lookup?.refresh?'the fresh acquisition':'a first lookup\'s acquisition';
 if(res.code!==200)return {...base,serves:'error',reason:`production answers HTTP ${res.code} (${res.body?.code??res.body?.error??'error'}): `+
  (store.saved?`it refuses to keep ${answer}`:`${storedID?'the stored document is no longer valid':'nothing is stored'} and the lookup fails`)};
 if(!served)return {...base,serves:'unknown',reason:`production answers ${res.body?.state??'without a document'}`};
 // The served document itself, summarized without its text: source, timing,
 // rows, and (Spotify) the recording binding the app verifies, which the
 // public document carries beside its response.
 const document=res.body.document;
 base.served=describeResponse({...document.response,recordingBinding:document.recordingBinding},recording,{durableBinding:true});
 // What the lookup started from: this request's stored document, or the
 // recording head another storefront verified, which the service bound to it.
 const existingID=storedID??store.boundID??null;
 const existing=storedID?'the stored document':'another storefront\'s verified recording head';
 if(!lookup)return {...base,serves:'stored',documentID:served,reason:served===storedID
  ?'the stored document is valid and younger than its lifetime; the app gets it without a new lookup'
  :`${existing} is bound to this request and served without a new lookup`};
 if(res.body.refreshError)return {...base,serves:'stored',documentID:served,reason:served===existingID
  ?`a new lookup fails (${res.body.refreshError}) and production keeps serving ${existing}`
  // Spotify source version 3: an invalid stored document gives way to this recording's plain (uncorroborated) document.
  :`a new lookup fails (${res.body.refreshError}); ${existing} is no longer valid, so production serves this recording's plain (uncorroborated) document`};
 // The lookup's candidate, built as the service builds it (api/song-library.js):
 // from the response, or, when that is refused, from its corroboration primary.
 const {permitsSpotifyTiming,corroborationPrimaryResponse}=await import('../../api/utils/spotify-corroboration-cache.js');
 const request=recordingRequest(recording),candidateOf=response=>makeDocument(request,response,selectionRevision).id;
 let candidateID=null;
 try {
  if(isSpotifyRecording(request)&&!permitsSpotifyTiming(lookup.response,request,sourceVersion))throw new LibraryError('recording_mismatch');
  candidateID=candidateOf(lookup.response);
 }catch{const primary=corroborationPrimaryResponse(lookup.response);if(primary)try{candidateID=candidateOf(primary);}catch{}}
 // This Mac's cache reads are not production's: production gives up on a read
 // after PRODUCTION_CACHE_DEADLINE_MS, so a slower read here is flagged.
 const slow=lookup.cacheReadMS>PRODUCTION_CACHE_DEADLINE_MS?`; this Mac read that entry in ${lookup.cacheReadMS} ms and production abandons a read after ${PRODUCTION_CACHE_DEADLINE_MS} ms, so it may instead acquire afresh`:'';
 if(served!==existingID)return {...base,serves:lookup.cached?'cached':'fresh',documentID:served,
  reason:`${existingID?`${existing} is stale or no longer valid`:'nothing is stored for this request'}; production saves and serves ${answer}${slow}`};
 if(!store.saved)return {...base,serves:'stored',documentID:served,reason:`a new lookup reuses ${existing}'s proof, so nothing new is saved`};
 if(candidateID&&candidateID!==served)return {...base,serves:'stored',documentID:served,reason:`a new lookup runs and production keeps ${existing} over ${answer} (retention rule)`};
 return {...base,serves:'stored',documentID:served,reason:`a new lookup returns ${existing} again; production saves it with a new check time`};
}
// The response-cache read an acquisition answered from, if it did.
function responseCacheRead(result) {
 const trace=result?.trace,read=trace?.cacheReads?.find(entry=>entry.key===trace.responseKey&&entry.hit);
 const value=read?.value?.response??read?.value;
 return value&&result.response&&value.metadata?.timestamp===result.response.metadata?.timestamp?read:null;
}
// createMusicRomanizeService's cacheTimeoutMs default, which production uses.
const PRODUCTION_CACHE_DEADLINE_MS=300;
