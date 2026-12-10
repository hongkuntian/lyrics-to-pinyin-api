// diagnose-song --replay of a corpus cassette replays at the latency its corpus
// row verified (the cassette itself does not carry it), as the corpus test does.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../..',import.meta.url));
const corpus=JSON.parse(await readFile(join(root,'docs/research/reported-song-corpus.json'),'utf8'));
const replay=async(row,...extra)=>JSON.parse((await promisify(execFile)(process.execPath,
 ['scripts/diagnose-song.mjs','--replay',row.cassette,'--json',...extra],{cwd:root,maxBuffer:64*1024*1024})).stdout);

test('diagnose-song --replay uses the corpus row\'s verified latency unless --latency forces one',async t=>{
 const row=corpus.cases.find(c=>c.replay?.latency==='instant'&&c.replay?.faithful&&!c.open);
 if(!row)return t.skip('no faithful corpus case verified at instant');
 const report=await replay(row);
 assert.deepEqual([report.mode,report.replayLatency],['replay','instant'],row.caseID);
 assert.ok(!report.acquisition.traffic.some(entry=>entry.error==='cassette_miss'),'no request missed the recording');
 assert.equal((await replay(row,'--latency','recorded')).replayLatency,'recorded');
});
