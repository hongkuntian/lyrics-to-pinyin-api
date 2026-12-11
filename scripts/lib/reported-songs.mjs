// Every song the owner reports becomes a permanent case: the exact request the
// app sent, what the owner saw, the expected result, and a redacted recording
// of every provider response, so the case replays without the network.
// Recording and replay run in fresh worker processes; this module itself
// needs no hooks.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {dirname,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync,gzipSync} from 'node:zlib';
import {generateKeyPairSync} from 'node:crypto';
import {calibrateCandidates,cassetteRequestDigest,recordedFailures} from './provider-traffic.mjs';
import {inFreshProcess} from './fresh-process.mjs';

export const ROOT=fileURLToPath(new URL('../..',import.meta.url));
export const DEFAULT_CORPUS='docs/research/reported-song-corpus.json';
export const CASSETTE_DIR='tests/fixtures/provider-cassettes';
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
export async function upsertCase({corpusPath=DEFAULT_CORPUS,row}) {
 const corpus=await loadCorpus(corpusPath);
 const at=corpus.cases.findIndex(c=>c.caseID===row.caseID);
 // A re-recorded case replaces its row. A hand-written note carries over, and
 // so does an open case's hand-written reason while the case stays open; a
 // generated "live result on" reason is replaced by the new one.
 const old=at>=0?corpus.cases[at]:null;
 const writtenOpen=old?.open&&!old.open.startsWith(LIVE_RESULT);
 const kept={...(old?.note&&!row.note?{note:old.note}:{}),...(writtenOpen&&row.open?{open:old.open}:{})};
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

// diagnose-song --add-case
export async function addReportedSong({recording,options,head}) {
 if(!options.report)throw new Error('--add-case needs --report "<what the owner saw>"');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(options['reported-on']??''))throw new Error('--add-case needs --reported-on YYYY-MM-DD');
 const caseID=options['case-id']??caseIDFor(recording);
 if(!caseID)throw new Error('a corpus case needs an Apple Music or Spotify recording');
 const request=recording.version===3?{recording}:recording;
 const recorded=await recordCase({caseID,request,head});
 const expect=expectationFrom(options,recorded.liveFacts);
 const cassettePath=`${CASSETTE_DIR}/${caseID}.json.gz`;
 await writeCassette(cassettePath,recorded.cassette);
 const live=checkExpectation(expect,recorded.liveFacts);
 const providerFailures=recordedFailures(recorded.cassette);
 const row={caseID,platform:platformOf(request),catalogURL:catalogURLFor(recording),
  report:{date:options['reported-on'],summary:options.report},request,expect,
  ...(live.met?{}:{open:`${LIVE_RESULT}${new Date().toISOString().slice(0,10)}: ${live.problems.join('; ')}`}),
  cassette:cassettePath,replay:{recordedAt:recorded.cassette.recordedAt,backendCommit:head,latency:recorded.replay.latency,faithful:recorded.replay.faithful,
   ...(recorded.replay.divergence?{divergence:recorded.replay.divergence}:{}),...(providerFailures.length?{providerFailures}:{})}};
 const change=await upsertCase({corpusPath:options.corpus??DEFAULT_CORPUS,row});
 return {caseID,change,corpus:options.corpus??DEFAULT_CORPUS,cassette:cassettePath,interactions:recorded.cassette.interactions.length,
  latency:recorded.replay.latency,faithful:recorded.replay.faithful,divergence:recorded.replay.divergence,providerFailures,expect,expectationMet:live.met,liveFacts:recorded.liveFacts};
}
export const relativeToRoot=path=>relative(ROOT,resolve(path));
