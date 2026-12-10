// One acquisition in a fresh process. Provider modules keep in-process caches
// (artist aliases, identities), so a second acquisition in the same process
// takes a shorter path than production's first one. Recording and replaying a
// corpus case each start here instead.
//   node acquisition-worker.mjs <job.json> <result.json>
// job: {mode:'record', request, caseID, head} | {mode:'replay', request, cassette, latency, cache?}
// cache 'read-only': diagnose-song's read-only production cache over a store
// holding only the MusicBrainz gate key, which production writes without expiry.
import {readFile,writeFile} from 'node:fs/promises';
import {installProviderHooks} from './provider-hooks.mjs';
installProviderHooks();
const [jobPath,resultPath]=process.argv.slice(2);
const job=JSON.parse(await readFile(jobPath,'utf8'));
const traffic=await import('./provider-traffic.mjs');
const songs=await import('./reported-songs.mjs');
// Backend modules read MusicKit credentials when they load; set the replay stand-in first.
if(job.mode==='replay')songs.ensureAppleCatalogForReplay();
const {acquire,acquisitionReport,readOnlyCache}=await import('./song-diagnosis.mjs');
const {trackContentDigests}=await import('./content-digests.mjs');
const recording=songs.recordingOf(job.request);
const digests=trackContentDigests(job.mode==='replay'?job.cassette.contentDigests??null:null);
let result;
if(job.mode==='record') {
 traffic.routeProviderTraffic();
 const recorder=new traffic.TrafficRecorder();
 const live=await acquire(recording,{traffic:recorder,redis:null,refresh:true});
 await recorder.settle?.();
 live.trafficEntries=recorder.entries;
 const report=acquisitionReport(live,recording);
 const {redactor}=await import('./lyric-redaction.mjs');
 // Each redaction draws a fresh key; the caller keeps the first faithful one.
 const cassettes=Array.from({length:traffic.REDACTION_KEYS},()=>traffic.cassetteFromRecording(recorder,{caseID:job.caseID,request:job.request,redact:redactor,backendCommit:job.head}));
 result={report,facts:songs.outcomeFacts(report),cassettes,digests:digests.log};
} else if(job.mode==='replay') {
 traffic.routeProviderTraffic({offline:true});
 const player=new traffic.CassettePlayer(job.cassette,{latency:job.latency});
 const redis=job.cache==='read-only'?readOnlyCache(async key=>key==='lyrics:musicbrainz:request-gate'?'1':null):null;
 const replayed=await acquire(recording,{traffic:player,redis,refresh:true});
 replayed.trafficEntries=player.entries;
 const report=acquisitionReport(replayed,recording);
 result={report,facts:songs.outcomeFacts(report),misses:player.misses,digests:digests.log};
} else throw new Error(`unknown worker mode ${job.mode}`);
await writeFile(resultPath,JSON.stringify(result));
process.exit(0);
