// One music-romanize request in a fresh process, recorded or replayed, for
// benchmark-catalog-word-timing.mjs --record/--replay. Provider modules keep
// in-process caches, so a case recorded after another would replay
// differently on its own; a fresh process per case keeps each cassette whole.
//   node service-worker.mjs <job.json> <result.json>
// job: {mode:'record'|'replay', root, body, request, caseID, head, onlyProvider?, cassette?, latency?}
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {installProviderHooks} from './provider-hooks.mjs';
installProviderHooks();
const [jobPath,resultPath]=process.argv.slice(2);
const job=JSON.parse(await readFile(jobPath,'utf8'));
const traffic=await import('./provider-traffic.mjs');
if(job.mode==='replay') {
 // Replay takes the catalog path the recording took.
 if(job.cassette.appleMusicAPI===false)for(const name of ['APPLE_MUSIC_TEAM_ID','APPLE_MUSIC_KEY_ID','APPLE_MUSIC_PRIVATE_KEY'])delete process.env[name];
 else (await import('./reported-songs.mjs')).ensureAppleCatalogForReplay();
}
traffic.routeProviderTraffic({offline:job.mode==='replay'});
const {trackContentDigests}=await import('./content-digests.mjs');
const digests=trackContentDigests(job.mode==='replay'?job.cassette.contentDigests??null:null);
const root=pathToFileURL(resolve(job.root)+'/');
const {createMusicRomanizeService}=await import(new URL('api/music-romanize.js',root).href);
const {getAvailableAPIs}=await import(new URL('api/music-apis/index.js',root).href);
const {diagnosticProviders,summarizeResponse}=await import('../benchmark-catalog-word-timing.mjs');
const overrides=job.onlyProvider?{getAvailableAPIsFn:diagnosticProviders(getAvailableAPIs,job.onlyProvider)}:{};
const service=createMusicRomanizeService({redis:null,logger:{info(){},error(){}},...overrides});
const route=job.mode==='record'?new traffic.TrafficRecorder():new traffic.CassettePlayer(job.cassette,{latency:job.latency});
const res={statusCode:200,setHeader(){},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
try{await traffic.withTraffic(route,()=>service({method:'POST',body:job.body},res));}catch{res.statusCode=502;}
// Summarize here: the summary re-derives content digests, which replay maps.
let summary=null;
try{if(res.statusCode===200)summary=summarizeResponse(res.body,job.request);}catch{}
const result={status:res.statusCode,body:res.body,summary,digests:digests.log};
if(job.mode==='record') {
 await route.settle();
 const {redactor}=await import('./lyric-redaction.mjs');
 try {
  // Each redaction draws a fresh key; the caller keeps the first faithful one.
  result.cassettes=Array.from({length:traffic.REDACTION_KEYS},()=>({...traffic.cassetteFromRecording(route,{caseID:job.caseID,request:job.request,redact:redactor,backendCommit:job.head}),
   appleMusicAPI:Boolean(process.env.APPLE_MUSIC_PRIVATE_KEY)}));
 }catch(error){result.cassetteError=error.message;}
}else result.misses=route.misses;
await writeFile(resultPath,JSON.stringify(result));
process.exit(0);
