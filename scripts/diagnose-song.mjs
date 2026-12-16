#!/usr/bin/env node
// What did every lyric source return for this song, why was each candidate
// taken or rejected, and what does the app get? Read-only unless --refresh.
//
//   node scripts/diagnose-song.mjs <Apple Music or Spotify link | ID> [options]
//   node scripts/diagnose-song.mjs --title T --artist A --duration SECONDS [--album B]
//
// Options:
//   --storefront xx            Apple storefront (default: from the link, else us)
//   --account-storefront xx    the listener's account storefront (default: storefront)
//   --observation web_api|app_remote   Spotify metadata the app observed (default web_api)
//   --isrc CODE                Spotify ISRC when the app's Web API observation had one
//   --request FILE             the exact request JSON (an app request, or a corpus row's "request")
//   --json                     machine-readable report
//   --no-cache                 skip production library and cache reads
//   --env-file PATH            production env (default ~/.config/lyrica/credentials/backend-canonical-env.json)
//   --replay CASSETTE          diagnose from a recorded cassette, no network
//     [--latency recorded|instant]  default: the latency the recording was verified under
//   --refresh                  WRITE: the app's explicit reload of this song in production (bug route step 6).
//                              It writes what a reload writes: the song's library entry (for Apple Music, also
//                              the recording head its other storefronts read), its response and verified-context
//                              cache entries, and the shared artist caches the lookup touches. Refuses unless
//                              local HEAD is the clean, deployed production commit.
//   --add-case                 record this song as a reported-song corpus case with a cassette
//     --report TEXT --reported-on YYYY-MM-DD --expect word-timed|line-timed|readable|none
//     [--expect-source provider:id] [--expect-not-source provider:id] [--expect-language yue]
//     [--expect-dialect yue]
//     [--expect-rows N] [--expect-max-rows N] [--expect-native-script] [--case-id ID] [--corpus PATH]
//     [--failing]              a new report, before any fix: record at the deployed production commit
//                              (refuses unless local HEAD is that clean commit) and keep the recording
//                              as the case's failingCassette and failingCommit; refuses a fixed or closed
//                              case, or one that has a failing recording (redo an uncommitted one after
//                              git restore --staged --worktree of the corpus)
//   --fix-commit SHA --case-id ID   once the fix is on origin/main, name it as the case's fixCommit
import {installProviderHooks} from './lib/provider-hooks.mjs';
installProviderHooks();
import {parseArgs} from 'node:util';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT=fileURLToPath(new URL('..',import.meta.url));
const {values,positionals}=parseArgs({allowPositionals:true,options:{
 storefront:{type:'string'},'account-storefront':{type:'string'},request:{type:'string'},service:{type:'string'},observation:{type:'string'},isrc:{type:'string'},
 title:{type:'string'},artist:{type:'string'},album:{type:'string'},duration:{type:'string'},
 json:{type:'boolean'},'no-cache':{type:'boolean'},'env-file':{type:'string'},replay:{type:'string'},latency:{type:'string'},
 refresh:{type:'boolean'},'add-case':{type:'boolean'},report:{type:'string'},'reported-on':{type:'string'},expect:{type:'string'},
 'expect-source':{type:'string'},'expect-not-source':{type:'string'},'expect-language':{type:'string'},'expect-dialect':{type:'string'},'expect-rows':{type:'string'},'expect-max-rows':{type:'string'},'expect-native-script':{type:'boolean'},'case-id':{type:'string'},corpus:{type:'string'},failing:{type:'boolean'},'fix-commit':{type:'string'},help:{type:'boolean',short:'h'}}});
if(values.help||(!positionals.length&&!values.title&&!values.replay&&!values.request&&!values['fix-commit'])) {
 console.log((await readFile(fileURLToPath(import.meta.url),'utf8')).split('\n').slice(1).join('\n').split(/\n(?!\/\/)/)[0].split('\n').map(l=>l.replace(/^\/\/ ?/,'')).join('\n'));
 process.exit(values.help?0:2);
}

async function loadEnv(path) {
 const env={};
 const files=path?[path]:[join(homedir(),'.config/lyrica/credentials/backend-canonical-env.json'),join(homedir(),'.config/lyrica/credentials/apple-music/server.env')];
 for(const file of files) {
  let text;try{text=await readFile(file,'utf8');}catch{if(path)throw new Error(`cannot read ${file}`);continue;}
  if(file.endsWith('.json'))Object.assign(env,JSON.parse(text));
  else for(const line of text.split('\n')){const m=/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);if(m)env[m[1]]=m[2].replace(/^(['"])(.*)\1$/,'$2');}
 }
 return env;
}
const git=(...args)=>{try{return execFileSync('git',['-C',ROOT,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();}catch{return null;}};
if(values['fix-commit']) {
 const songs=await import('./lib/reported-songs.mjs');
 const result=await songs.recordFixCommit({caseID:values['case-id'],commit:values['fix-commit'],corpusPath:values.corpus});
 console.log(values.json?JSON.stringify(result,null,1):result.recorded?`${result.caseID}: fixCommit ${result.fixCommit} ${result.change} in ${result.corpus}`:`Fix commit refused: ${result.reason}`);
 process.exit(result.recorded?0:1);
}
async function deployedCommit() {
 const remote=git('remote','get-url','origin')??'';
 const slug=/github\.com[/:]([^/]+\/[^/.]+)/.exec(remote)?.[1];
 if(!slug)return {sha:null,error:'origin is not a GitHub repository'};
 try {
  const api=path=>fetch(`https://api.github.com/repos/${slug}/${path}`,{headers:{Accept:'application/vnd.github+json','User-Agent':'lyrica-diagnose-song'},signal:AbortSignal.timeout(10000)}).then(r=>r.ok?r.json():Promise.reject(new Error(`GitHub HTTP ${r.status}`)));
  const deployments=await api(`deployments?${new URLSearchParams({environment:'Production – lyrics-to-pinyin-api',per_page:'10'})}`);
  for(const deployment of deployments) {
   const statuses=await api(`deployments/${deployment.id}/statuses?per_page=5`);
   if(statuses[0]?.state==='success')return {sha:deployment.sha,at:statuses[0].created_at};
  }
  return {sha:null,error:'no successful production deployment listed'};
 }catch(error){return {sha:null,error:error.message};}
}
// A failing recording runs the deployed code; refuse before any provider is asked.
let failingDeployed=null;
if(values.failing) {
 if(!values['add-case']||values.replay){console.error('--failing records a new case: use it with --add-case on a live run');process.exit(2);}
 const {deployedRefusal}=await import('./lib/reported-songs.mjs');
 failingDeployed=await deployedCommit();
 const reason=deployedRefusal({head:git('rev-parse','HEAD'),dirty:Boolean(git('status','--porcelain','--untracked-files=no')),deployed:failingDeployed});
 if(reason){console.error(`Failing recording refused: ${reason}`);process.exit(1);}
}

// A replay needs no credentials; every live run signs Apple Music requests as production does.
const env=values.replay?{}:await loadEnv(values['env-file']);
// Only MusicKit signing reaches process.env (the production path reads it there).
// Database and cache credentials stay explicit so no default client can write.
for(const key of ['APPLE_MUSIC_TEAM_ID','APPLE_MUSIC_KEY_ID','APPLE_MUSIC_PRIVATE_KEY'])if(env[key]&&!process.env[key])process.env[key]=env[key];

// A replay takes the catalog path its recording took. Backend modules read the
// MusicKit credentials when they load, so this runs before they are imported.
let cassette=null,replayRecording=null,replayLatency=null;
if(values.replay) {
 const songs=await import('./lib/reported-songs.mjs');
 cassette=await songs.readCassette(resolve(values.replay));
 // A corpus cassette's request and verified replay latency live in its corpus row.
 const row=cassette.request&&cassette.replay?.latency?null
  :(await songs.loadCorpus(values.corpus).catch(error=>{if(values.corpus)throw error;return {cases:[]};})).cases.find(row=>row.caseID===cassette.caseID);
 replayLatency=row?.replay?.latency??cassette.replay?.latency??null;
 const request=cassette.request??row?.request;
 if(!request)throw new Error(`no request for cassette ${cassette.caseID}; pass --corpus <file> with its row`);
 if(cassette.appleMusicAPI===false)for(const name of ['APPLE_MUSIC_TEAM_ID','APPLE_MUSIC_KEY_ID','APPLE_MUSIC_PRIVATE_KEY'])delete process.env[name];
 else songs.ensureAppleCatalogForReplay();
 (await import('./lib/content-digests.mjs')).trackContentDigests(cassette.contentDigests??null);
 replayRecording=songs.recordingOf(request);
}

const identity=await import('./lib/recording-identity.mjs');
const diagnosis=await import('./lib/song-diagnosis.mjs');
const traffic=await import('./lib/provider-traffic.mjs');
const render=await import('./lib/diagnosis-render.mjs');

let resolved;
if(values.replay) {
 resolved={recording:replayRecording,evidence:{source:`cassette ${values.replay} (recorded ${cassette.recordedAt}; replayed at ${values.latency??replayLatency??'recorded'} latency)`}};
}else if(values.request) {
 // An exact request (a corpus row's, or one copied from the app) is the route itself.
 const value=JSON.parse(await readFile(resolve(values.request),'utf8'));
 const request=value.request??value;
 resolved={recording:request.recording??request,evidence:{source:`request file ${values.request}`,route:'the request file, exactly'}};
}else if(values.title) {
 resolved=identity.manualRecording({title:values.title,artist:values.artist,album:values.album,duration:Number(values.duration)});
}else {
 const parsed=identity.parseSongInput(positionals[0],{service:values.service,storefront:values.storefront});
 resolved=await identity.resolveRecording(parsed,{observation:values.observation,isrc:values.isrc,accountStorefront:values['account-storefront']??values.storefront??parsed.storefront});
}
let recording=resolved.recording;
const head=git('rev-parse','HEAD'),dirty=Boolean(git('status','--porcelain','--untracked-files=no'));
// Manual metadata has no library pointer; replay and --no-cache read nothing from production.
const productionReads=!values.replay&&!values['no-cache']&&(recording.catalog_id!==undefined||recording.version===3);
const db=productionReads&&env.LYRICA_LIBRARY_DATABASE_URL?await diagnosis.openReadOnlyLibrary(env.LYRICA_LIBRARY_DATABASE_URL).catch(error=>({error})):null;
let stored=[],libraryError=db?.error?.message??null;
if(db&&!db.error) {
 try {
  stored=await diagnosis.findStoredRequests(db,recording);
  // Reproduce the owner's exact route: the request the app last stored, unless
  // the caller named the observation or ISRC explicitly.
  if(!values.request&&!values.observation&&!values.isrc&&!values['account-storefront']) {
   const route=diagnosis.appRoute(stored,recording);
   if(route.source){resolved.evidence={...resolved.evidence,route:route.source};recording=route.recording;}
  }
 }catch(error){libraryError=error.message;}
}

if(values.refresh) {
 await db?.close?.();
 const refresh=await import('./lib/song-refresh.mjs');
 const deployed=await deployedCommit();
 const result=await refresh.refreshProductionEntry(recording,{env,head,dirty,deployed});
 console.log(values.json?JSON.stringify(result,null,1):render.renderRefresh(result));
 process.exit(result.refreshed?0:1);
}

traffic.routeProviderTraffic({offline:Boolean(values.replay)});
// The latency the recording was verified under (instant, else recorded) unless --latency forces one.
const player=cassette?new traffic.CassettePlayer(cassette,{latency:values.latency??replayLatency??'recorded'}):null;
const recorder=player??new traffic.TrafficRecorder();
const redis=productionReads?await diagnosis.readOnlyRedis(env):null;
const [fresh,library,deployed]=await Promise.all([
 diagnosis.acquire(recording,{traffic:recorder,redis,refresh:true}),
 db&&!db.error&&!libraryError?diagnosis.readLibraryState(recording,{db,stored}).catch(error=>({read:false,error:diagnosis.scrubMessage(error.message)}))
  :{read:false,reason:libraryError??(values.replay?'replay':'no library database configured or --no-cache')},
 values.replay?{sha:null}:failingDeployed??deployedCommit()]);
fresh.trafficEntries=recorder.entries;
const report=diagnosis.acquisitionReport(fresh,recording);
// The response cache entry, by the key production derives for this request.
const responseKey=fresh.trace.responseKey;
const responseCache=redis?await diagnosis.readResponseCache(redis,responseKey):{read:false};
// Whether production's own service, with every provider refused, reuses that entry.
const cachedAnswer=responseCache.present?await diagnosis.cachedAnswer(recording,{redis,cached:responseCache.response}).catch(()=>({reused:null,response:null})):null;
if(cachedAnswer)responseCache.reused=cachedAnswer.reused;
// A first lookup (nothing stored) is answered by an acquisition that does not
// refresh, over the same read-only cache, as production's would be; it reaches
// providers only when production's would.
let firstLookup=null;
const ordinary=()=>firstLookup??=diagnosis.acquire(recording,{traffic:new traffic.TrafficRecorder(),redis,refresh:false});
const serving=await diagnosis.forecastServing(recording,{db:db&&!db.error?db:null,library,fresh,ordinary})
 .catch(error=>({serves:'unknown',reason:`the forecast failed (${diagnosis.scrubMessage(error.message)})`}));
await db?.close?.();
const output={version:1,generatedAt:new Date().toISOString(),mode:values.replay?'replay':'live',...(player?{replayLatency:player.latency}:{}),
 backend:{localCommit:head,dirty,deployedCommit:deployed.sha??null,deployedAt:deployed.at??null,deployedError:deployed.error,selectionRevision:diagnosis.SELECTION_REVISION,
  appleCatalog:Boolean(process.env.APPLE_MUSIC_PRIVATE_KEY)},
 recording,identity:resolved.evidence,acquisition:report,
 cache:{library:library.value?{...library,value:undefined}:library,responseCache,redisWritesSuppressed:redis?.writes?.length??0},serving};
if(values['add-case']) {
 const corpus=await import('./lib/reported-songs.mjs');
 output.addedCase=await corpus.addReportedSong({recording,options:values,head});
}
console.log(values.json?JSON.stringify(output,null,1):render.renderDiagnosis(output));
