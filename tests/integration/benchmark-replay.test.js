// A cohort replay that misses a recorded request does not count as a result
// (scripts/benchmark-catalog-word-timing.mjs --replay).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {gzipSync,gunzipSync} from 'node:zlib';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cassetteExecutor} from '../../scripts/benchmark-catalog-word-timing.mjs';

const root=fileURLToPath(new URL('../..',import.meta.url));
const corpus=JSON.parse(await readFile(new URL('../../docs/research/measured-discovery-corpus.json',import.meta.url),'utf8'));
const row=corpus.cases.find(c=>c.caseID==='en-hello');

test('a replay with a cassette miss is invalid, not a result',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'replay-miss-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cassette=JSON.parse(gunzipSync(await readFile(join(root,'tests/fixtures/provider-cassettes/measured-discovery/en-hello.json.gz'))).toString('utf8'));
 // The first request the path makes, removed from the recording.
 const first=cassette.interactions[0].key;
 cassette.interactions=cassette.interactions.filter(entry=>entry.key!==first);
 await writeFile(join(dir,'en-hello.json.gz'),gzipSync(JSON.stringify(cassette)));
 const execute=cassetteExecutor({replay:dir,latency:'instant',roots:[['candidate',root]]});
 const res={statusCode:200,setHeader(){},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
 const out=await execute({row,mode:{id:'candidate'},body:{...structuredClone(row.request),options:{refresh:true,lyric_sources_version:2}},res});
 assert.equal(res.statusCode,598);
 assert.equal(out.summary,undefined);
 assert.deepEqual([out.traffic.replayed,out.traffic.error],[false,'cassette_miss']);
 assert.ok(out.traffic.misses>=1);
});

// Recording keeps the first latency whose replay reproduced the live result
// (instant, then recorded); only that one is proven, so a replay defaults to it.
test('a replay defaults to the latency its recording was verified under',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'replay-latency-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const cassette=JSON.parse(gunzipSync(await readFile(join(root,'tests/fixtures/provider-cassettes/measured-discovery/en-hello.json.gz'))).toString('utf8'));
 const run=async(latency,verified)=>{
  await writeFile(join(dir,'en-hello.json.gz'),gzipSync(JSON.stringify({...cassette,replay:{...cassette.replay,latency:verified}})));
  const res={statusCode:200,setHeader(){},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  const out=await cassetteExecutor({replay:dir,latency,roots:[['candidate',root]]})({row,mode:{id:'candidate'},body:{...structuredClone(row.request),options:{refresh:true,lyric_sources_version:2}},res});
  return out.traffic.latency;
 };
 assert.equal(await run(undefined,'instant'),'instant');
 assert.equal(await run(undefined,'recorded'),'recorded');
 assert.equal(await run('recorded','instant'),'recorded','an explicit --latency wins');
});
