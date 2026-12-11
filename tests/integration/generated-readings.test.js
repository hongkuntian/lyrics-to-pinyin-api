import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {libraryDB} from '../helpers/library-db.js';
import {createSongLibraryService as createSongLibraryHandler} from '../../api/song-library.js';
import {generatedReadingService,readingJobs,requeueReading,settleUnknownReadingSpend} from '../../api/utils/song-library/generated-readings.js';
import {generateArabicReadings,readingUnits} from '../../api/utils/arabic-readings.js';
import {LibraryError} from '../../api/utils/song-library/store.js';
import {analyzeLyricLanguage} from '../../api/utils/lyric-language.js';

const recording={catalog_id:'321',artist:'Lyrica test',title:'قلبي معاك',duration:180};
const arabic=(lines,language='ar')=>({song:{id:'source-ar',title:{original:'قلبي معاك'},artist:{original:'Lyrica test'},language},
  lines:lines.map((original,i)=>({original,romanized:'',timestamp:i*4})),metadata:{source:'test',selection_revision:'test'},
  quality:{synced:true,partial:false,instrumental:false}});
const song=arabic(['قلبي معاك في كل مكان','إنت عمري يا baby','قلبي معاك في كل مكان']);
const words={'قلبي':'’albi','معاك':'ma’aak','في':'fi','كل':'koll','مكان':'makaan','إنت':'inta','عمري':'’omri','يا':'ya'};
const content=doc=>({dialect:'egyptian',readings:Object.fromEntries(readingUnits(doc).units.map(u=>[u.id,u.words.map(w=>words[w])]))});
const generated=async doc=>({content:content(doc),actualMicros:1200,response:{id:'resp_test'}});
const failure=(code,actualMicros=300)=>Object.assign(new LibraryError(code,502),{actualMicros});

async function setup(t,{generate=generated,limits,lyrics=song,...overrides}={}) {
  const {db,store}=await libraryDB();t.after(()=>db.close());
  for(const name of ['041-prepared-editions.sql','044-context-annotations.sql','045-generated-readings.sql'])
    await db.exec(await readFile(new URL(`../../db/${name}`,import.meta.url),'utf8'));
  const pending=[],calls=[];
  const handler=createSongLibraryHandler({store,selectionRevision:'test',loadLyrics:async()=>lyrics,apiKey:'test',
    waitUntilFn:task=>pending.push(task),logger:{error(){}},
    readingFactory:(s,options)=>generatedReadingService(s,{...options,limits,generate:async(...args)=>{calls.push(args[1].bodies);return generate(...args);}}),
    ...overrides});
  const call=async(body,token='token-a')=>{
    const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',lyricaUser:await store.authenticate(token),headers:{authorization:`Bearer ${token}`},body},res);return res;
  };
  const doc=(await call({action:'lyrics',recording})).body.document;
  const query={action:'pronunciation',documentID:doc.id,sourceHash:doc.sourceHash,profileID:'ar-latin'};
  const settle=async()=>{while(pending.length)await pending.shift();};
  return {db,doc,query,call,calls,settle};
}
const spend=async db=>(await db.query("SELECT id,state,reserved_micros,accounted_micros,error_code,pronunciation_parts FROM library_spend_operations WHERE kind='pronunciation' ORDER BY created_at")).rows;
const switches=async db=>(await db.query('SELECT enabled,review_enabled FROM library_settings WHERE id=1')).rows[0];
const job=async db=>(await db.query('SELECT state,attempts,error_code,operation_id FROM pronunciation_jobs')).rows[0];

test('the first reader starts one shared generation; every later reader gets the stored Latin line',async t=>{
  const {db,query,call,calls,settle}=await setup(t);
  const [first,second]=await Promise.all([call(query),call(query,'token-b')]);
  assert.equal(calls.length,0,'nothing is sent before the reply');
  for(const reply of [first,second]) {assert.equal(reply.code,202);assert.equal(reply.body.state,'running');assert.equal(reply.headers['Retry-After'],'5');}
  await settle();
  const ready=await call(query);
  assert.equal(ready.code,200);assert.equal(ready.body.state,'ready');
  assert.deepEqual(ready.body.pronunciation.lines.map(l=>l.text),['’albi ma’aak fi koll makaan','inta ’omri ya baby','’albi ma’aak fi koll makaan']);
  assert.equal(ready.body.pronunciation.dialect,'egyptian');
  assert.deepEqual((await call(query,'token-b')).body,ready.body);
  assert.equal(calls.length,1);
  const [operation]=await spend(db);
  assert.equal(operation.state,'settled');assert.equal(Number(operation.accounted_micros),1200);
  assert.ok(Number(operation.reserved_micros)>=1200);
  assert.deepEqual(await job(db),{state:'ready',attempts:1,error_code:null,operation_id:null});
  // Nothing in the job or its spend names a reader.
  const columns=(await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='pronunciation_jobs'")).rows.map(r=>r.column_name);
  assert.ok(!columns.some(name=>/user|queued_by|account/.test(name)));
});

test('a refused reply retries at once, stops after three attempts and leaves the reader without a reading line',async t=>{
  let attempts=0;
  const {db,query,call,settle}=await setup(t,{generate:async()=>{attempts++;throw failure('invalid_reading_response');}});
  assert.equal((await call(query)).code,202);await settle();
  assert.deepEqual(await job(db),{state:'queued',attempts:1,error_code:'invalid_reading_response',operation_id:null});
  // The first retry is due immediately, so the waiting reader's next poll dispatches it.
  assert.equal((await call(query)).code,202);await settle();
  const backoff=await call(query);
  assert.equal(backoff.code,200);assert.equal(backoff.body.state,'unavailable');
  await db.query('UPDATE pronunciation_jobs SET eligible_at=now()');
  assert.equal((await call(query)).code,202);await settle();
  await db.query('UPDATE pronunciation_jobs SET eligible_at=now()');
  assert.deepEqual((await call(query)).body,{version:1,state:'unavailable'});
  assert.equal(attempts,3);assert.equal((await job(db)).state,'failed');
  assert.deepEqual((await spend(db)).map(o=>[o.state,Number(o.accounted_micros)]),[['settled',300],['settled',300],['settled',300]]);
});

test('a refusal or a changed provider configuration is final after one attempt',async t=>{
  for(const code of ['provider_refused','provider_configuration_changed']) {
    let attempts=0;
    const {db,query,call,settle}=await setup(t,{generate:async()=>{attempts++;throw failure(code);}});
    await call(query);await settle();
    assert.equal((await call(query)).body.state,'unavailable');
    assert.equal(attempts,1);assert.equal((await job(db)).state,'failed');
  }
});

test('daily caps, the library budget and ineligible songs admit no work',async t=>{
  const capped=await setup(t,{limits:{daily:1,monthly:10,running:4}});
  await capped.db.query(`INSERT INTO pronunciation_jobs(id,document_id,source_hash,profile_id,engine_version,state)
    VALUES('other',$1,'x','ar-latin','e','ready')`,[capped.doc.id]);
  assert.deepEqual((await capped.call(capped.query)).body,{version:1,state:'unavailable'});
  assert.equal(capped.calls.length,0);

  // A day already holding most of the budget defers the song; the song alone would fit.
  const broke=await setup(t);
  await broke.db.query('UPDATE library_settings SET daily_micros=10000000,monthly_micros=100000000');
  await broke.db.query(`INSERT INTO pronunciation_jobs(id,document_id,source_hash,profile_id,engine_version) VALUES('held',$1,'x','ar-latin','e')`,[broke.doc.id]);
  await broke.db.query(`INSERT INTO library_spend_operations(id,operation_key,kind,pronunciation_job_id,state,reserved_micros,accounted_micros)
    VALUES('00000000-0000-4000-8000-000000000002','pronunciation:held','pronunciation','held','reserved',1400000,1400000)`);
  await broke.db.query('UPDATE library_settings SET daily_micros=1500000');
  assert.equal((await broke.call(broke.query)).code,202);await broke.settle();
  assert.equal(broke.calls.length,0);
  assert.equal((await broke.db.query("SELECT error_code FROM pronunciation_jobs WHERE id<>'held'")).rows[0].error_code,'budget_exhausted');
  assert.equal((await broke.call(broke.query)).body.state,'unavailable');

  const latin=await setup(t,{lyrics:arabic(['keep it real','no cap'])});
  assert.deepEqual((await latin.call(latin.query)).body,{version:1,state:'unavailable'});
  assert.equal(await job(latin.db),undefined);

  const off=await setup(t,{apiKey:undefined});
  assert.deepEqual((await off.call(off.query)).body,{version:1,state:'unavailable'});
  assert.equal(await job(off.db),undefined);
});

test('an expired lease parks the job on its unknown spend; a late reply settles it and keeps the reading',async t=>{
  let release,calls=0;const barrier=new Promise(resolve=>release=resolve);
  const {db,query,call,settle}=await setup(t,{generate:async doc=>{if(++calls===1)await barrier;return generated(doc);}});
  await call(query);
  const late=settle();
  await new Promise(resolve=>setImmediate(resolve));
  await db.query("UPDATE pronunciation_jobs SET started_at=now()-interval '7 minutes'");
  // The next poll expires the lease. The provider may still charge, so nothing retries.
  assert.deepEqual((await call(query)).body,{version:1,state:'unavailable'});
  assert.deepEqual(await job(db),{state:'unknown',attempts:1,error_code:'reading_worker_expired',operation_id:null});
  assert.equal((await spend(db))[0].state,'unknown');
  release();await late;await settle();
  const operations=await spend(db);
  assert.deepEqual(operations.map(o=>[o.state,Number(o.accounted_micros),o.error_code]),[['settled',1200,null]]);
  assert.equal((await call(query)).body.state,'ready');
  assert.deepEqual(await job(db),{state:'ready',attempts:1,error_code:null,operation_id:null});
  assert.equal(calls,1);
});

test('any poll parks every dead worker, not only its own song',async t=>{
  const {db,doc,query,call,settle}=await setup(t);
  await db.query(`INSERT INTO pronunciation_jobs(id,document_id,source_hash,profile_id,engine_version) VALUES('stale',$1,'x','ar-latin','e')`,[doc.id]);
  await db.query(`INSERT INTO library_spend_operations(id,operation_key,kind,pronunciation_job_id,state,reserved_micros,accounted_micros)
    VALUES('00000000-0000-4000-8000-000000000001','pronunciation:stale','pronunciation','stale','reserved',5000,5000)`);
  await db.query(`UPDATE library_spend_operations SET state='submitted',submitted_at=now() WHERE id='00000000-0000-4000-8000-000000000001'`);
  await db.query(`UPDATE pronunciation_jobs SET state='running',operation_id='00000000-0000-4000-8000-000000000001',
    started_at=now()-interval '7 minutes',attempts=1 WHERE id='stale'`);
  await call(query);await settle();
  const stale=(await db.query("SELECT state,error_code FROM pronunciation_jobs WHERE id='stale'")).rows[0];
  assert.deepEqual(stale,{state:'unknown',error_code:'reading_worker_expired'});
  assert.equal((await db.query("SELECT state FROM library_spend_operations WHERE id='00000000-0000-4000-8000-000000000001'")).rows[0].state,'unknown');
  assert.equal((await call(query)).body.state,'ready');
});

test('unknown spend keeps every part’s evidence and waits for an operator to settle it before a retry',async t=>{
  let calls=0;
  const parts=[{part:1,responseID:'resp_1',micros:900,code:null},{part:2,responseID:null,micros:null,code:'provider_unavailable'}];
  const {db,query,call,settle}=await setup(t,{generate:async doc=>++calls===1?Promise.reject(Object.assign(failure('provider_unavailable',null),{parts})):generated(doc)});
  await call(query);await settle();
  assert.deepEqual(await job(db),{state:'unknown',attempts:1,error_code:'provider_unavailable',operation_id:null});
  const [held]=await spend(db);
  assert.equal(held.state,'unknown');assert.equal(Number(held.accounted_micros),Number(held.reserved_micros));
  assert.deepEqual(held.pronunciation_parts,parts);
  assert.deepEqual((await call(query)).body,{version:1,state:'unavailable'});
  const [listed]=await readingJobs(db);
  assert.equal(listed.spend_state,'unknown');assert.deepEqual(listed.pronunciation_parts,parts);assert.ok(listed.submitted_at instanceof Date);
  await assert.rejects(requeueReading(db,listed.id),{code:'reading_not_retryable'});
  assert.deepEqual(await settleUnknownReadingSpend(db,held.id,1500),{id:held.id,actualMicros:1500,code:'reading_usage_reconciled'});
  await assert.rejects(settleUnknownReadingSpend(db,held.id,1500),{code:'reading_spend_not_unknown'});
  assert.deepEqual(await requeueReading(db,listed.id),{state:'queued'});
  assert.equal((await call(query)).code,202);await settle();
  assert.equal((await call(query)).body.state,'ready');
  assert.deepEqual((await spend(db)).map(o=>[o.state,Number(o.accounted_micros)]),[['settled',1500],['settled',1200]]);
});

test('a rate-limited provider reply is retried and leaves the shared paid switches on',async t=>{
  let replies=0;
  const limited=async()=>{replies++;return new Response(JSON.stringify({error:{type:'requests',message:'Rate limit reached'}}),{status:429});};
  const {db,query,call,settle}=await setup(t,{generate:(doc,options)=>generateArabicReadings(doc,{...options,fetchFn:limited})});
  await db.query('UPDATE library_settings SET review_enabled=true');
  await call(query);await settle();
  assert.deepEqual(await switches(db),{enabled:true,review_enabled:true});
  assert.deepEqual(await job(db),{state:'queued',attempts:1,error_code:'provider_unavailable',operation_id:null});
  assert.deepEqual((await spend(db)).map(o=>[o.state,Number(o.accounted_micros)]),[['settled',0]]);
  assert.equal(replies,1);
});

test('the database switch stops new readings at once and keeps saved ones readable',async t=>{
  let fail=true;
  const {db,query,call,calls,settle}=await setup(t,{generate:async doc=>{if(fail)throw failure('invalid_reading_response');return generated(doc);}});
  await call(query);await settle();
  assert.equal((await job(db)).state,'queued');
  await db.query('UPDATE library_settings SET enabled=false');
  assert.deepEqual((await call(query)).body,{version:1,state:'unavailable'});
  await settle();assert.equal(calls.length,1);
  await db.query('UPDATE library_settings SET enabled=true');fail=false;
  assert.equal((await call(query)).code,202);await settle();
  await db.query('UPDATE library_settings SET enabled=false');
  assert.equal((await call(query)).body.state,'ready');
});

test('a song whose reservation no empty day could admit fails instead of waiting forever',async t=>{
  for(const setting of ['emergency_daily_micros','emergency_monthly_micros','daily_micros','monthly_micros']) {
    const {db,query,call,calls,settle}=await setup(t);
    await db.query(`UPDATE library_settings SET ${setting}=1000`);
    assert.equal((await call(query)).code,202);await settle();
    assert.deepEqual(await job(db),{state:'failed',attempts:0,error_code:'reading_reservation_too_large',operation_id:null},setting);
    assert.deepEqual((await call(query)).body,{version:1,state:'unavailable'});
    assert.equal(calls.length,0);assert.deepEqual(await spend(db),[]);
  }
});

test('the detector’s own Arabic tag (arb) gets a reading; Arabic in Latin letters (ar-Latn) does not',async t=>{
  const script=['يا ضوّ الميناء خلّي النور معنا','من آخر الشارع نسمع صوت البحر ونعدّ نجوم الليل','قبل ما يطلع الصبح نغنّي من جديد على بابنا','وينك يا حبيبي؟ ثلاث سنين وأنا ناطر'];
  const latin=['ya habibi 3omri enta, ana ba7ebak ktir','w enti ya albi 5aliki ma3aya kol el wa2t','ma ba2dar a3ish min gheirak ya rou7i','enta el donya w kol el7aya'];
  assert.equal(analyzeLyricLanguage(script).primary,'arb');assert.equal(analyzeLyricLanguage(latin).primary,'ar-Latn');
  const any=async doc=>({content:{dialect:'levantine',readings:Object.fromEntries(readingUnits(doc).units.map(u=>[u.id,u.words.map(()=>'kalima')]))},
    actualMicros:1200,response:{id:'r'}});
  const arb=await setup(t,{lyrics:arabic(script,analyzeLyricLanguage(script).primary),generate:any});
  assert.equal((await arb.call(arb.query)).code,202);await arb.settle();
  const ready=await arb.call(arb.query);
  assert.equal(ready.body.state,'ready');assert.equal(ready.body.pronunciation.lines[3].text,'kalima kalima kalima? kalima kalima kalima kalima');
  const arabizi=await setup(t,{lyrics:arabic(latin,analyzeLyricLanguage(latin).primary),generate:any});
  const refused=await arabizi.call(arabizi.query);
  assert.equal(refused.code,422);assert.equal(refused.body.code,'unsupported_pronunciation_direction');
  assert.equal(arabizi.calls.length,0);
});

test('a dead worker leaves each part’s request id, and a late configuration change still switches paid work off',async t=>{
  let release,calls=0,sent;const barrier=new Promise(resolve=>release=resolve);
  const {db,query,call,settle}=await setup(t,{generate:async(doc,options)=>{
    sent=options.clientRequestIDs;
    if(++calls===1){await barrier;throw Object.assign(failure('provider_configuration_changed',null),
      {parts:[{part:1,clientRequestID:sent[0],responseID:'resp_late',micros:null,code:'provider_configuration_changed'}]});}
    return generated(doc);
  }});
  await db.query('UPDATE library_settings SET review_enabled=true');
  await call(query);
  const late=settle();
  await new Promise(resolve=>setImmediate(resolve));
  const [running]=await spend(db);
  assert.deepEqual(running.pronunciation_parts,[{part:1,clientRequestID:`lyrica-reading-${running.id}-p1`,responseID:null,micros:null,code:null}]);
  assert.deepEqual(sent,[`lyrica-reading-${running.id}-p1`]);
  await db.query("UPDATE pronunciation_jobs SET started_at=now()-interval '7 minutes'");
  assert.deepEqual((await call(query)).body,{version:1,state:'unavailable'});
  // The parked hold keeps the request ids recorded before dispatch.
  assert.equal((await spend(db))[0].pronunciation_parts[0].clientRequestID,`lyrica-reading-${running.id}-p1`);
  assert.deepEqual(await switches(db),{enabled:true,review_enabled:true});
  release();await late;
  assert.deepEqual(await switches(db),{enabled:false,review_enabled:false});
  const [held]=await spend(db);
  assert.equal(held.state,'unknown');assert.equal(Number(held.accounted_micros),Number(held.reserved_micros));
  // The late reply's own evidence is kept on the parked hold.
  assert.equal(held.pronunciation_parts[0].responseID,'resp_late');
  assert.equal((await job(db)).state,'unknown');
});

test('an operator can settle a dead worker’s hold with nobody polling; a live one is refused',async t=>{
  let release;const barrier=new Promise(resolve=>release=resolve);
  const {db,query,call,settle}=await setup(t,{generate:async doc=>{await barrier;return generated(doc);}});
  await call(query);
  const late=settle();
  await new Promise(resolve=>setImmediate(resolve));
  const [live]=await spend(db);
  assert.equal(live.state,'submitted');
  await assert.rejects(settleUnknownReadingSpend(db,live.id,900),{code:'reading_spend_not_unknown'});
  await db.query("UPDATE pronunciation_jobs SET started_at=now()-interval '7 minutes'");
  // No reader asks again: listing parks the expired lease, and settling it works.
  const [listed]=await readingJobs(db);
  assert.equal(listed.state,'unknown');assert.equal(listed.spend_state,'unknown');
  assert.deepEqual(await settleUnknownReadingSpend(db,live.id,900),{id:live.id,actualMicros:900,code:'reading_usage_reconciled'});
  release();await late;
  assert.deepEqual((await spend(db)).map(o=>[o.state,Number(o.accounted_micros)]),[['settled',900]]);
});

test('settling parks an expired lease itself, without a listing first',async t=>{
  let release;const barrier=new Promise(resolve=>release=resolve);
  const {db,query,call,settle}=await setup(t,{generate:async doc=>{await barrier;return generated(doc);}});
  await call(query);
  const late=settle();
  await new Promise(resolve=>setImmediate(resolve));
  await db.query("UPDATE pronunciation_jobs SET started_at=now()-interval '7 minutes'");
  const [held]=await spend(db);
  assert.equal((await settleUnknownReadingSpend(db,held.id,700)).code,'reading_usage_reconciled');
  assert.equal((await job(db)).state,'unknown');
  release();await late;
});

test('readings held on unknown spend count toward the half of the emergency day readings may use',async t=>{
  const {db,doc,query,call,calls,settle}=await setup(t);
  await db.query('UPDATE library_settings SET daily_micros=10000000,monthly_micros=100000000');
  await db.query(`INSERT INTO pronunciation_jobs(id,document_id,source_hash,profile_id,engine_version) VALUES('parked',$1,'x','ar-latin','e')`,[doc.id]);
  await db.query(`INSERT INTO library_spend_operations(id,operation_key,kind,pronunciation_job_id,state,reserved_micros,accounted_micros)
    VALUES('00000000-0000-4000-8000-000000000003','pronunciation:parked','pronunciation','parked','reserved',2400000,2400000)`);
  await db.query(`UPDATE library_spend_operations SET state='submitted',submitted_at=now() WHERE id='00000000-0000-4000-8000-000000000003'`);
  await db.query(`UPDATE library_spend_operations SET state='unknown' WHERE id='00000000-0000-4000-8000-000000000003'`);
  assert.equal((await call(query)).code,202);await settle();
  const own=(await db.query("SELECT state,error_code,eligible_at>now() AS later FROM pronunciation_jobs WHERE id<>'parked'")).rows[0];
  assert.deepEqual(own,{state:'queued',error_code:'reading_holds_exhausted',later:true});
  assert.equal(calls.length,0);
});

test('readings need an Arabic document and a listed profile, and the spend kind needs its job',async t=>{
  const {db,doc,query,call}=await setup(t);
  assert.equal((await call({...query,sourceHash:'wrong'})).body.code,'source_changed');
  const off=await setup(t,{pronunciationProfiles:()=>[]});
  assert.equal((await off.call(off.query)).code,422);
  await assert.rejects(db.query(`INSERT INTO library_spend_operations(id,operation_key,kind,state,reserved_micros,accounted_micros)
    VALUES(gen_random_uuid(),'x','pronunciation','reserved',1,1)`),/library_spend_operations_check/);
  assert.ok(doc.id);
});
