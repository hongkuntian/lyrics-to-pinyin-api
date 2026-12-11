// Re-recording a reported-song case (scripts/lib/reported-songs.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {upsertCase,checkExpectation,expectationFrom} from '../../scripts/lib/reported-songs.mjs';

async function corpusWith(cases,run) {
 const dir=await mkdtemp(join(tmpdir(),'reported-corpus-'));
 const path=join(dir,'corpus.json');
 try {
  await writeFile(path,JSON.stringify({cases}));
  await run(path,async()=>JSON.parse(await readFile(path,'utf8')).cases);
 }finally{await rm(dir,{recursive:true,force:true});}
}

test('a re-recorded open case keeps its written reason and note',async()=>{
 const written={caseID:'c1',open:'No provider sheet is admitted; a Kugou word-timed sheet exists.',note:'hand-written'};
 await corpusWith([written],async(path,cases)=>{
  assert.equal(await upsertCase({corpusPath:path,row:{caseID:'c1',open:'live result on 2026-12-10: expected word-timed, got none',replay:{faithful:true}}}),'updated');
  assert.deepEqual(await cases(),[{caseID:'c1',open:written.open,note:written.note,replay:{faithful:true}}]);
 });
});

test('a case that is now met drops its open reason, and a new case is added',async()=>{
 await corpusWith([{caseID:'c1',open:'expected word-timed, got none'}],async(path,cases)=>{
  await upsertCase({corpusPath:path,row:{caseID:'c1'}});
  assert.equal(await upsertCase({corpusPath:path,row:{caseID:'c2',open:'live result'}}),'added');
  assert.deepEqual(await cases(),[{caseID:'c1'},{caseID:'c2',open:'live result'}]);
 });
});

test('a generated open reason is replaced by the new live result',async()=>{
 await corpusWith([{caseID:'c1',open:'live result on 2026-12-09: expected word-timed, got none'}],async(path,cases)=>{
  await upsertCase({corpusPath:path,row:{caseID:'c1',open:'live result on 2026-12-10: expected word-timed, got line-timed'}});
  assert.deepEqual(await cases(),[{caseID:'c1',open:'live result on 2026-12-10: expected word-timed, got line-timed'}]);
 });
});

test('a row ceiling fails a sheet that kept credit rows among its lyrics',()=>{
 const live={outcome:'word-timed',source:'qq:433696029',rows:41};
 const expect=expectationFrom({expect:'word-timed','expect-source':'qq:433696029','expect-max-rows':'41'},live);
 assert.deepEqual(expect,{outcome:'word-timed',source:'qq:433696029',maxRows:41});
 assert.deepEqual(checkExpectation(expect,live),{met:true,problems:[]});
 assert.deepEqual(checkExpectation(expect,{...live,rows:47}).problems,['expected at most 41 rows, got 47']);
 for(const value of ['0','-1','4.5','x'])assert.throws(()=>expectationFrom({'expect-max-rows':value},live),/--expect-max-rows must be a positive whole number/);
});
