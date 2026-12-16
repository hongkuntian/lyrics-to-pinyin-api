// Every song the owner reports becomes a permanent case: the exact request the
// app sent, what the owner saw, the expected result, and a redacted recording
// of every provider response, so the case replays without the network.
// A report is recorded first at the deployed, failing commit (--failing). Its
// failingCassette and failingCommit outlive every later re-record, and
// fixCommit names the commit that fixed it, so a retrospective can replay the
// failure at the fix's parent and at the fix.
// Recording and replay run in fresh worker processes; this module itself
// needs no hooks.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {dirname,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';
import {generateKeyPairSync} from 'node:crypto';
import {calibrateCandidates,cassetteRequestDigest,recordedFailures} from './provider-traffic.mjs';
import {inFreshProcess} from './fresh-process.mjs';

export const ROOT=fileURLToPath(new URL('../..',import.meta.url));
export const DEFAULT_CORPUS='docs/research/reported-song-corpus.json';
export const CASSETTE_DIR='tests/fixtures/provider-cassettes';
// A failing recording has its own path, so re-recording the case never overwrites it.
export const FAILING_DIR=`${CASSETTE_DIR}/failing`;
const EXPECTED_OUTCOMES=['word-timed','line-timed','readable','none'];

// Production signs Apple Music API requests with MusicKit credentials. A replay
// must take the same path; the token never reaches a cassette, so an ephemeral
// key stands in when no credentials are configured. Call before any lookup.
export function ensureAppleCatalogForReplay(env=process.env) {
 if(env.APPLE_MUSIC_PRIVATE_KEY)return false;
 const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
 Object.assign(env,{APPLE_MUSIC_TEAM_ID:'REPLAYTEAM',APPLE_MUSIC_KEY_ID:'REPLAYKEY',APPLE_MUSIC_PRIVATE_KEY:privateKey.export({type:'pkcs8',format:'pem'})});
 return true;
}
export async function loadCorpus(path=DEFAULT_CORPUS) {
 return JSON.parse(await readFile(resolve(ROOT,path),'utf8'));
}
export async function readCassette(path) {
 const bytes=await readFile(resolve(ROOT,path));
 return JSON.parse((path.endsWith('.gz')?gunzipSync(bytes):bytes).toString('utf8'));
}
async function writeCassette(path,cassette) {
 await mkdir(dirname(resolve(ROOT,path)),{recursive:true});
 const text=JSON.stringify(cassette)+'\n';
 await writeFile(resolve(ROOT,path),path.endsWith('.gz')?gzipSync(text,{level:9}):text);
}
export const recordingOf=request=>request.recording??request;
export const platformOf=request=>request.recording?'spotify':'apple';
export function caseIDFor(recording) {
 // Spotify's Default mode (App Remote) observes less than the Web API, so it is its own route.
 return recording.version===3?`spotify-${recording.item_id}${recording.metadata?.observation==='app_remote'?'-app-remote':''}`:recording.catalog_id?`apple-${recording.catalog_id}-${recording.storefront??'us'}`:null;
}
export function catalogURLFor(recording) {
 return recording.version===3?`https://open.spotify.com/track/${recording.item_id}`
  :recording.catalog_id?`https://music.apple.com/${recording.storefront??'us'}/song/${recording.catalog_id}`:null;
}

// The outcome facts a case can assert, from describeResponse().
export function outcomeFacts(report) {
 const o=report?.outcome;
 if(!o)return {outcome:'none',source:null,rows:0,language:null};
 return {outcome:o.measuredWords?.complete?'word-timed':o.lineTimed?'line-timed':o.rows>0?'readable':'none',
  source:o.timing?.source??`${String(o.provider??'').toLowerCase().replace(/api$/,'').replace(/^lrc$/,'lrclib').replace(/^qqmusic$/,'qq')}:${o.songID}`,
  rows:o.rows,timedRows:o.timedRows,wordCues:o.wordCues,scriptFit:o.scriptFit??null,
  // The app takes the reading dialect from song.language.
  language:o.language??o.languageAnalysis?.pronunciation_language??null,
  // The Spotify Default-player dialect estimate (metadata.language_details.provider_dialect).
  dialect:o.dialect??null};
}
const RANK={'none':0,'readable':1,'line-timed':2,'word-timed':3};
export function checkExpectation(expect,facts) {
 const problems=[];
 if(RANK[facts.outcome]<RANK[expect.outcome])problems.push(`expected ${expect.outcome}, got ${facts.outcome}`);
 if(expect.outcome==='none'&&facts.outcome!=='none')problems.push(`expected no lyrics, got ${facts.outcome}`);
 if(expect.source&&!(facts.source===expect.source||facts.source?.startsWith(expect.source+':')))problems.push(`expected source ${expect.source}, got ${facts.source}`);
 if(expect.notSource&&(facts.source===expect.notSource||facts.source?.startsWith(expect.notSource+':')))problems.push(`expected any source but ${expect.notSource}`);
 if(expect.language&&facts.language!==expect.language)problems.push(`expected language ${expect.language}, got ${facts.language}`);
 if(expect.dialect&&facts.dialect!==expect.dialect)problems.push(`expected provider dialect ${expect.dialect}, got ${facts.dialect}`);
 if(expect.minRows&&facts.rows<expect.minRows)problems.push(`expected at least ${expect.minRows} rows, got ${facts.rows}`);
 // A ceiling catches credit, notice or cue rows left among the lyrics.
 if(expect.maxRows&&facts.rows>expect.maxRows)problems.push(`expected at most ${expect.maxRows} rows, got ${facts.rows}`);
 // Not a romanized or Latin fallback sheet (lyricScriptFit -1) for a song in another script.
 if(expect.nativeScript&&facts.scriptFit===-1)problems.push('expected lyrics in the song\'s own script, got a romanized (Latin) fallback sheet');
 return {met:!problems.length,problems};
}
const comparable=facts=>JSON.stringify([facts.outcome,facts.source,facts.rows,facts.timedRows,facts.wordCues,facts.language,facts.dialect??null]);

const WORKER=fileURLToPath(new URL('./acquisition-worker.mjs',import.meta.url));

// Replay one case through the production path, in a fresh process. No network.
export async function replayCase(row,{latency,cache}={}) {
 const cassette=await readCassette(row.cassette);
 if(cassette.requestDigest!==cassetteRequestDigest(row.request))throw new Error(`${row.caseID}: cassette was recorded for a different request`);
 const {report,facts,misses}=await inFreshProcess(WORKER,{mode:'replay',request:row.request,cassette,latency:latency??row.replay?.latency??'recorded',cache});
 return {report,facts,misses,...checkExpectation(row.expect,facts)};
}

// Record a live acquisition for the corpus: no production cache, so replay
// takes the same path; then prove the redacted replay reproduces it.
export async function recordCase({caseID,request,head}) {
 if(!process.env.APPLE_MUSIC_PRIVATE_KEY)throw new Error('recording needs MusicKit credentials (production signs Apple Music API requests); see --env-file');
 const {cassettes,report:liveReport,facts:liveFacts,digests:liveDigests}=await inFreshProcess(WORKER,{mode:'record',request,caseID,head});
 const {cassette,...replay}=await calibrateCandidates(cassettes,{liveDigests,replay:async(candidate,latency)=>{
  const {facts,misses,digests}=await inFreshProcess(WORKER,{mode:'replay',request,cassette:candidate,latency});
  const same=comparable(facts)===comparable(liveFacts);
  return {same,misses,digests,difference:same?null:`${comparable(facts)} vs live ${comparable(liveFacts)}`};
 }});
 return {cassette,liveReport,liveFacts,replay};
}

const LIVE_RESULT='live result on ';
const FAILURE_FIELDS=['failingCassette','failingCommit','fixCommit'];
const SHA=/^[0-9a-f]{40}$/;
// A case ID names its cassette files, so it is one plain path component.
const CASE_ID=/^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const failingCassetteFor=caseID=>`${FAILING_DIR}/${caseID}.json.gz`;

// What is wrong with a case's failure fields; [] when nothing is.
export async function caseProblems(row,{read=readCassette}={}) {
 const problems=[];
 for(const field of ['failingCommit','fixCommit'])if(row[field]!==undefined&&!SHA.test(row[field]))problems.push(`${field} must be a full 40-character commit SHA`);
 if(Boolean(row.failingCassette)!==Boolean(row.failingCommit))problems.push('failingCassette and failingCommit are recorded together');
 if(row.fixCommit&&row.open)problems.push('a case with a fixCommit is no longer open');
 if(row.fixCommit&&row.fixCommit===row.failingCommit)problems.push('fixCommit is the failing commit');
 if(!row.failingCassette)return problems;
 if(row.failingCassette!==failingCassetteFor(row.caseID))problems.push(`failingCassette must be ${failingCassetteFor(row.caseID)}, where a re-record never writes`);
 let cassette;
 try{cassette=await read(row.failingCassette);}catch(error){problems.push(`failingCassette ${row.failingCassette} cannot be read (${error.code??error.message})`);return problems;}
 if(cassette.caseID!==row.caseID)problems.push(`failingCassette was recorded for ${cassette.caseID}`);
 if(cassette.backendCommit!==row.failingCommit)problems.push(`failingCassette was recorded at ${String(cassette.backendCommit).slice(0,8)}, not at failingCommit`);
 if(cassette.requestDigest!==cassetteRequestDigest(row.request))problems.push('failingCassette was recorded for a different request');
 return problems;
}

// --add-case --failing records the production code deployed when the report is
// recorded: this checkout must be that clean commit.
export function deployedRefusal({head,dirty,deployed}) {
 if(!deployed?.sha)return `the deployed production commit is unknown (${deployed?.error??'no deployment found'})`;
 if(!head||head!==deployed.sha)return `local HEAD ${head?.slice(0,8)??'unknown'} is not the deployed production commit ${deployed.sha.slice(0,8)}; record from a clean checkout of ${deployed.sha.slice(0,8)}`;
 if(dirty)return 'the checkout has tracked changes; the failing recording must run the deployed code (to redo an uncommitted recording, restore the corpus with git restore --staged --worktree first)';
 return null;
}
// A case takes a failing recording while it is new, or open and recorded
// before failing recordings existed. A committed failing recording is never
// replaced; an uncommitted one is redone by restoring the corpus first.
export function failingCaseRefusal(old) {
 if(!old)return null;
 const newCase=`a new report on this recording is a new case: pass --case-id ${old.caseID}-<report date>`;
 if(old.fixCommit)return `${old.caseID} was fixed in ${old.fixCommit.slice(0,8)}; ${newCase}`;
 if(old.failingCassette)return `${old.caseID} keeps its failing recording from ${String(old.failingCommit).slice(0,8)}; once the fix is on main, name it with --fix-commit, or ${newCase}`;
 if(!old.open)return `${old.caseID} meets its expectation and has no failing recording; ${newCase}`;
 return null;
}

const gitIn=root=>(...args)=>{try{return execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();}catch{return null;}};
// diagnose-song --fix-commit: name the published commit that fixed a case.
// Run it once the fix is on main; a commit that is not published yet can still change.
// It checks that the commit can be the fix, not that it is: the caller names it.
export async function recordFixCommit({caseID,commit,corpusPath=DEFAULT_CORPUS,git=gitIn(ROOT),publishedRef='origin/main'}) {
 const refuse=reason=>({recorded:false,caseID,reason});
 if(!caseID)return refuse('--fix-commit needs --case-id <caseID>');
 const corpus=await loadCorpus(corpusPath);
 const row=corpus.cases.find(c=>c.caseID===caseID);
 if(!row)return refuse(`no case ${caseID} in ${corpusPath}`);
 const sha=git('rev-parse','--verify','--quiet',`${commit}^{commit}`);
 if(!sha)return refuse(`${commit} is not a commit in this checkout`);
 if(row.open)return refuse(`${caseID} is still open; the fix's own commit removes "open"`);
 if(git('merge-base','--is-ancestor',sha,publishedRef)===null)return refuse(`${sha.slice(0,8)} is not on ${publishedRef}; record the fix once it is published (fetch first)`);
 if(row.failingCommit&&(sha===row.failingCommit||git('merge-base','--is-ancestor',row.failingCommit,sha)===null))
  return refuse(`${sha.slice(0,8)} does not come after the failing commit ${row.failingCommit.slice(0,8)}`);
 if(row.fixCommit&&row.fixCommit!==sha)return refuse(`${caseID} already names its fix ${row.fixCommit.slice(0,8)}; a new report on this recording is a new case`);
 const change=row.fixCommit?'unchanged':'recorded';
 row.fixCommit=sha;
 await writeFile(resolve(ROOT,corpusPath),JSON.stringify(corpus,null,1)+'\n');
 return {recorded:true,caseID,fixCommit:sha,change,corpus:corpusPath};
}
export async function upsertCase({corpusPath=DEFAULT_CORPUS,row}) {
 const corpus=await loadCorpus(corpusPath);
 const at=corpus.cases.findIndex(c=>c.caseID===row.caseID);
 // A re-recorded case replaces its row. A hand-written note carries over, and
 // so does an open case's hand-written reason while the case stays open; a
 // generated "live result on" reason is replaced by the new one. The failing
 // recording and the fix commit carry over unless the row brings its own.
 const old=at>=0?corpus.cases[at]:null;
 const writtenOpen=old?.open&&!old.open.startsWith(LIVE_RESULT);
 const kept={...(old?.note&&!row.note?{note:old.note}:{}),...(writtenOpen&&row.open?{open:old.open}:{}),
  ...Object.fromEntries(FAILURE_FIELDS.filter(field=>old?.[field]&&!row[field]).map(field=>[field,old[field]]))};
 if(old)corpus.cases[at]={...row,...kept};else corpus.cases.push(row);
 await writeFile(resolve(ROOT,corpusPath),JSON.stringify(corpus,null,1)+'\n');
 return at>=0?'updated':'added';
}

const rowCount=(value,flag)=>{
 if(!/^[1-9]\d*$/.test(value))throw new Error(`${flag} must be a positive whole number`);
 return Number(value);
};
export function expectationFrom(options,liveFacts) {
 if(options.expect&&!EXPECTED_OUTCOMES.includes(options.expect))throw new Error(`--expect must be one of ${EXPECTED_OUTCOMES.join(', ')}`);
 return {outcome:options.expect??liveFacts.outcome,
  ...(options['expect-source']?{source:options['expect-source']}:!options.expect&&liveFacts.outcome!=='none'?{source:liveFacts.source}:{}),
  ...(options['expect-not-source']?{notSource:options['expect-not-source']}:{}),
  ...(options['expect-language']?{language:options['expect-language']}:{}),
  ...(options['expect-dialect']?{dialect:options['expect-dialect']}:{}),
  ...(options['expect-rows']?{minRows:Number(options['expect-rows'])}:{}),
  ...(options['expect-max-rows']?{maxRows:rowCount(options['expect-max-rows'],'--expect-max-rows')}:{}),
  ...(options['expect-native-script']?{nativeScript:true}:{})};
}

// A live result that misses the expectation opens the case. Only the fix's
// commit closes one: a failing recording that happens to meet the expectation
// (an intermittent fault) keeps the open reason the case already had.
export function openFor(live,old,day=new Date().toISOString().slice(0,10)) {
 if(!live.met)return {open:`${LIVE_RESULT}${day}: ${live.problems.join('; ')}`};
 return old?.open?{open:old.open}:{};
}

// diagnose-song --add-case [--failing]. The caller has checked that a failing
// recording runs on the clean, deployed commit (deployedRefusal).
export async function addReportedSong({recording,options,head}) {
 if(!options.report)throw new Error('--add-case needs --report "<what the owner saw>"');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(options['reported-on']??''))throw new Error('--add-case needs --reported-on YYYY-MM-DD');
 const caseID=options['case-id']??caseIDFor(recording);
 if(!caseID)throw new Error('a corpus case needs an Apple Music or Spotify recording');
 if(!CASE_ID.test(caseID))throw new Error(`case ID ${caseID} must be letters, digits, ".", "_" and "-" only`);
 const corpusPath=options.corpus??DEFAULT_CORPUS,failing=Boolean(options.failing);
 const old=failing?(await loadCorpus(corpusPath)).cases.find(c=>c.caseID===caseID):null;
 const refusal=failing?failingCaseRefusal(old):null;
 if(refusal)throw new Error(refusal);
 const request=recording.version===3?{recording}:recording;
 const recorded=await recordCase({caseID,request,head});
 const expect=expectationFrom(options,recorded.liveFacts);
 const cassettePath=failing?failingCassetteFor(caseID):`${CASSETTE_DIR}/${caseID}.json.gz`;
 // The recording carries its verified replay and live result, so a failing
 // recording still replays as verified after the row describes a later one.
 recorded.cassette.replay={...recorded.replay,live:recorded.liveFacts};
 await writeCassette(cassettePath,recorded.cassette);
 const live=checkExpectation(expect,recorded.liveFacts);
 const providerFailures=recordedFailures(recorded.cassette);
 const row={caseID,platform:platformOf(request),catalogURL:catalogURLFor(recording),
  report:{date:options['reported-on'],summary:options.report},request,expect,
  ...openFor(live,old),
  cassette:cassettePath,...(failing?{failingCassette:cassettePath,failingCommit:head}:{}),
  replay:{recordedAt:recorded.cassette.recordedAt,backendCommit:head,latency:recorded.replay.latency,faithful:recorded.replay.faithful,
   ...(recorded.replay.divergence?{divergence:recorded.replay.divergence}:{}),...(providerFailures.length?{providerFailures}:{})}};
 const change=await upsertCase({corpusPath,row});
 return {caseID,change,corpus:corpusPath,cassette:cassettePath,...(failing?{failingCommit:head}:{}),interactions:recorded.cassette.interactions.length,
  latency:recorded.replay.latency,faithful:recorded.replay.faithful,divergence:recorded.replay.divergence,providerFailures,expect,expectationMet:live.met,liveFacts:recorded.liveFacts};
}
export const relativeToRoot=path=>relative(ROOT,resolve(path));
