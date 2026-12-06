import {currentRoleSQL} from '../../scripts/namespace-history.js';
import {withoutRetiredRelations} from '../../scripts/membership-role-grants.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryDB} from '../helpers/library-db.js';
import {pushBody,pushTime} from '../helpers/live-lyrics.js';
import {createMockReq,createMockRes} from '../helpers/mock-http.js';
import {createLiveLyricsHandler} from '../../api/live-lyrics.js';
import {validatePush,LiveLyricsPushRelay} from '../../api/utils/live-lyrics/relay.js';
import {LibraryError} from '../../api/utils/song-library/store.js';
import {readFile} from 'node:fs/promises';

test('the restricted production role can relay after migration without gaining account or schema privileges',async()=>{
  const {db}=await libraryDB();
  const migration=await readFile(new URL('../../db/023-live-lyrics-runtime.sql',import.meta.url),'utf8');
  try {
    await db.exec('CREATE ROLE lyrica_runtime_v1 NOSUPERUSER NOCREATEDB NOCREATEROLE');
    await db.exec('SET ROLE lyrica_runtime_v1');
    const relay=new LiveLyricsPushRelay(db,{send:async()=>{},now:()=>pushTime});
    await assert.rejects(()=>relay.update('reader-a',validatePush(pushBody(),pushTime)),{code:'42501'});
    await db.exec('RESET ROLE');
    await db.exec(currentRoleSQL(migration));
    await db.exec(currentRoleSQL(migration)); // The grant is safe to repeat during operator recovery.
    const memberships=await readFile(new URL('../../db/025-memberships.sql',import.meta.url),'utf8');
    // 039 dropped account_identities; replay 025's grants the way late provisioning does.
    await db.exec(withoutRetiredRelations(currentRoleSQL(memberships.slice(memberships.indexOf('DO $$ BEGIN'),memberships.lastIndexOf('COMMIT;')))));
    await db.exec('SET ROLE lyrica_runtime_v1');
    assert.deepEqual(await relay.update('reader-a',validatePush(pushBody(),pushTime)),
      {state:'accepted',sequence:1,timestamp:pushTime/1000});
    await assert.rejects(()=>db.query("UPDATE library_users SET disabled=true WHERE id='reader-a'"),{code:'42501'});
    assert.equal((await db.query("SELECT has_schema_privilege(current_user,'public','CREATE') AS allowed")).rows[0].allowed,false);
  }finally{await db.exec('RESET ROLE');await db.close();}
});

test('relay serializes accepted updates, ignores older sequences, and retains no lyrics or raw tokens',async()=>{
  const {db}=await libraryDB();let time=pushTime;const sent=[];
  try {
    const relay=new LiveLyricsPushRelay(db,{send:async input=>sent.push(input),now:()=>time});
    const first=await relay.update('reader-a',validatePush(pushBody(),time));
    assert.deepEqual(first,{state:'accepted',sequence:1,timestamp:time/1000});
    assert.equal(sent[0].priority,10);assert.equal(sent[0].payload.aps['stale-date'],time/1000+8);
    time+=1000;
    await relay.update('reader-a',validatePush(pushBody(1,time),time));assert.equal(sent.length,1);
    const next=pushBody(2,time);next.reason='heartbeat';await relay.update('reader-a',validatePush(next,time));
    // A keep-alive is sent at the priority of a cue change; at priority 5 some never arrived.
    assert.equal(sent[1].priority,10);assert.equal(sent[1].payload.aps.timestamp,time/1000);
    const row=(await db.query('SELECT * FROM live_lyrics_push_receipts')).rows[0];
    assert.equal(row.sequence,2);assert.equal(JSON.stringify(row).includes(pushBody().token),false);
    assert.equal(JSON.stringify(row).includes(pushBody().state.original),false);
    await assert.rejects(()=>relay.update('reader-b',validatePush(pushBody(3,time+1000),time+1000)),{code:'push_session_conflict'});
  }finally{await db.close();}
});
test('same-second changes coalesce without future APNs timestamps; failed delivery does not advance the receipt',async()=>{
  const {db}=await libraryDB();let time=pushTime,fail=false,calls=0;
  try {
    const relay=new LiveLyricsPushRelay(db,{send:async()=>{calls++;if(fail)throw new LibraryError('push_unavailable',503);},now:()=>time});
    await relay.update('reader-a',validatePush(pushBody(1,time),time));
    await assert.rejects(()=>relay.update('reader-a',validatePush(pushBody(2,time),time)),{code:'push_rate_limited'});assert.equal(calls,1);
    time+=1000;fail=true;
    await assert.rejects(()=>relay.update('reader-a',validatePush(pushBody(3,time),time)),{code:'push_unavailable'});
    assert.equal((await db.query('SELECT sequence FROM live_lyrics_push_receipts')).rows[0].sequence,1);
    assert.equal((await db.query('SELECT count FROM live_lyrics_push_rate_windows')).rows[0].count,3);
    fail=false;await relay.update('reader-a',validatePush(pushBody(4,time),time));
    assert.equal((await db.query('SELECT sequence FROM live_lyrics_push_receipts')).rows[0].sequence,4);
    time+=9000;await assert.rejects(()=>relay.update('reader-a',validatePush(pushBody(5,time-9000),time-9000)),{code:'push_observation_expired'});
  }finally{await db.close();}
});
test('push quota is independent of browsing and bounds failed attempts',async()=>{
  const {db,store}=await libraryDB();
  try {
    await db.query("INSERT INTO live_lyrics_push_rate_windows VALUES('reader-a',date_trunc('minute',now()),120)");
    const relay=new LiveLyricsPushRelay(db,{send:async()=>{throw Error('unexpected');},now:()=>pushTime});
    await assert.rejects(()=>relay.update('reader-a',validatePush(pushBody(),pushTime)),{code:'push_rate_limited'});
    await store.rateLimit('reader-a');
  }finally{await db.close();}
});
test('endpoint requires authenticated app sessions and returns actionable retry timing',async()=>{
  let calls=0;
  const authStore={authenticate:async()=>({id:'reader-a'})};
  const relay={update:async()=>{calls++;throw new LibraryError('push_rate_limited',429);}};
  const handler=createLiveLyricsHandler({authStore,relay,now:()=>pushTime});
  for(const authorization of [undefined,'Bearer token-a']) {
    const res=createMockRes();await handler(createMockReq({body:pushBody(),headers:{authorization}}),res);assert.equal(res.statusCode,401);
  }
  assert.equal(calls,0);
  const res=createMockRes();await handler(createMockReq({body:pushBody(),headers:{authorization:'Bearer lyrica_s_fixture'}}),res);
  assert.equal(res.statusCode,429);assert.equal(res.headers['Retry-After'],'1');assert.equal(res.headers['Cache-Control'],'private, no-store');
});

test('relay chooses its APNs topic from the attested session and rejects body overrides',async()=>{
  const {db}=await libraryDB();let time=pushTime;
  try {
    for(const bundleID of ['com.hongkuntian.Lyrica.Debug','com.hongkuntian.Lyrica']) {
      const sent=[];
      const handler=createLiveLyricsHandler({authStore:{db,authenticate:async()=>({id:'reader-a',bundleID})},
        relay:new LiveLyricsPushRelay(db,{send:async input=>sent.push(input),now:()=>time}),now:()=>time});
      const body=pushBody(1,time);body.activityID=bundleID.replaceAll('.','-');
      const headers={authorization:'Bearer lyrica_s_fixture'};
      const res=createMockRes();await handler(createMockReq({body,headers}),res);
      assert.equal(res.statusCode,200);assert.equal(sent.length,1);assert.equal(sent[0].bundleID,bundleID);
      const spoof=createMockRes();await handler(createMockReq({body:{...body,bundleID:'com.unrelated.app'},headers}),spoof);
      assert.equal(spoof.statusCode,400);assert.equal(sent.length,1);
      time+=1000;
    }
  }finally{await db.close();}
});

// A compact Island step: `compact` reason, sequence and second reserved under the lock, sent after commit.
function stepBody(sequence,time,anchor=4){const b=pushBody(sequence,time);b.reason='compact';b.state.compactAnchor=anchor;return b;}
const receipt=async db=>(await db.query('SELECT sequence,push_timestamp,token_digest,expires_at FROM live_lyrics_push_receipts')).rows[0];

test('a compact step reserves its sequence and second, then sends after the lock is released',async()=>{
  const {db}=await libraryDB();let time=pushTime;const sent=[];const during=[];let probe=false;
  try {
    const relay=new LiveLyricsPushRelay(db,{now:()=>time,send:async input=>{
      // The reservation is already committed while APNs is called: the row is free for a line.
      // (The single PGlite connection would deadlock here if the step still held its transaction.)
      if(probe)during.push((await db.query('SELECT sequence FROM live_lyrics_push_receipts FOR UPDATE')).rows[0].sequence);
      sent.push(input);}});
    await relay.update('reader-a',validatePush(pushBody(1,time),time));
    const line=await receipt(db);
    time+=1000;probe=true;
    assert.deepEqual(await relay.update('reader-a',validatePush(stepBody(2,time),time)),{state:'accepted',sequence:2,timestamp:time/1000});
    assert.deepEqual(during,[2]);assert.equal(sent[1].priority,10);
    assert.equal(sent[1].payload.aps['content-state'].compactAnchor,4);assert.equal(sent[1].payload.aps.timestamp,time/1000);
    assert.equal(sent[1].payload.aps['stale-date'],time/1000+8);
    // A step writes only the sequence and the second: never the token, never the expiry.
    const row=await receipt(db);
    assert.equal(row.sequence,2);assert.equal(Number(row.push_timestamp),time/1000);
    assert.equal(row.token_digest,line.token_digest);assert.equal(row.expires_at.getTime(),line.expires_at.getTime());
  }finally{await db.close();}
});
test('a compact step never registers, resets or takes over a receipt',async()=>{
  const {db}=await libraryDB();let time=pushTime;let calls=0;
  try {
    const relay=new LiveLyricsPushRelay(db,{send:async()=>{calls++;},now:()=>time});
    // No row yet: lines register an activity, steps do not.
    await assert.rejects(()=>relay.update('reader-a',validatePush(stepBody(1,time),time)),{code:'compact_step_unregistered',status:409});
    assert.equal((await db.query('SELECT count(*)::int AS n FROM live_lyrics_push_receipts')).rows[0].n,0);
    await relay.update('reader-a',validatePush(pushBody(1,time),time));time+=1000;
    // Another user, and a rotated token (the line path re-registers it), are refused.
    await assert.rejects(()=>relay.update('reader-b',validatePush(stepBody(2,time),time)),{code:'compact_step_unregistered'});
    const rotated=stepBody(2,time);rotated.token='cd'.repeat(32);
    await assert.rejects(()=>relay.update('reader-a',validatePush(rotated,time)),{code:'compact_step_unregistered'});
    // An expired row is not reset by a step.
    await db.query("UPDATE live_lyrics_push_receipts SET expires_at=now()-interval '1 second'");
    await assert.rejects(()=>relay.update('reader-a',validatePush(stepBody(2,time),time)),{code:'compact_step_unregistered'});
    const row=await receipt(db);assert.equal(row.sequence,1);assert.equal(calls,1);
  }finally{await db.close();}
});
test('a compact step that is not newer is superseded, never accepted, and sends nothing',async()=>{
  const {db}=await libraryDB();let time=pushTime;let calls=0;
  try {
    const relay=new LiveLyricsPushRelay(db,{send:async()=>{calls++;},now:()=>time});
    await relay.update('reader-a',validatePush(pushBody(3,time),time));time+=1000;
    for(const sequence of [2,3])
      assert.deepEqual(await relay.update('reader-a',validatePush(stepBody(sequence,time),time)),{state:'superseded',sequence:3,timestamp:pushTime/1000});
    assert.equal(calls,1);
  }finally{await db.close();}
});
test('a failed step keeps its reservation: its code reaches the app, a retry is superseded, the next push takes a later second',async()=>{
  const {db}=await libraryDB();let time=pushTime;let fail=null;const sent=[];
  try {
    const relay=new LiveLyricsPushRelay(db,{send:async input=>{if(fail)throw fail;sent.push(input);},now:()=>time});
    await relay.update('reader-a',validatePush(pushBody(1,time),time));time+=1000;
    for(const [error,code,status] of [[new LibraryError('push_unavailable',503),'push_unavailable',503],
      [new LibraryError('push_token_invalid',410),'push_token_invalid',410],[Object.assign(new LibraryError('push_rate_limited',429),{detail:'apns'}),'push_rate_limited',429]]) {
      fail=error;const sequence=(await receipt(db)).sequence+1;
      await assert.rejects(()=>relay.update('reader-a',validatePush(stepBody(sequence,time),time)),{code,status});
      // Never rolled back: the sequence and second stay reserved.
      const row=await receipt(db);assert.equal(row.sequence,sequence);assert.equal(Number(row.push_timestamp),time/1000);
      fail=null;
      assert.deepEqual(await relay.update('reader-a',validatePush(stepBody(sequence,time),time)),{state:'superseded',sequence,timestamp:time/1000});
      // A line in the reserved second waits for the next one, then goes out.
      await assert.rejects(()=>relay.update('reader-a',validatePush(pushBody(sequence+1,time),time)),{code:'push_rate_limited',detail:'same_second',sequence});
      time+=1000;
      assert.deepEqual(await relay.update('reader-a',validatePush(pushBody(sequence+1,time),time)),{state:'accepted',sequence:sequence+1,timestamp:time/1000});
      time+=1000;
    }
    assert.equal(sent.length,4);
  }finally{await db.close();}
});
test('a step in the second already used is refused with the stored sequence, and checks freshness and size like a line',async()=>{
  const {db}=await libraryDB();let time=pushTime;let calls=0;
  try {
    const relay=new LiveLyricsPushRelay(db,{send:async()=>{calls++;},now:()=>time});
    await relay.update('reader-a',validatePush(pushBody(1,time),time));
    await assert.rejects(()=>relay.update('reader-a',validatePush(stepBody(2,time),time)),{code:'push_rate_limited',detail:'same_second',sequence:1});
    time+=8000;
    await assert.rejects(()=>relay.update('reader-a',validatePush(stepBody(2,time-8000),time-8000)),{code:'push_observation_expired'});
    assert.equal((await receipt(db)).sequence,1);assert.equal(calls,1);
  }finally{await db.close();}
});
test('compact steps can be switched off on the server without touching lines or the quota',async()=>{
  const {db}=await libraryDB();let time=pushTime;let calls=0;
  try {
    const relay=new LiveLyricsPushRelay(db,{send:async()=>{calls++;},now:()=>time,compactSteps:false});
    await relay.update('reader-a',validatePush(pushBody(1,time),time));time+=1000;
    await assert.rejects(()=>relay.update('reader-a',validatePush(stepBody(2,time),time)),{code:'compact_steps_disabled',status:409});
    assert.equal((await db.query('SELECT count FROM live_lyrics_push_rate_windows')).rows[0].count,1);
    assert.deepEqual(await relay.update('reader-a',validatePush(pushBody(2,time),time)),{state:'accepted',sequence:2,timestamp:time/1000});
    assert.equal(calls,2);
  }finally{await db.close();}
});
test('a refused push says whether the relay second, the rate window or APNs refused it',async()=>{
  const {db}=await libraryDB();
  try {
    const relay=new LiveLyricsPushRelay(db,{send:async()=>{},now:()=>pushTime});
    await relay.update('reader-a',validatePush(pushBody(1,pushTime),pushTime));
    await assert.rejects(()=>relay.update('reader-a',validatePush(pushBody(2,pushTime),pushTime)),{code:'push_rate_limited',detail:'same_second',sequence:1});
    await db.query("UPDATE live_lyrics_push_rate_windows SET count=120");
    await assert.rejects(()=>relay.update('reader-a',validatePush(pushBody(2,pushTime+1000),pushTime+1000)),
      err=>err.code==='push_rate_limited'&&err.detail==='rate_window'&&err.sequence===undefined);
  }finally{await db.close();}
});
test('the endpoint reports 429 causes and reads the compact switch from the environment',async()=>{
  const authStore={authenticate:async()=>({id:'reader-a',bundleID:'com.hongkuntian.Lyrica'})};
  const headers={authorization:'Bearer lyrica_s_fixture'};
  for(const [error,body] of [[Object.assign(new LibraryError('push_rate_limited',429),{detail:'same_second',sequence:7}),{version:1,code:'push_rate_limited',detail:'same_second',sequence:7}],
    [Object.assign(new LibraryError('push_rate_limited',429),{detail:'apns'}),{version:1,code:'push_rate_limited',detail:'apns'}],
    [new LibraryError('push_rate_limited',429),{version:1,code:'push_rate_limited'}]]) {
    const handler=createLiveLyricsHandler({authStore,relay:{update:async()=>{throw error;}},now:()=>pushTime});
    const res=createMockRes();await handler(createMockReq({body:pushBody(),headers}),res);
    assert.equal(res.statusCode,429);assert.equal(res.headers['Retry-After'],'1');assert.deepEqual(res.body,body);
  }
  const {db}=await libraryDB();
  try {
    let sent=0;const send=async()=>{sent++;};
    const env={LYRICA_APNS_TEAM_ID:'9ESZX68J8U',LYRICA_APNS_KEY_ID:'TESTKEY123',LYRICA_APNS_PRIVATE_KEY:'unused'};
    const store={db,authenticate:async()=>({id:'reader-a',bundleID:'com.hongkuntian.Lyrica'})};
    let res=createMockRes();await createLiveLyricsHandler({authStore:store,env,send,now:()=>pushTime})(createMockReq({body:pushBody(1,pushTime),headers}),res);
    assert.equal(res.statusCode,200);
    const later=pushTime+1000;
    res=createMockRes();await createLiveLyricsHandler({authStore:store,env:{...env,LIVE_LYRICS_COMPACT_STEPS:'off'},send,now:()=>later})(createMockReq({body:stepBody(2,later),headers}),res);
    assert.equal(res.statusCode,409);assert.deepEqual(res.body,{version:1,code:'compact_steps_disabled'});
    res=createMockRes();await createLiveLyricsHandler({authStore:store,env,send,now:()=>later})(createMockReq({body:stepBody(2,later),headers}),res);
    assert.equal(res.statusCode,200);assert.deepEqual(res.body,{version:1,state:'accepted',sequence:2,timestamp:later/1000});
    assert.equal(sent,2);
  }finally{await db.close();}
});
test('a step held at APNs does not stop a line in the next second, and a line below a step reservation is not sent',async()=>{
  const {db}=await libraryDB();let time=pushTime;const sent=[];let release;let held;let hold=true;
  try {
    const relay=new LiveLyricsPushRelay(db,{now:()=>time,send:async input=>{
      if(hold&&input.payload.aps['content-state'].compactAnchor!=null){hold=false;await new Promise(resolve=>{release=resolve;held();});}
      sent.push(input.payload.aps['content-state'].sequence);}});
    await relay.update('reader-a',validatePush(pushBody(1,time),time));time+=1000;
    const reached=new Promise(resolve=>{held=resolve;});
    const step=relay.update('reader-a',validatePush(stepBody(2,time),time));
    await reached;time+=1000;
    // The step is still waiting on APNs; the line takes the row and goes out.
    assert.deepEqual(await relay.update('reader-a',validatePush(pushBody(3,time),time)),{state:'accepted',sequence:3,timestamp:time/1000});
    release();
    assert.deepEqual(await step,{state:'accepted',sequence:2,timestamp:(time-1000)/1000});
    assert.deepEqual(sent,[1,3,2]);
    // The card keeps the line: its APNs timestamp is the later one.
    assert.equal((await receipt(db)).sequence,3);
    // A late line request below a reservation gets today's reply with the stored sequence, unsent.
    time+=1000;
    await relay.update('reader-a',validatePush(stepBody(5,time),time));
    assert.deepEqual(await relay.update('reader-a',validatePush(pushBody(4,time),time)),{state:'accepted',sequence:5,timestamp:time/1000});
    assert.deepEqual(sent,[1,3,2,5]);
  }finally{await db.close();}
});
