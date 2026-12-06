import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {libraryDB} from '../helpers/library-db.js';
import {createSongLibraryService} from '../../api/song-library.js';
import {admitLibraryTranslation} from '../../api/utils/membership/store.js';
import {reservationMicros} from '../../api/utils/song-library/translation.js';
import {languagePolicy} from '../../api/utils/song-library/languages.js';
import {storeEnvironment} from '../../api/utils/membership/policy.js';
import {validateSchema} from '../contracts/schema-validator.js';

const schema=JSON.parse(await readFile(new URL('../../contracts/song-library.schema.json',import.meta.url),'utf8'));
const recording={catalog_id:'123',artist:'Test artist',title:'Original song',duration:15};
const response={song:{id:'source-1',title:{original:'Original song'},artist:{original:'Test artist'},language:'zh',romanization_system:'pinyin'},
  lines:[{original:'一起唱',romanized:'yī qǐ chàng',timestamp:0}],metadata:{source:'test',selection_revision:'test'},quality:{synced:true,partial:false,instrumental:false}};
const fakeGeneration=async()=>({content:{lines:[{sourceID:'L0001',lyricText:'Sing together.',text:'Sing together.',speakerID:null,startsTurn:false}],sourceNotes:[],rejectedNotes:[]},actualMicros:1000,response:{id:'test-response'}});

async function setup(t,{generateFn=fakeGeneration}={}) {
  const {db,store}=await libraryDB();t.after(()=>db.close());const pending=[];
  const dependencies={store,languagePolicy:languagePolicy({translation:['*:en','zh:fr','zh:es','zh:zh-Hant','zh:zh-Hans']}),selectionRevision:'test',loadLyrics:async()=>response,generateFn,
    apiKey:'test',waitUntilFn:task=>pending.push(task),logger:{error(){}}};
  const callWith=handler=>async(body,token='token-a',headers={})=>{
    const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',lyricaUser:await store.authenticate(token),headers:{authorization:`Bearer ${token}`,...headers},body},res);return res;
  };
  return {db,store,call:callWith(createSongLibraryService(dependencies)),
    callWithFast:callWith(createSongLibraryService({...dependencies,proFast:true})),pending};
}

test('free accounts see a shared translation only after explicitly opening that song',async t=>{
  const {db,store,call,pending}=await setup(t);
  const doc=(await call({action:'lyrics',recording})).body.document;
  const ref={documentID:doc.id,sourceHash:doc.sourceHash};
  // reader-a is a beta account and prepares the shared translation.
  const job=(await call({action:'translate',...ref,allowGeneration:true})).body.job;
  await Promise.all(pending);
  assert.equal((await call({action:'current',...ref})).body.state,'ready');

  await db.query("UPDATE library_users SET access_kind='guest' WHERE id='reader-b'");
  for(const body of [{action:'current',...ref},{action:'translate',...ref}]) {
    const reply=await call(body,'token-b');
    assert.equal(reply.code,200);assert.equal(reply.body.state,'locked');assert.equal(reply.body.translation,undefined);
    assert.equal(reply.body.documentID,doc.id);assert.equal(reply.body.sourceHash,doc.sourceHash);assert.equal(reply.body.target,'en');
    assert.deepEqual(validateSchema(schema,reply.body),[]);
  }
  const status=await call({action:'status',jobID:job.id},'token-b');
  assert.equal(status.body.state,'locked');assert.equal(status.body.translation,undefined);
  assert.equal((await call({action:'current',...ref,unlock:'maybe'},'token-b')).code,400);

  const opened=await call({action:'current',...ref,unlock:'true'},'token-b');
  assert.equal(opened.body.state,'ready');assert.equal(opened.body.translation.lines[0].text,'Sing together.');
  assert.equal((await call({action:'current',...ref},'token-b')).body.state,'ready');
  assert.equal((await call({action:'translate',...ref},'token-b')).body.state,'ready');
  assert.equal((await call({action:'status',jobID:job.id},'token-b')).body.translation.lines[0].text,'Sing together.');
  assert.equal(Number((await db.query("SELECT count(*) AS n FROM membership_usage WHERE user_id='reader-b'")).rows[0].n),1);
  assert.equal(Number((await store.usage()).jobs),1);
});

test('a free account at its weekly limit keeps opened songs and cannot open another',async t=>{
  const {db,call,pending}=await setup(t);
  const doc=(await call({action:'lyrics',recording})).body.document;
  const ref={documentID:doc.id,sourceHash:doc.sourceHash};
  await call({action:'translate',...ref,allowGeneration:true});await Promise.all(pending);
  await db.query("UPDATE library_users SET access_kind='guest' WHERE id='reader-b'");
  for(const id of ['other-1','other-2','other-3'])await admitLibraryTranslation(db,'reader-b',id,{unlock:true});
  const denied=await call({action:'current',...ref,unlock:true},'token-b');
  assert.equal(denied.code,403);assert.equal(denied.body.code,'library_translation_limit');
  assert.equal((await call({action:'current',...ref},'token-b')).body.state,'locked');
  assert.equal(await admitLibraryTranslation(db,'reader-b','other-2'),'open');
});

const subscribe=db=>db.query(`INSERT INTO membership_subscriptions(original_transaction_id,user_id,transaction_id,product_id,tier,environment,
  app_account_token,period_start,expires_at,signed_at) VALUES('9000','reader-a','9000','com.hongkuntian.Lyrica.pro.annual','pro',$1,
  '7b140eca-8ed0-4b17-87f9-a2c7de61ca00',now()-interval '1 day',now()+interval '1 day',now())`,[storeEnvironment()]);
const jobRow=async(db,id)=>(await db.query('SELECT * FROM translation_jobs WHERE id=$1',[id])).rows[0];
const usage=async(db,id)=>(await db.query('SELECT units,state FROM membership_usage WHERE operation_id=$1',[id])).rows[0];
const fastChoice={'x-lyrica-translation-speed':'fast'};

test('Fast admission requires rollout, the member\'s Fast choice and active Pro, and reserves the Fast charge',async t=>{
  const {db,call,callWithFast,pending}=await setup(t);
  await db.query("UPDATE library_users SET access_kind='guest', unlimited_generation=false WHERE id='reader-a'");
  const doc=(await call({action:'lyrics',recording})).body.document;
  const ref={documentID:doc.id,sourceHash:doc.sourceHash};
  const submit=(target,token='token-a',extra={})=>callWithFast({action:'translate',...ref,target,allowGeneration:true},token,extra);
  assert.equal((await submit('en','token-a',fastChoice)).body.code,'membership_required');
  await subscribe(db);
  // The same request an automatic translation sends: no tap is needed for the choice to apply.
  const chosen=await submit('en','token-a',fastChoice);
  assert.equal(chosen.code,202);
  const fast=await jobRow(db,chosen.body.job.id);
  assert.equal(fast.generation_request.service_tier,'fast');
  assert.deepEqual(fast.generation_request.reasoning,{effort:'xhigh'});
  assert.equal(Number(fast.reserved_micros),reservationMicros(fast.generation_request));
  assert.equal((await usage(db,fast.id)).units,8);
  await Promise.all(pending);
  assert.deepEqual(await usage(db,fast.id),{units:8,state:'consumed'});
  const onRollback=await call({action:'translate',...ref,target:'en',allowGeneration:true},'token-a',fastChoice);
  assert.equal(onRollback.body.state,'ready');
  // A tap from a build without the setting carries only its intent, and is Standard.
  const tapped=await submit('fr','token-a',{'x-lyrica-translation-intent':'explicit'});
  assert.equal(tapped.code,202);
  const standard=await jobRow(db,tapped.body.job.id);
  assert.equal(standard.generation_request.service_tier,'default');
  assert.equal((await usage(db,standard.id)).units,4);
  await Promise.all(pending);
  const beta=await submit('es','token-b',fastChoice);
  assert.equal(beta.code,202);
  assert.equal((await jobRow(db,beta.body.job.id)).generation_request.service_tier,'default');
  await Promise.all(pending);
  // An access-code account is never charged, so a Pro period on it still leaves it on Standard.
  await db.query("UPDATE library_users SET access_kind='beta' WHERE id='reader-a'");
  const accessCode=await submit('zh-Hans','token-a',fastChoice);
  assert.equal(accessCode.code,202);
  assert.equal((await jobRow(db,accessCode.body.job.id)).generation_request.service_tier,'default');
  await Promise.all(pending);
  await db.query("UPDATE library_users SET access_kind='guest' WHERE id='reader-a'");
  const disabled=await call({action:'translate',...ref,target:'zh-Hant',allowGeneration:true},'token-a',fastChoice);
  assert.equal(disabled.code,202);
  assert.equal((await jobRow(db,disabled.body.job.id)).generation_request.service_tier,'default');
  await Promise.all(pending);
  assert.equal(Number((await db.query('SELECT count(*) AS n FROM translation_jobs')).rows[0].n),5);
});

test('a Fast choice falls back to Standard when the allowance covers only that, and a provider downshift settles at the Standard charge',async t=>{
  const tiers=['fast','default'];
  const {db,call,callWithFast,pending}=await setup(t,{generateFn:async(...args)=>({...await fakeGeneration(...args),response:{id:'test-response',service_tier:tiers.shift()}})});
  await db.query("UPDATE library_users SET access_kind='guest', unlimited_generation=false WHERE id='reader-a'");
  await subscribe(db);
  const doc=(await call({action:'lyrics',recording})).body.document;
  const ref={documentID:doc.id,sourceHash:doc.sourceHash};
  const submit=target=>callWithFast({action:'translate',...ref,target,allowGeneration:true},'token-a',fastChoice);
  // The provider ran the first on Fast and the second on Standard.
  const ran=await submit('en');await Promise.all(pending);
  assert.deepEqual(await usage(db,ran.body.job.id),{units:8,state:'consumed'});
  const downshifted=await submit('fr');await Promise.all(pending);
  assert.equal((await jobRow(db,downshifted.body.job.id)).generation_request.service_tier,'fast');
  assert.deepEqual(await usage(db,downshifted.body.job.id),{units:4,state:'consumed'});
  // 6 units left: the next song is admitted on Standard at the Standard charge and reservation.
  await db.query('UPDATE membership_usage SET units=190 WHERE operation_id=$1',[ran.body.job.id]);
  const fallback=await submit('es');
  assert.equal(fallback.code,202);
  const job=await jobRow(db,fallback.body.job.id);
  assert.equal(job.generation_request.service_tier,'default');
  assert.equal(Number(job.reserved_micros),reservationMicros(job.generation_request));
  assert.equal((await usage(db,job.id)).units,4);
  await Promise.all(pending);
  const refused=await submit('zh-Hant');
  assert.equal(refused.code,429);assert.equal(refused.body.code,'membership_allowance_exhausted');
});

test('a provider budget with room for a Standard job only admits the Fast choice on Standard, whatever the allowance',async t=>{
  const {db,call,callWithFast,pending}=await setup(t);
  await db.query("UPDATE library_users SET access_kind='guest', unlimited_generation=false WHERE id='reader-a'");
  await subscribe(db);
  const doc=(await call({action:'lyrics',recording})).body.document;
  const ref={documentID:doc.id,sourceHash:doc.sourceHash};
  const submit=target=>callWithFast({action:'translate',...ref,target,allowGeneration:true},'token-a',fastChoice);
  const first=await submit('en');await Promise.all(pending);
  const fastJob=await jobRow(db,first.body.job.id);
  assert.equal(fastJob.generation_request.service_tier,'fast');
  const standardMicros=reservationMicros({...fastJob.generation_request,service_tier:'default'}),fastMicros=Number(fastJob.reserved_micros);
  assert.ok(fastMicros>standardMicros);
  const spent=async()=>Number((await db.query('SELECT daily FROM library_spend_totals')).rows[0].daily);
  // Room for a Standard reservation and not for a Fast one, in the daily budget. Reservations
  // differ a little by target language, so the room sits halfway between the two.
  const between=Math.floor((standardMicros+fastMicros)/2);
  await db.query('UPDATE library_settings SET daily_micros=$1 WHERE id=1',[await spent()+between]);
  const full=await submit('fr');
  assert.equal(full.code,202,JSON.stringify(full.body));
  const fullJob=await jobRow(db,full.body.job.id);
  assert.equal(fullJob.generation_request.service_tier,'default');
  assert.equal(Number(fullJob.reserved_micros),reservationMicros(fullJob.generation_request));
  assert.equal((await usage(db,fullJob.id)).units,4);
  await Promise.all(pending);
  // The same with an allowance that only covers Standard: admitted, not refused for the Fast reservation.
  await db.query('UPDATE membership_usage SET units=190 WHERE operation_id=$1',[first.body.job.id]);
  await db.query('UPDATE library_settings SET daily_micros=$1 WHERE id=1',[await spent()+between]);
  const low=await submit('es');
  assert.equal(low.code,202,JSON.stringify(low.body));
  assert.equal((await jobRow(db,low.body.job.id)).generation_request.service_tier,'default');
  assert.equal((await usage(db,low.body.job.id)).units,4);
  await Promise.all(pending);
  // No room for a Standard job is the same refusal as without the choice.
  await db.query('UPDATE membership_usage SET units=4 WHERE operation_id=$1',[first.body.job.id]);
  await db.query('UPDATE library_settings SET daily_micros=$1 WHERE id=1',[await spent()+Math.floor(standardMicros/2)]);
  const none=await submit('zh-Hant');
  assert.equal(none.code,429);assert.equal(none.body.code,'budget_exhausted');
});

test('a downshifted Fast job reserved under an earlier Fast price still settles at the Standard charge',async t=>{
  const holder={};
  const {db,call,callWithFast,pending}=await setup(t,{generateFn:async(...args)=>{
    // As if the Fast price was lowered after this job was reserved.
    await holder.db.query("UPDATE membership_usage SET units=6 WHERE state='reserved'");
    return {...await fakeGeneration(...args),response:{id:'test-response',service_tier:'default'}};
  }});
  holder.db=db;
  await db.query("UPDATE library_users SET access_kind='guest', unlimited_generation=false WHERE id='reader-a'");
  await subscribe(db);
  const doc=(await call({action:'lyrics',recording})).body.document;
  const submitted=await callWithFast({action:'translate',documentID:doc.id,sourceHash:doc.sourceHash,target:'en',allowGeneration:true},'token-a',fastChoice);
  await Promise.all(pending);
  assert.equal((await jobRow(db,submitted.body.job.id)).generation_request.service_tier,'fast');
  assert.deepEqual(await usage(db,submitted.body.job.id),{units:4,state:'consumed'});
});
