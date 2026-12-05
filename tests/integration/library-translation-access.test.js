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

async function setup(t) {
  const {db,store}=await libraryDB();t.after(()=>db.close());const pending=[];
  const dependencies={store,languagePolicy:languagePolicy({translation:['*:en','zh:fr','zh:es','zh:zh-Hant']}),selectionRevision:'test',loadLyrics:async()=>response,generateFn:fakeGeneration,
    apiKey:'test',waitUntilFn:task=>pending.push(task),logger:{error(){}}};
  const callWith=handler=>async(body,token='token-a',headers={})=>{
    const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',lyricaUser:await store.authenticate(token),headers:{authorization:`Bearer ${token}`,...headers},body},res);return res;
  };
  return {db,store,call:callWith(createSongLibraryService(dependencies)),
    callWithFast:callWith(createSongLibraryService({...dependencies,explicitProFast:true})),pending};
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

test('Fast admission requires rollout, explicit intent and active Pro, preserving the job and allowance',async t=>{
  const {db,call,callWithFast,pending}=await setup(t);
  await db.query("UPDATE library_users SET access_kind='guest', unlimited_generation=false WHERE id='reader-a'");
  const doc=(await call({action:'lyrics',recording})).body.document;
  const ref={documentID:doc.id,sourceHash:doc.sourceHash};
  const headers={'x-lyrica-translation-intent':'explicit'};
  const submit=(target,token='token-a',extra={})=>callWithFast({action:'translate',...ref,target,allowGeneration:true},token,extra);
  assert.equal((await submit('en','token-a',headers)).body.code,'membership_required');
  await db.query(`INSERT INTO membership_subscriptions(original_transaction_id,user_id,transaction_id,product_id,tier,environment,
    app_account_token,period_start,expires_at,signed_at) VALUES('9000','reader-a','9000','com.hongkuntian.Lyrica.pro.annual','pro',$1,
    '7b140eca-8ed0-4b17-87f9-a2c7de61ca00',now()-interval '1 day',now()+interval '1 day',now())`,[storeEnvironment()]);
  const jobFor=async id=>(await db.query('SELECT * FROM translation_jobs WHERE id=$1',[id])).rows[0];
  const explicit=await submit('en','token-a',headers);
  assert.equal(explicit.code,202);
  const fast=await jobFor(explicit.body.job.id);
  assert.equal(fast.generation_request.service_tier,'fast');
  assert.deepEqual(fast.generation_request.reasoning,{effort:'xhigh'});
  assert.equal(Number(fast.reserved_micros),reservationMicros(fast.generation_request));
  assert.equal((await db.query('SELECT units FROM membership_usage WHERE operation_id=$1',[fast.id])).rows[0].units,4);
  await Promise.all(pending);
  const onRollback=await call({action:'translate',...ref,target:'en',allowGeneration:true},'token-a',headers);
  assert.equal(onRollback.body.state,'ready');
  const automatic=await submit('fr');
  assert.equal(automatic.code,202);
  assert.equal((await jobFor(automatic.body.job.id)).generation_request.service_tier,'default');
  await Promise.all(pending);
  const beta=await submit('es','token-b',headers);
  assert.equal(beta.code,202);
  assert.equal((await jobFor(beta.body.job.id)).generation_request.service_tier,'default');
  await Promise.all(pending);
  const disabled=await call({action:'translate',...ref,target:'zh-Hant',allowGeneration:true},'token-a',headers);
  assert.equal(disabled.code,202);
  assert.equal((await jobFor(disabled.body.job.id)).generation_request.service_tier,'default');
  await Promise.all(pending);
  assert.equal(Number((await db.query('SELECT count(*) AS n FROM translation_jobs')).rows[0].n),4);
});
