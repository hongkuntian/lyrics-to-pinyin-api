import test from 'node:test';
import assert from 'node:assert/strict';
import {formatMusicResponse} from '../../api/utils/response-formatter.js';
import {harness,recording,starts,times,words,wordsOf} from '../helpers/spotify-corroboration.js';

test('strict baseline and measured donor retain independent provenance across capabilities, verified hints and Redis',async()=>{
 const h=harness();
 for(const version of [1,2])assert.deepEqual(times((await h.call(version)).body),starts);
 const {body}=await h.call();
 assert.deepEqual(times(body),starts.map(start=>start-200));assert.equal(wordsOf(body).length,words.length);
 assert.equal(body.recordingBinding.source.itemID,'101');assert.equal(body.metadata.lyric_timing.source,'netease:202:yrc');
 assert.equal(body.metadata.lyric_timing.recordingID,recording.item_id);assert.equal(body.metadata.lyric_timing.corroboration.primaryID,'101');
 assert.equal(body.song_details.source_id,'101');assert.equal(body.recordingBinding.synchronizationEligible,true);
 assert.ok(Number.isSafeInteger(body.metadata.corroboration_verified_at_ms));assert.ok(h.state.seenHints.includes('101'));
 assert.equal(h.state.seenHints.includes('202'),false);
 assert.equal((await h.call()).headers['X-Lyrics-Cache'],'MEMORY');
 const other=harness({persisted:h.persisted});
 assert.equal((await other.call()).headers['X-Lyrics-Cache'],'REDIS');
 assert.equal((await other.call(2)).body.metadata.lyric_timing,undefined);
});
test('a slower direct measured sheet wins the existing hedge opportunity over a complete corroborated sheet',async()=>{
 const {call}=harness({direct:true});
 const response=(await call()).body;
 assert.equal(response.recordingBinding.source.itemID,'303');assert.equal(response.metadata.lyric_timing.source,'qq:303:qrc');
 assert.equal(response.metadata.lyric_timing.corroboration,undefined);
});
test('invalid or oversized supplements restore the complete primary including its original line starts',async()=>{
 for(const mode of ['tamper','oversized']){
   const h=harness({formatMusicResponseFn:(...args)=>{
     const r=formatMusicResponse(...args);if(mode==='oversized'&&r.lines.some(l=>l.vocalTiming))r.padding='x'.repeat(160000);
     return r;
   }});
   if(mode==='tamper')h.state.mode=mode;
   const {body}=await h.call();
   assert.deepEqual(times(body),starts);assert.equal(wordsOf(body).length,0);
   assert.equal(body.metadata.lyric_timing,undefined);assert.equal(body.metadata.corroboration_verified_at_ms,undefined);
   assert.equal(body.padding,undefined);
 }
});
test('uncertain memory and Redis refreshes keep the same unexpired evidence; decisive or changed primary retires it',async()=>{
 for(const [cold,endMode] of [[false,'decisive'],[true,'changed']]){
   let h=harness();const initial=(await h.call()).body;
   const verified=initial.metadata.corroboration_verified_at_ms;assert.ok(verified);
   if(cold)h=harness({persisted:h.persisted});
   h.state.mode='inconclusive';
   const old=(await h.call(3,true)).body;
   assert.equal(old.metadata.corroboration_verified_at_ms,verified);assert.ok(old.metadata.lyric_timing?.corroboration);
   h.state.mode=endMode;
   const plain=(await h.call(3,true)).body;
   assert.equal(plain.metadata.lyric_timing,undefined);assert.equal(plain.metadata.corroboration_check,endMode==='changed'?'inconclusive':'decisive');
   assert.equal((await h.call()).body.metadata.lyric_timing,undefined);
 }
});
test('expired or corrupted stored proof is a miss even with a freshly written cache wrapper',async()=>{
 for(const mutate of [r=>{r.metadata.corroboration_verified_at_ms=Date.now()-86400001;},r=>{r.metadata.lyric_timing.corroboration.primaryStartsMS[0]++;}]){
   const seed=harness();await seed.call();
   for(const [key,e] of seed.persisted)if(key.startsWith('spotify:lyrics:'))mutate(e.response);
   const h=harness({persisted:seed.persisted});h.state.mode='inconclusive';
   const res=await h.call();assert.notEqual(res.headers['X-Lyrics-Cache'],'REDIS');
   assert.equal(res.body.metadata.lyric_timing,undefined);assert.deepEqual(times(res.body),starts);
 }
});

test('an inconclusive refresh cannot replace a newer decisive assessment from another worker',async()=>{
 const seed=harness();await seed.call();
 const slow=harness({persisted:seed.persisted});slow.state.mode='inconclusive';
 const started=Promise.withResolvers(),finish=Promise.withResolvers();
 slow.state.beforeSearch=()=>{started.resolve();return finish.promise;};
 const refreshing=slow.call(3,true);
 await started.promise;
 await new Promise(resolve=>setTimeout(resolve,3));
 const fast=harness({persisted:seed.persisted});fast.state.mode='decisive';
 const newer=(await fast.call(3,true)).body;
 finish.resolve();
 const older=(await refreshing).body;
 assert.equal(older.metadata.corroboration_check,'decisive');assert.equal(older.metadata.lyric_timing,undefined);
 assert.equal(older.metadata.acquisition_started_at,newer.metadata.acquisition_started_at);
 const persisted=(await harness({persisted:seed.persisted}).call()).body;
 assert.equal(persisted.metadata.acquisition_started_at,newer.metadata.acquisition_started_at);
});

test('simultaneous acquisitions retain the conclusive result in either completion order',async t=>{
 const now=Date.now();t.mock.method(Date,'now',()=>now);
 for(const first of ['decisive','inconclusive']){
  const persisted=new Map(),firstWorker=harness({persisted}),lastWorker=harness({persisted});
  firstWorker.state.mode=first;
  lastWorker.state.mode=first==='decisive'?'inconclusive':'decisive';
  await firstWorker.call(3,true);const last=await lastWorker.call(3,true);
  assert.equal(last.body.metadata.corroboration_check,'decisive');
  assert.equal((await harness({persisted}).call(3)).body.metadata.corroboration_check,'decisive');
 }
});

test('an inconclusive worker observes a competing word sheet at the atomic write and on its next memory hit',async t=>{
 const now=Date.now();t.mock.method(Date,'now',()=>now);
 const persisted=new Map(),winner=harness({persisted});
 const slow=harness({persisted,setCachedFn:async(_,key,data)=>{
   if(key.startsWith('spotify:lyrics:')){
     await winner.call(3,true); // After the loser's last GET and before its EVAL.
     return 0;
   }
   persisted.set(key,structuredClone(data));return 1;
 }});
 slow.state.mode='inconclusive';
 const immediate=await slow.call(3,true);
 const next=await slow.call(3);
 assert.equal(wordsOf(immediate.body).length,words.length);
 assert.equal(wordsOf(next.body).length,words.length);
});

test('an inconclusive memory hit consults the shared result when another worker finishes later',async t=>{
 const now=Date.now();t.mock.method(Date,'now',()=>now);
 const persisted=new Map(),slow=harness({persisted}),winner=harness({persisted});
 slow.state.mode='inconclusive';
 assert.equal(wordsOf((await slow.call(3,true)).body).length,0);
 await winner.call(3,true);
 assert.equal(wordsOf((await slow.call(3)).body).length,words.length);
});

test('a later refresh compares the actual shared primary before overwriting earlier word cues',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 for(const mode of ['inconclusive','changed']){
   const persisted=new Map(),early=harness({persisted});
   const started=Promise.withResolvers(),resume=Promise.withResolvers();
   early.state.beforeSearch=()=>{started.resolve();return resume.promise;};
   const wordsReady=early.call(3,true);
   await started.promise;now+=10;
   let attempts=0;
   const later=harness({persisted,setCachedFn:async(_,key,data,ttl,observed)=>{
     if(key.startsWith('spotify:lyrics:')){
       if(++attempts===1){resume.resolve();await wordsReady;}
       if(observed!==undefined&&JSON.stringify(observed)!==JSON.stringify(persisted.get(key)??null))return 0;
     }
     persisted.set(key,structuredClone(data));return 1;
   }});
   later.state.mode=mode;
   const answer=await later.call(3,true);
   const expected=mode==='changed'?0:words.length;
   assert.equal(wordsOf(answer.body).length,expected);
   assert.equal(wordsOf((await harness({persisted}).call()).body).length,expected);
 }
});
