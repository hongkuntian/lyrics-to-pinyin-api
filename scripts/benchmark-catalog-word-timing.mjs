// Live production-service acquisition, without app authentication or lyric-body
// retention. Run explicitly; hermetic CI only exercises injected services.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {gzipSync,gunzipSync} from 'node:zlib';
import {parseArgs} from 'node:util';
import {join,resolve} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {vocalCoverage,validTimingProvenance} from '../api/utils/vocal-timing.js';
import {lyricScriptFit} from '../api/utils/lyric-script.js';
import {verifySpotifyBinding,sourceCapsule,independentProvider} from '../api/utils/song-library/spotify-recording.js';

export function diagnosticProviders(getAvailable,provider){
 if(!['netease','qq','kugou','lrclib'].includes(provider))throw new Error('invalid_diagnostic_provider');
 return script=>getAvailable(script).filter(api=>independentProvider(api.name)===provider);
}

export function summarizeResponse(response,request) {
 const timing=response?.metadata?.lyric_timing,song=response?.song;
 let bound=validTimingProvenance(timing)&&timing.source.split(':')[1]===String(song?.id),recordingVerified=false;
 if(request.recording){
  try{verifySpotifyBinding(response.recordingBinding,request.recording,sourceCapsule(response),response.metadata.selection_revision,response);recordingVerified=true;}
  catch{bound=false;}
  bound=bound&&timing?.provider==='spotify'&&timing.recordingID===request.recording.item_id;
 }else bound=bound&&timing?.provider==='appleMusic'&&timing.recordingID===request.catalog_id;
 const lines=Array.isArray(response?.lines)?response.lines:[];
 const coverage=vocalCoverage(lines.map(l=>({...l,text:l.original})),{duration:song?.duration??7200,durationResolution:timing?.durationResolution??0,provenance:bound});
 return {readable:lines.length>0||response?.quality?.instrumental===true,lineTimed:response?.quality?.synced===true,
  recordingVerified,synchronizationEligible:recordingVerified&&response.recordingBinding?.synchronizationEligible===true,
  scriptFit:lyricScriptFit({...response,target:request.recording?.metadata??request}),
  completeMeasured:coverage.complete,coverage,rows:lines.length,cues:bound?lines.reduce((n,l)=>n+(l.vocalTiming?.segments?.length??0),0):0,
  source:{provider:response?.metadata?.source??null,itemID:song?.id==null?null:String(song.id),timing:bound?timing.source:null},
  acousticVerified:false};
}

// Live provider traffic allows two requests in flight; replayed cassettes may use more.
export async function runCatalogBenchmark({corpus,modes,runs=1,concurrency=1,onResult,execute=null,maxConcurrency=2}={}) {
 if(corpus?.version!==1||!Array.isArray(corpus.cases)||!corpus.cases.length||corpus.cases.length>500
  ||new Set(corpus.cases.map(c=>c.caseID)).size!==corpus.cases.length||!Number.isInteger(runs)||runs<1||runs>3
  ||!Number.isInteger(concurrency)||concurrency<1||concurrency>maxConcurrency
  ||!Array.isArray(modes)||!modes.length||modes.some(m=>typeof m.createService!=='function'))throw new Error('invalid_benchmark');
 const results=[],jobs=[];
 for(let run=1;run<=runs;run++)for(const [index,row] of corpus.cases.entries())for(const mode of (index+run)%2?modes:[...modes].reverse()) {
  jobs.push({run,row,mode});
 }
 let next=0;
 await Promise.all(Array.from({length:concurrency},async()=>{while(next<jobs.length){
  const index=next++,{run,row,mode}=jobs[index];
  const start=Date.now(),res={statusCode:200,setHeader(){},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  let summary=null,traffic;
  const body={...structuredClone(row.request),options:{refresh:true,lyric_sources_version:2}};
  try{
   if(execute)({traffic,summary=null}=await execute({row,mode,body,res}));
   else {
    await mode.createService()({method:'POST',body},res);
    if(res.statusCode===200)summary=summarizeResponse(res.body,row.request);
   }
  }catch{res.statusCode=502;}
  const result={run,caseID:row.caseID,platform:row.platform,mode:mode.id,status:res.statusCode,elapsedMS:Date.now()-start,summary,...(traffic?{traffic}:{})};
  results[index]=result;onResult?.(result);
 }}));
 const knownAvailable=[...new Set([...corpus.cases.filter(c=>c.availabilityEvidence).map(c=>c.caseID),...results.filter(r=>r.summary?.completeMeasured).map(r=>r.caseID)])];
 const aggregate=Object.fromEntries(modes.map(m=>{
  const rows=results.filter(r=>r.mode===m.id),complete=rows.filter(r=>r.summary?.completeMeasured);
  return [m.id,{attempts:rows.length,readable:rows.filter(r=>r.summary?.readable).length,lineTimed:rows.filter(r=>r.summary?.lineTimed).length,
   completeMeasured:complete.length,observedAvailableAttempts:rows.filter(r=>knownAvailable.includes(r.caseID)).length,
   completeCaseIDs:[...new Set(complete.map(r=>r.caseID))]}];
 }));
 return {version:1,kind:'local-production-service-live-provider-benchmark',createdAt:new Date().toISOString(),runs,concurrency,
  limitations:[...corpus.limitations,'Availability includes frozen prior source-positive screening evidence and current complete results. Failed eligible attempts stay in the denominator. Failures do not establish absence upstream.','No deployed authenticated request, physical playback, acoustic alignment or stock competitor execution is verified.'],
  observedAvailableCaseIDs:knownAvailable,aggregate,results};
}

export function coverageGate(report,corpus,minimum){
 const candidate=report.aggregate?.candidate,expected=corpus.cases.length*report.runs;
 if(!Number.isFinite(minimum)||minimum<0||minimum>1||!corpus.cases.length
  ||corpus.cases.some(c=>!c.availabilityEvidence)||!candidate
  ||candidate.attempts!==expected||candidate.observedAvailableAttempts!==expected
  ||!Number.isInteger(candidate.completeMeasured)||candidate.completeMeasured<0||candidate.completeMeasured>expected)
  throw new Error('invalid_coverage_gate');
 const rate=candidate.completeMeasured/expected;
 return {passed:rate>=minimum,minimum,rate,complete:candidate.completeMeasured,attempts:expected};
}

// Line-only sources have their own denominator; they cannot inflate measured
// word coverage. Every scheduled attempt must retain the exact Spotify binding.
export function lineTimingGate(report,corpus,minimum) {
 const expected=corpus.cases.length*report.runs,rows=report.results?.filter(r=>r.mode==='candidate');
 if(!Number.isFinite(minimum)||minimum<0||minimum>1||!expected||!rows||rows.length!==expected
  ||corpus.cases.some(c=>!c.lineTimingEvidence||!c.request.recording)
  ||rows.some(r=>!corpus.cases.some(c=>c.caseID===r.caseID))
  ||new Set(rows.map(r=>r.caseID+':'+r.run)).size!==expected)throw new Error('invalid_line_timing_gate');
 const complete=rows.filter(r=>r.status===200&&r.summary?.recordingVerified&&r.summary?.synchronizationEligible&&r.summary?.lineTimed).length;
 return {kind:'source-bound-line-timing',passed:complete/expected>=minimum,minimum,rate:complete/expected,complete,attempts:expected};
}

export function selectCatalogCases(corpus,ids) {
 if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!corpus.cases.some(row=>row.caseID===id)))
  throw new Error('invalid_case_selection');
 return {...corpus,cases:corpus.cases.filter(row=>ids.includes(row.caseID)),
  limitations:[...corpus.limitations,`Explicit subset: ${ids.length} of ${corpus.cases.length} maintained cases; not a whole-corpus result.`]};
}

const outcomeKey=(status,summary)=>status!==200||!summary?`HTTP ${status}`
 :JSON.stringify([summary.source,summary.rows,summary.cues,summary.lineTimed,summary.completeMeasured,summary.coverage.covered]);
// --record DIR saves each case's redacted provider traffic as DIR/<caseID>.json.gz;
// --replay DIR answers every provider request from those recordings, offline.
// Both run each case in a fresh process (scripts/lib/service-worker.mjs).
export function cassetteExecutor({record,replay,latency,roots,onlyProvider}) {
 const dir=resolve(record??replay),worker=fileURLToPath(new URL('./lib/service-worker.mjs',import.meta.url));
 const head=execFileSync('git',['-C',roots.at(-1)[1],'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 return async({row,mode,body,res})=>{
  const file=join(dir,`${row.caseID}.json.gz`),root=roots.find(([id])=>id===mode.id)[1];
  const {inFreshProcess}=await import('./lib/fresh-process.mjs');
  const {calibrateCandidates,recordedFailures}=await import('./lib/provider-traffic.mjs');
  if(record) {
   const out=await inFreshProcess(worker,{mode:'record',root,body,request:row.request,caseID:row.caseID,head,onlyProvider});
   Object.assign(res,{statusCode:out.status,body:out.body});
   if(!out.cassettes)return {summary:out.summary,traffic:{recorded:false,error:out.cassetteError}};
   // Keep the cassette only once a redacted replay reproduces this live result.
   const live=outcomeKey(out.status,out.summary);
   const {cassette:kept,...replay}=await calibrateCandidates(out.cassettes,{liveDigests:out.digests,replay:async(cassette,latency)=>{
    const again=await inFreshProcess(worker,{mode:'replay',root,body,request:row.request,cassette,latency,onlyProvider});
    const key=outcomeKey(again.status,again.summary);
    return {same:key===live,misses:again.misses,digests:again.digests,difference:key===live?null:`${key} vs live ${live}`};
   }});
   kept.replay=replay;
   await mkdir(dir,{recursive:true});
   await writeFile(file,gzipSync(JSON.stringify(kept)+'\n',{level:9}));
   const providerFailures=recordedFailures(kept);
   return {summary:out.summary,traffic:{recorded:true,interactions:kept.interactions.length,...replay,...(providerFailures.length?{providerFailures}:{})}};
  }
  let cassette;
  try{cassette=JSON.parse(gunzipSync(await readFile(file)).toString('utf8'));}
  catch{Object.assign(res,{statusCode:599,body:null});return {traffic:{replayed:false,error:'no_cassette'}};}
  // Recording kept the first latency (instant, then recorded) whose replay
  // reproduced the live result; only that one is proven, so it is the default.
  const replayLatency=latency??cassette.replay?.latency??'recorded';
  const out=await inFreshProcess(worker,{mode:'replay',root,body,request:row.request,cassette,latency:replayLatency,onlyProvider});
  // A request the recording lacks was answered as a network failure, which can
  // change selection: the result does not count, and the run fails.
  if(out.misses.length){Object.assign(res,{statusCode:598,body:null});return {traffic:{replayed:false,latency:replayLatency,error:'cassette_miss',misses:out.misses.length,missed:out.misses.slice(0,5)}};}
  Object.assign(res,{statusCode:out.status,body:out.body});
  return {summary:out.summary,traffic:{replayed:true,latency:replayLatency,misses:0}};
 };
}

async function main(){
 const {values}=parseArgs({options:{record:{type:'string'},replay:{type:'string'},latency:{type:'string'},corpus:{type:'string',default:'docs/research/measured-discovery-corpus.json'},'baseline-root':{type:'string'},out:{type:'string'},runs:{type:'string',default:'1'},concurrency:{type:'string',default:'1'},'minimum-available-rate':{type:'string'},'minimum-line-timed-rate':{type:'string'},'case-ids':{type:'string'},'only-provider':{type:'string'}}});
 if(values['only-provider']&&(values['minimum-available-rate']!==undefined||values['minimum-line-timed-rate']!==undefined))throw new Error('diagnostic_is_not_combined_coverage_acceptance');
 if(values['minimum-available-rate']!==undefined&&values['minimum-line-timed-rate']!==undefined)throw new Error('ambiguous_coverage_gate');
 const original=JSON.parse(await readFile(values.corpus,'utf8')),corpus=values['case-ids']?selectCatalogCases(original,values['case-ids'].split(',')):original,modes=[];
 const roots=[...(values['baseline-root']?[['baseline',resolve(values['baseline-root'])]]:[]),['candidate',fileURLToPath(new URL('..',import.meta.url))]];
 for(const [id,root] of roots){
  const {createMusicRomanizeService}=await import(pathToFileURL(resolve(root,'api/music-romanize.js')));
  const {getAvailableAPIs}=await import(pathToFileURL(resolve(root,'api/music-apis/index.js')));
  const overrides=values['only-provider']?{getAvailableAPIsFn:diagnosticProviders(getAvailableAPIs,values['only-provider'])}:{};
  modes.push({id,createService:()=>createMusicRomanizeService({redis:null,logger:{info(){},error(){}},...overrides})});
 }
 if(values.record&&values.replay)throw new Error('record_or_replay');
 if(values.record&&(roots.length>1||Number(values.runs)!==1))throw new Error('record_one_run_of_the_candidate_only');
 if(values.latency!==undefined&&!['recorded','instant'].includes(values.latency))throw new Error('invalid_replay_latency');
 const execute=values.record||values.replay?cassetteExecutor({record:values.record,replay:values.replay,latency:values.latency,roots,onlyProvider:values['only-provider']}):null;
 const report=await runCatalogBenchmark({corpus,modes,runs:Number(values.runs),concurrency:Number(values.concurrency),onResult:r=>console.log(JSON.stringify(r)),
  execute,maxConcurrency:values.replay?8:2});
 if(values.replay){report.kind='local-production-service-replayed-provider-benchmark';
  report.replay={dir:values.replay,latency:values.latency??'each recording\'s verified latency',invalid:report.results.filter(r=>r.traffic?.replayed===false).map(r=>({caseID:r.caseID,error:r.traffic.error}))};
  report.limitations.push('Replayed: providers answered from recorded responses with redacted lyric text. It shows what this code selects from those responses, not what providers return today.');}
 // A case recorded while a provider fails replays that failure; name them so they are re-recorded.
 if(values.record)report.recording={dir:values.record,providerFailures:Object.fromEntries(report.results.filter(r=>r.traffic?.providerFailures).map(r=>[r.caseID,r.traffic.providerFailures]))};
 if(values['only-provider']){
  report.kind='local-isolated-provider-discovery-diagnostic';report.provider=values['only-provider'];
  report.limitations.push('Isolated provider discovery uses ordinary admission and provider deadlines, but bypasses the combined source schedule. A positive establishes admitted source availability, not combined pipeline or phone success.');
 }
 if(values['minimum-available-rate']!==undefined)report.acceptance=coverageGate(report,corpus,Number(values['minimum-available-rate']));
 if(values['minimum-line-timed-rate']!==undefined)report.acceptance=lineTimingGate(report,corpus,Number(values['minimum-line-timed-rate']));
 // A gate over replays that did not run as recorded measures nothing.
 if(report.acceptance&&report.replay?.invalid.length)report.acceptance={...report.acceptance,passed:false,invalidReplays:report.replay.invalid.length};
 if(values.out)await writeFile(values.out,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({aggregate:report.aggregate,observedAvailable:report.observedAvailableCaseIDs.length,acceptance:report.acceptance,
  ...(report.recording?{recordedProviderFailures:report.recording.providerFailures}:{}),...(report.replay?{invalidReplays:report.replay.invalid}:{})}));
 if(report.acceptance&&!report.acceptance.passed||report.replay?.invalid.length)process.exitCode=1;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
