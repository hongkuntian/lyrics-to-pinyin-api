import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {libraryDB} from '../helpers/library-db.js';
import {bundle} from '../helpers/prepared-edition.js';
import {PreparedEditionStore} from '../../api/utils/prepared-editions/store.js';
import {POOL,editionIdentity} from '../../api/utils/prepared-editions/core.js';
import {createSongLibraryHandler} from '../../api/song-library.js';
const reply=()=>({code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
async function setup(t){
 const {db,store}=await libraryDB();t.after(()=>db.close());
 const sql=await readFile(new URL('../../db/041-prepared-editions.sql',import.meta.url),'utf8');await db.exec(sql);await db.exec(sql);
 const preparedStore=new PreparedEditionStore(store.db);
 const handler=createSongLibraryHandler({store,preparedStore,authStore:{authenticate:async()=>({id:'reader-a',isGuest:true})},
 loadLyrics:()=>assert.fail('lyric acquisition'),generateFn:()=>assert.fail('paid translation'),explainFn:()=>assert.fail('paid study'),translationAccess:()=>assert.fail('unlock'),waitUntilFn:()=>assert.fail('background work'),logger:{error(){}}});
 const call=async(body,authorized=true)=>{const r=reply();await handler({method:'POST',headers:authorized?{authorization:'Bearer lyrica_s_test_session'}:{},body},r);return r;};
 return {db,store,preparedStore,call};
}
const pinned=(b,p,extra={})=>({editionID:b.editionID,generation:p.generation,use:'read',...(b.recordingHash?{songID:b.songID}:{}),...extra});
const ledger=async db=>Promise.all(['library_spend_operations','translation_jobs','study_explanations','membership_usage','membership_grants','starter_song_totals'].map(async table=>[table,(await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n]));
test('licensed reading publishes and withdraws on its own identity without exposing an Apple mapping or paid work',async t=>{
 const {db,preparedStore,call}=await setup(t),before=await ledger(db);
 const {licensedReadingFixture}=await import('../helpers/licensed-reading.js');
 const first=await licensedReadingFixture(),p=await preparedStore.publish(first);
 assert.equal((await call({action:'prepared_reading',songID:first.songID},false)).code,401);
 const lookup=await call({action:'prepared_reading',songID:first.songID});
 assert.equal(lookup.body.state,'ready');
 assert.equal(lookup.body.edition.recordingHash,first.recordingHash);
 assert.equal(lookup.body.edition.documentVariant,undefined);
 assert.deepEqual(lookup.body.edition.variants,[]);
 const bare={action:'prepared_grant',editionID:first.editionID,generation:p.generation,use:'read'};
 assert.equal((await call(bare)).code,403);
 assert.equal((await call({...bare,songID:'licensed-wrong'})).code,404);
 assert.equal((await call({action:'prepared_grant',...pinned(first,p,{use:'play',variant:bundle().variants[0]})})).code,403);
 assert.equal((await call({action:'prepared_grant',...pinned(first,p,{variant:bundle().variants[0]})})).code,403);
 const document=await call({action:'prepared_artifact',...pinned(first,p),artifactID:first.artifacts[0].id});
 assert.equal(document.body.artifact.content.response.quality.synced,false);
 assert.equal(document.headers['Cache-Control'],'private, no-store');
 const starters=await call({action:'prepared_starters',languages:['cmn']});
 assert.deepEqual(await preparedStore.all(),[]);
 assert.deepEqual(starters.body.preparedStarters,[{language:'cmn',songs:[]}]);
 const replacement=await licensedReadingFixture('b'.repeat(64));
 const updated=await preparedStore.publish(replacement,{expectedHead:p.generation});
 assert.equal((await call({action:'prepared_reading',songID:first.songID})).body.edition.editionID,replacement.editionID);
 assert.equal((await call({action:'prepared_grant',...pinned(first,p)})).body.code,'publication_changed');
 const withdrawn=await preparedStore.withdraw(replacement.editionID,updated.generation);
 assert.notEqual(withdrawn.generation,updated.generation);
 assert.equal((await call({action:'prepared_reading',songID:first.songID})).body.code,'prepared_unavailable');
 assert.deepEqual(await ledger(db),before);
});
test('guest at zero allowance reads every prepared artifact without generation, unlock or selection analytics',async t=>{
 const {db,preparedStore,call}=await setup(t),b=bundle(),p=await preparedStore.publish(b),before=await ledger(db);
 const list=await call({action:'prepared_starters',languages:['cmn']});assert.equal(list.code,200);assert.equal(list.body.preparedStarters[0].songs.length,1);
 const lookup=await call({action:'prepared_lookup',variant:b.variants[0],use:'read'});assert.equal(lookup.body.edition.language,'cmn');assert.equal(lookup.body.edition.title,'Test song');
 const grant=await call({action:'prepared_grant',...pinned(b,p)});assert.equal(grant.code,200);assert.equal(grant.body.grant.onlineRequired,true);
 for(const [index,a] of b.artifacts.entries()){
  // Sweep all artifacts across simulated minute windows; retain the real limiter.
  if(index%25===0)await db.query("UPDATE library_rate_windows SET count=0 WHERE user_id='reader-a'");
  const r=await call({action:'prepared_artifact',...pinned(b,p),artifactID:a.id});
  assert.equal(r.code,200);assert.deepEqual(r.body.artifact,a);assert.equal(r.headers['Cache-Control'],'private, no-store');
 }
 assert.deepEqual(await ledger(db),before);
 assert.ok((await db.query("SELECT sum(count)::int AS n FROM library_rate_windows WHERE user_id='reader-a'")).rows[0].n>0);
 assert.equal((await call({action:'prepared_grant',...pinned(b,p)},false)).code,401);
});
test('exact mappings, source replacement, generation pin, unknown market and withdrawal fail closed',async t=>{
 const {preparedStore,call}=await setup(t),b=bundle();
 b.variants.push({...b.variants[0],storefront:'tw'});b.recordingEvidence.variants=b.variants;const p=await preparedStore.publish(b);
 assert.equal((await call({action:'prepared_lookup',variant:b.variants[1],use:'play'})).body.state,'ready');
 assert.deepEqual((await call({action:'prepared_lookup',variant:{...b.variants[0],storefront:'de'},use:'read'})).body,{version:1,state:'unprepared'});
 assert.equal((await call({action:'prepared_grant',...pinned(b,p,{use:'play'})})).code,400);
 assert.equal((await call({action:'prepared_artifact',...pinned(b,p,{use:'play',variant:{...b.variants[0],storefront:'de'}}),artifactID:b.artifacts[0].id})).code,403);
 assert.equal((await call({action:'prepared_grant',...pinned(b,{generation:'999'})})).body.code,'publication_changed');
 const w=await preparedStore.withdraw(b.editionID,p.generation);
 assert.equal((await call({action:'prepared_lookup',variant:b.variants[0],use:'read'})).body.code,'prepared_unavailable');
 assert.equal((await call({action:'prepared_artifact',...pinned(b,p),artifactID:b.artifacts[0].id})).body.code,'prepared_unavailable');
 await assert.rejects(preparedStore.publish(b,{expectedGeneration:p.generation,expectedHead:p.generation}),{code:'publication_changed'});
 b.rights.worldwide=false;b.rights.territories=['CA'];
 const p2=await preparedStore.publish(b,{expectedGeneration:w.generation,expectedHead:w.generation});
 // Client storefront is NOT permission for a territorial edition, even CA.
 assert.equal((await call({action:'prepared_lookup',variant:b.variants[0],use:'read'})).body.code,'prepared_unavailable');
 assert.deepEqual((await call({action:'prepared_starters',languages:['cmn'],catalogStorefront:'ca'})).body.preparedStarters[0].songs,[]);
 const changed=bundle();changed.artifacts[0].content.readingRevision='c'.repeat(64);
 const {artifact}=await import('../../api/utils/prepared-editions/core.js');changed.artifacts[0]=artifact('document',changed.artifacts[0].content);
 changed.coverage.requiredArtifactIDs=changed.artifacts.map(a=>a.id);changed.editionID=editionIdentity(changed);
 const p3=await preparedStore.publish(changed,{expectedHead:p2.generation});
 assert.equal((await call({action:'prepared_grant',...pinned(b,p2)})).body.code,'prepared_unavailable');
 assert.equal((await call({action:'prepared_lookup',variant:b.variants[0],use:'read'})).body.grant.generation,p3.generation);
});
test('list retains all eligible pool candidates in approved order and permits independent read without an Apple store',async t=>{
 const {preparedStore,call}=await setup(t);let head=null;
 for(const song of POOL.cmn.slice(0,4).reverse()){
  const b=bundle({song});
  head=(await preparedStore.publish(b,{expectedHead:head})).generation;
 }
 const res=await call({action:'prepared_starters',languages:['cmn']});assert.deepEqual(res.body.preparedStarters[0].songs.map(s=>s.songID),POOL.cmn.slice(0,4).map(s=>s.id));
 const ca=await call({action:'prepared_starters',languages:['cmn'],catalogStorefront:'ca'});assert.ok(ca.body.preparedStarters[0].songs.every(s=>s.variants.every(v=>v.storefront==='ca')));
 const first=res.body.preparedStarters[0].songs[0];assert.equal((await call({action:'prepared_grant',editionID:first.editionID,generation:first.generation,use:'read'})).code,200);
});
test('untrusted fields, wrong artifacts and exhausted read rate never run paid or publisher paths',async t=>{
 const {db,preparedStore,call}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 for(const body of [
  {action:'prepared_grant',...pinned(b,p),allowGeneration:true},
  {action:'prepared_grant',...pinned(b,p),territory:'CA'},
  {action:'prepared_artifact',...pinned(b,p),artifactID:b.artifacts[0].id,documentID:b.documentID},
  {action:'prepared_lookup',variant:{...b.variants[0],title:'unrelated'},use:'read'},
  {action:'prepared_starters',languages:['cmn'],catalogStorefront:'CA'}
 ])assert.equal((await call(body)).code,400);
 assert.equal((await call({action:'prepared_artifact',...pinned(b,p),artifactID:'f'.repeat(64)})).body.code,'artifact_unavailable');
 await db.query("UPDATE library_rate_windows SET count=60 WHERE user_id='reader-a'");
 assert.equal((await call({action:'prepared_grant',...pinned(b,p)})).code,429);
});
test('publication migration and late-role replay grant runtime reads only; no public publisher or budget access',async t=>{
 const {PGlite}=await import('@electric-sql/pglite'),{migrateLibrary}=await import('../../scripts/library-migrations.js');
 const db=new PGlite();t.after(()=>db.close());
 await migrateLibrary({transaction:fn=>db.transaction(tx=>fn({query:async(sql,args)=>args?tx.query(sql,args):(await tx.exec(sql)).at(-1)}))});
 await db.exec('CREATE ROLE lyrica_runtime_v1 NOLOGIN');
 const {replayMembershipRoleGrants}=await import('../../scripts/membership-role-grants.js');await replayMembershipRoleGrants({query:text=>db.exec(text)});
 for(const table of ['prepared_editions','prepared_edition_variants']){
  assert.equal((await db.query('SELECT has_table_privilege($1,$2,$3) AS ok',['lyrica_runtime_v1',table,'SELECT'])).rows[0].ok,true);
  for(const p of ['INSERT','UPDATE','DELETE','TRUNCATE'])assert.equal((await db.query('SELECT has_table_privilege($1,$2,$3) AS ok',['lyrica_runtime_v1',table,p])).rows[0].ok,false);
 }
 for(const table of ['prepared_generation_runs','prepared_generation_attempts'])for(const p of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'])assert.equal((await db.query('SELECT has_table_privilege($1,$2,$3) AS ok',['lyrica_runtime_v1',table,p])).rows[0].ok,false);
});
test('runtime DB projections return metadata/descriptors or exactly one requested artifact, never the full corpus for a list',async t=>{
 const {preparedStore}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 const listed=await preparedStore.all();assert.equal(listed[0].bundle.artifacts,undefined);assert.equal(listed[0].bundle.coverage,undefined);
 const lookup=await preparedStore.lookup(b.variants[0]);assert.ok(lookup.bundle.artifacts.every(a=>a.content===undefined));
 const one=await preparedStore.edition(b.editionID,{artifactID:b.artifacts[0].id});assert.equal(one.bundle.artifacts.length,1);assert.deepEqual(one.bundle.artifacts[0],b.artifacts[0]);
 const head=await preparedStore.lookup(b.variants[0],{descriptors:false});assert.equal(head.bundle.artifacts,undefined);
 for(const row of [head,lookup,one])assert.ok(!Object.hasOwn(row.bundle,'coverage'));
 await preparedStore.withdraw(b.editionID,p.generation);assert.deepEqual(await preparedStore.all(),[]);
 assert.equal((await preparedStore.lookup(b.variants[0])).state,'withdrawn');
});

test('authenticated Sandbox readers reuse only live published content without generation or production identity access',async t=>{
 const {db,store,preparedStore}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 const token='a'.repeat(64),url='https://published.example/api/shared-prepared-content';
 const {createSharedPreparedHandler}=await import('../../api/shared-prepared-content.js');
 const {sharedPreparedReader}=await import('../../api/utils/prepared-editions/shared.js');
 const publisher=createSharedPreparedHandler({env:{LYRICA_SHARED_PREPARED_TOKEN:token},store:preparedStore});
 let calls=0;
 const reader=sharedPreparedReader({LYRICA_STORE_ENVIRONMENT:'Sandbox',LYRICA_SHARED_PREPARED_TOKEN:token,LYRICA_SHARED_PREPARED_URL:url},async(input,options)=>{
  calls++;assert.equal(input,url);
  const r=reply();
  await publisher({method:options.method,headers:{authorization:options.headers.Authorization},body:JSON.parse(options.body)},r);
  return Response.json(r.body,{status:r.code});
 });
 const qa=createSongLibraryHandler({store,preparedStore:{all:async()=>[],lookup:async()=>null,edition:async()=>null,lookupReading:async()=>null},preparedReader:reader,
  authStore:{authenticate:async()=>({id:'reader-a',isGuest:true})},generateFn:()=>assert.fail('unexpected generation'),
  lineFn:()=>assert.fail('unexpected Study generation'),logger:{error(){}}});
 const call=async(body,authorized=true)=>{const r=reply();await qa({method:'POST',headers:authorized?{authorization:'Bearer lyrica_s_test'}:{},body},r);return r;};
 const before=await ledger(db),artifact={action:'prepared_artifact',...pinned(b,p),artifactID:b.artifacts[0].id};
 assert.equal((await call(artifact,false)).code,401);
 assert.equal(calls,0);
 assert.equal((await call({action:'prepared_lookup',variant:b.variants[0],use:'read'})).body.edition.editionID,b.editionID);
 const served=await call(artifact);
 assert.equal(served.code,200);assert.deepEqual(served.body.artifact,b.artifacts[0]);
 assert.deepEqual(await ledger(db),before);
 await preparedStore.withdraw(b.editionID,p.generation);
 assert.equal((await call(artifact)).body.code,'prepared_unavailable');
});

test('a shared licensed grant honors a local slug withdrawal even for a different edition ID',async t=>{
 const {preparedStore}=await setup(t);
 const {licensedReadingFixture}=await import('../helpers/licensed-reading.js');
 const {readPreparedContent}=await import('../../api/utils/prepared-editions/shared.js');
 const remote=await licensedReadingFixture(),local=await licensedReadingFixture('b'.repeat(64));
 const ask={action:'prepared_grant',...pinned(remote,{generation:'20'})};
 let calls=0;
 const read=async()=>{calls++;return {state:'ready'};};
 const lookup={action:'prepared_reading',songID:remote.songID};
 assert.equal((await readPreparedContent(lookup,{store:preparedStore,read})).state,'ready');
 assert.equal((await readPreparedContent(ask,{store:preparedStore,read})).state,'ready');
 const publication=await preparedStore.publish(local);
 await assert.rejects(readPreparedContent(ask,{store:preparedStore,read}),{code:'publication_changed'});
 await preparedStore.withdraw(local.editionID,publication.generation);
 await assert.rejects(readPreparedContent(ask,{store:preparedStore,read}),{code:'prepared_unavailable'});
 await assert.rejects(readPreparedContent(lookup,{store:preparedStore,read}),{code:'prepared_unavailable'});
 assert.equal(calls,2);
});

test('same-generation renewal is lean without weakening the legacy or withdrawal checks',async t=>{
 const {preparedStore,call}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 const body={action:'prepared_grant',...pinned(b,p,{variant:b.variants[0]})};
 const legacy=await call(body);assert.equal(legacy.code,200);
 assert.equal(legacy.body.artifacts.length,b.artifacts.length);
 const edition=preparedStore.edition.bind(preparedStore);
 let loadedDescriptors;
 preparedStore.edition=async(id,options)=>{
  const row=await edition(id,options);
  loadedDescriptors=Object.hasOwn(row?.bundle??{},'artifacts');
  return row;
 };
 const lean=await call({...body,reuseArtifacts:true});
 assert.equal(lean.code,200);
 assert.equal(loadedDescriptors,false);
 assert.equal(lean.body.artifactsUnchanged,true);
 assert.equal('artifacts' in lean.body,false);
 for(const k of ['editionID','generation','documentID','sourceHash','use','onlineRequired'])
  assert.equal(lean.body.grant[k],legacy.body.grant[k]);
 assert.equal((await call({...body,reuseArtifacts:true,generation:'999'})).body.code,'publication_changed');
 assert.equal((await call({...body,reuseArtifacts:'true'})).code,400);
 assert.equal((await call({...body,reuseArtifacts:true},false)).code,401);
 const artifact=await call({...body,action:'prepared_artifact',artifactID:b.artifacts[0].id});
 assert.equal(artifact.code,200);assert.deepEqual(artifact.body.artifact,b.artifacts[0]);
 await preparedStore.withdraw(b.editionID,p.generation);
 assert.equal((await call({...body,reuseArtifacts:true})).body.code,'prepared_unavailable');
});

test('every renewal refusal is the same with and without the lean opt-in',async t=>{
 const {artifact}=await import('../../api/utils/prepared-editions/core.js');
 const refusals={
  'stale generation':async({b,p})=>pinned(b,{generation:String(Number(p.generation)+1)}),
  'wrong variant':async({b,p})=>pinned(b,p,{variant:{...b.variants[0],storefront:'de'}}),
  'play without a variant':async({b,p})=>pinned(b,p,{use:'play'}),
  'withdrawn':async({b,p,preparedStore})=>{await preparedStore.withdraw(b.editionID,p.generation);return pinned(b,p,{variant:b.variants[0]});},
  'territorial rights':async({b,p,db})=>{
   await db.query(`UPDATE prepared_editions SET bundle=jsonb_set(jsonb_set(bundle,'{rights,worldwide}','false'),'{rights,territories}','["CA"]') WHERE edition_id=$1`,[b.editionID]);
   return pinned(b,p,{variant:b.variants[0]});
  },
  'expired rights':async({b,p,db})=>{
   await db.query(`UPDATE prepared_editions SET bundle=jsonb_set(bundle,'{rights,expiresAt}','"2001-01-01T00:00:00.000Z"') WHERE edition_id=$1`,[b.editionID]);
   return pinned(b,p,{variant:b.variants[0]});
  },
  'superseded edition':async({b,p,preparedStore})=>{
   const changed=bundle();changed.artifacts[0].content.readingRevision='c'.repeat(64);
   changed.artifacts[0]=artifact('document',changed.artifacts[0].content);
   changed.coverage.requiredArtifactIDs=changed.artifacts.map(a=>a.id);changed.editionID=editionIdentity(changed);
   await preparedStore.publish(changed,{expectedHead:p.generation});
   return pinned(b,p,{variant:b.variants[0]});
  },
 };
 for(const [name,refuse] of Object.entries(refusals)){
  const {db,preparedStore,call}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
  const body={action:'prepared_grant',...await refuse({b,p,db,preparedStore})};
  const full=await call(body),lean=await call({...body,reuseArtifacts:true});
  assert.notEqual(full.code,200,name);
  assert.deepEqual([lean.code,lean.body?.code,lean.body?.artifactsUnchanged],[full.code,full.body?.code,undefined],name);
 }
});
