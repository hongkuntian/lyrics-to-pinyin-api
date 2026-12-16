// Re-recording a reported-song case (scripts/lib/reported-songs.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {upsertCase,checkExpectation,expectationFrom,caseProblems,deployedRefusal,failingCaseRefusal,recordFixCommit,openFor,addReportedSong,FAILING_DIR} from '../../scripts/lib/reported-songs.mjs';
import {cassetteRequestDigest} from '../../scripts/lib/provider-traffic.mjs';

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

// A failing recording, made at the deployed commit before a fix, and the fix
// commit itself outlive every later re-record of the case.
test('a re-record after the fix keeps the failing recording and the fix commit',async()=>{
 const failing={failingCassette:'tests/fixtures/provider-cassettes/failing/c1.json.gz',failingCommit:'a'.repeat(40)};
 await corpusWith([{caseID:'c1',cassette:failing.failingCassette,...failing,fixCommit:'b'.repeat(40)}],async(path,cases)=>{
  await upsertCase({corpusPath:path,row:{caseID:'c1',cassette:'tests/fixtures/provider-cassettes/c1.json.gz'}});
  assert.deepEqual(await cases(),[{caseID:'c1',cassette:'tests/fixtures/provider-cassettes/c1.json.gz',...failing,fixCommit:'b'.repeat(40)}]);
 });
});

test('a failing recording runs only on the clean, deployed commit',()=>{
 const head='c'.repeat(40);
 assert.equal(deployedRefusal({head,dirty:false,deployed:{sha:head}}),null);
 assert.match(deployedRefusal({head,dirty:false,deployed:{sha:'d'.repeat(40)}}),/not the deployed production commit dddddddd/);
 assert.match(deployedRefusal({head,dirty:true,deployed:{sha:head}}),/tracked changes; .*to redo an uncommitted recording, restore the corpus/);
 assert.match(deployedRefusal({head,dirty:false,deployed:{sha:null,error:'GitHub HTTP 403'}}),/unknown \(GitHub HTTP 403\)/);
});

test('only a new case, or an open one without a failing recording, takes a failing recording',()=>{
 const failingCassette='tests/fixtures/provider-cassettes/failing/c1.json.gz',plain='tests/fixtures/provider-cassettes/c1.json.gz';
 const failing={caseID:'c1',cassette:failingCassette,failingCassette,failingCommit:'a'.repeat(40)};
 assert.equal(failingCaseRefusal(undefined),null);
 // An open case recorded before failing recordings existed.
 assert.equal(failingCaseRefusal({caseID:'c1',cassette:plain,open:'x'}),null);
 // A committed failing recording stays, whether the case is open, closed or re-recorded since.
 for(const row of [{...failing,open:'x'},failing,{...failing,cassette:plain}])
  assert.match(failingCaseRefusal(row),/keeps its failing recording from aaaaaaaa; once the fix is on main, name it with --fix-commit/);
 assert.match(failingCaseRefusal({caseID:'c1',cassette:plain,fixCommit:'b'.repeat(40)}),/fixed in bbbbbbbb; .*--case-id c1-/);
 assert.match(failingCaseRefusal({caseID:'c1',cassette:plain}),/meets its expectation and has no failing recording/);
});

test('a failing recording that meets the expectation keeps the case open',()=>{
 const missed={met:false,problems:['expected word-timed, got none']};
 assert.deepEqual(openFor(missed,null,'2026-12-16'),{open:'live result on 2026-12-16: expected word-timed, got none'});
 assert.deepEqual(openFor({met:true,problems:[]},{open:'The deadline still discards an admitted candidate.'}),{open:'The deadline still discards an admitted candidate.'});
 assert.deepEqual(openFor({met:true,problems:[]},null),{});
});

test('a case ID is one plain path component',async()=>{
 for(const caseID of ['failing/c1','../c1','.c1'])
  await assert.rejects(addReportedSong({recording:{version:3,item_id:'x'},options:{report:'r','reported-on':'2026-12-16','case-id':caseID},head:'a'.repeat(40)}),/must be letters, digits/);
});

test('diagnose-song refuses a misused --failing and reports --fix-commit refusals',async()=>{
 const script=fileURLToPath(new URL('../../scripts/diagnose-song.mjs',import.meta.url));
 const run=(...args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:30000});
 for(const args of [['--failing'],['--failing','--add-case','--replay','x.json.gz']]) {
  const result=run('https://open.spotify.com/track/x',...args);
  assert.equal(result.status,2,result.stderr);
  assert.match(result.stderr,/--failing records a new case: use it with --add-case on a live run/);
 }
 await corpusWith([{caseID:'open',open:'x'}],async path=>{
  const missing=run('--fix-commit','HEAD','--case-id','missing','--corpus',path);
  assert.equal(missing.status,1);
  assert.match(missing.stdout,/^Fix commit refused: no case missing in /);
  const open=run('--fix-commit','HEAD','--case-id','open','--corpus',path,'--json');
  assert.equal(open.status,1);
  assert.match(JSON.parse(open.stdout).reason,/open is still open/);
 });
});

test('failure fields are full commits and the failing recording matches its case',async()=>{
 const request={recording:{version:3,item_id:'x'}};
 const failingCassette=`${FAILING_DIR}/c1.json.gz`,failingCommit='a'.repeat(40);
 const recorded={caseID:'c1',backendCommit:failingCommit,requestDigest:cassetteRequestDigest(request)};
 const row={caseID:'c1',request,cassette:failingCassette,failingCassette,failingCommit};
 const problems=(value,cassette=recorded)=>caseProblems(value,{read:async path=>{assert.equal(path,value.failingCassette);return cassette;}});
 assert.deepEqual(await problems(row),[]);
 assert.deepEqual(await problems({...row,fixCommit:'b'.repeat(40)}),[]);
 assert.deepEqual(await problems({caseID:'c2',fixCommit:'b'.repeat(40)}),[]);
 assert.deepEqual(await problems({...row,fixCommit:'abc1234'}),['fixCommit must be a full 40-character commit SHA']);
 assert.deepEqual(await problems({caseID:'c2',failingCommit}),['failingCassette and failingCommit are recorded together']);
 assert.deepEqual(await problems({...row,fixCommit:'b'.repeat(40),open:'x'}),['a case with a fixCommit is no longer open']);
 assert.deepEqual(await problems({...row,fixCommit:failingCommit}),['fixCommit is the failing commit']);
 assert.match((await problems({...row,failingCassette:'tests/fixtures/provider-cassettes/c1.json.gz'}))[0],/must be tests\/fixtures\/provider-cassettes\/failing\/c1\.json\.gz/);
 assert.match((await problems({...row,failingCassette:`${FAILING_DIR}/c2.json.gz`}))[0],/must be tests\/fixtures\/provider-cassettes\/failing\/c1\.json\.gz/);
 assert.deepEqual(await problems(row,{...recorded,caseID:'c9',backendCommit:'f'.repeat(40),requestDigest:'0'}),
  ['failingCassette was recorded for c9','failingCassette was recorded at ffffffff, not at failingCommit','failingCassette was recorded for a different request']);
 assert.match((await caseProblems(row,{read:async()=>{throw Object.assign(new Error('gone'),{code:'ENOENT'});}}))[0],/cannot be read \(ENOENT\)/);
});

test('a fix commit is recorded once it is published and after the failing commit',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'reported-fix-'));
 const run=(...args)=>execFileSync('git',['-C',dir,'-c','user.name=t','-c','user.email=t@example.com','-c','commit.gpgsign=false',...args],{encoding:'utf8'}).trim();
 const git=(...args)=>{try{return run(...args);}catch{return null;}};
 try {
  run('init','-q','-b','main');
  const commit=message=>{run('commit','-q','--allow-empty','-m',message);return run('rev-parse','HEAD');};
  const [failingCommit,fix,later]=[commit('failing'),commit('fix'),commit('later')];
  run('checkout','-q','-b','topic');
  const unpublished=commit('unpublished');
  const corpusPath=join(dir,'corpus.json');
  await writeFile(corpusPath,JSON.stringify({cases:[{caseID:'failing',failingCassette:'f',failingCommit},{caseID:'legacy'},{caseID:'open',open:'x'}]}));
  const record=(caseID,sha)=>recordFixCommit({caseID,commit:sha,corpusPath,git,publishedRef:'main'});
  assert.match((await record('open',fix)).reason,/still open/);
  assert.match((await record('failing',unpublished)).reason,/is not on main/);
  assert.match((await record('failing',failingCommit)).reason,/does not come after the failing commit/);
  assert.match((await record('failing','0123456')).reason,/is not a commit/);
  assert.match((await record('missing',fix)).reason,/no case missing/);
  assert.deepEqual(await record('failing',fix.slice(0,9)),{recorded:true,caseID:'failing',fixCommit:fix,change:'recorded',corpus:corpusPath});
  assert.equal((await record('failing',fix)).change,'unchanged');
  assert.match((await record('failing',later)).reason,/already names its fix/);
  assert.equal((await record('legacy',fix)).recorded,true);
  const cases=JSON.parse(await readFile(corpusPath,'utf8')).cases;
  assert.deepEqual(cases.map(c=>c.fixCommit),[fix,fix,undefined]);
 }finally{await rm(dir,{recursive:true,force:true});}
});
