// Every song the owner reported, replayed through the production acquisition
// path from its redacted provider recording. No network: each replay runs in a
// fresh process whose provider traffic is served only from the cassette. A
// case marked `open` is a known, unfixed report and runs as a todo until its
// fix lands.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as songs from '../../scripts/lib/reported-songs.mjs';
const corpus=await songs.loadCorpus();

test('reported-song corpus is well formed',async()=>{
 assert.equal(corpus.version,1);
 assert.equal(new Set(corpus.cases.map(c=>c.caseID)).size,corpus.cases.length);
 for(const row of corpus.cases) {
  assert.ok(row.report?.date&&row.report?.summary,`${row.caseID} names what the owner saw`);
  assert.ok(['word-timed','line-timed','readable','none'].includes(row.expect?.outcome),`${row.caseID} has an expected outcome`);
  assert.ok(row.cassette||row.replay?.liveOnly,`${row.caseID} has a recording or is marked live-only`);
  // failingCassette, failingCommit and fixCommit (scripts/lib/reported-songs.mjs).
  assert.deepEqual(await songs.caseProblems(row),[],row.caseID);
 }
});

test('reported songs replay to their expected result',{concurrency:4},async t=>{
 for(const row of corpus.cases.filter(c=>c.cassette)) {
  const recording=songs.recordingOf(row.request),title=recording.metadata?.title??recording.title;
  // A recording that did not reproduce its live result stays visible, not silently skipped.
  if(!row.replay?.faithful){t.test(`${row.caseID} ${title}`,{todo:`unfaithful recording, diagnose live: ${row.replay?.divergence??'no fidelity check'}`},()=>{});continue;}
  const run=async()=>{
   const result=await songs.replayCase(row);
   assert.deepEqual(result.misses,[],'every request the path makes was recorded; re-record the case if acquisition now asks for more');
   assert.ok(result.met,result.problems.join('; '));
   // The diagnosis explains every production selection it observed.
   assert.deepEqual(result.report.selections.filter(s=>s.rule==='unexplained'),[]);
  };
  t.test(`${row.caseID} ${title}: ${row.report.summary}`,row.open?{todo:row.open}:{},run);
 }
});

// diagnose-song attaches production's cache read-only. Its dropped writes must
// answer as production's do, or the path changes: 愛你 needs MusicBrainz artist
// discovery, whose rate gate takes a 1.05 s Redis NX lease. A dropped lease
// write that answered as refused would hold the gate shut until the budget ends.
test('a diagnosis with the read-only production cache takes the replay path',async()=>{
 const row=corpus.cases.find(c=>c.caseID==='spotify-0n7Ij8XEDfYYFRgBQjNjnf');
 const plain=await songs.replayCase(row),cached=await songs.replayCase(row,{cache:'read-only'});
 assert.ok(plain.met,plain.problems.join('; '));
 assert.deepEqual(cached.facts,plain.facts);
 assert.deepEqual(cached.misses,[]);
});
