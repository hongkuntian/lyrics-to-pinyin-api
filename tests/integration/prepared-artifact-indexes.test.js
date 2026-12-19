import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {libraryDB} from '../helpers/library-db.js';
import {bundle} from '../helpers/prepared-edition.js';
import {PreparedEditionStore} from '../../api/utils/prepared-editions/store.js';
import {ARTIFACT_INDEX_FORMAT,actionKey} from '../../api/utils/prepared-editions/artifact-index.js';
import {createSongLibraryHandler} from '../../api/song-library.js';
import {migrationNames,migrateLibrary} from '../../scripts/library-migrations.js';
import {verifyBuildSchema} from '../../scripts/vercel-library-build.js';

// Contract: PREPARED_EDITIONS.md, "Compact first-open listing". Real handler and store on PGlite.
const migration='047-prepared-artifact-indexes.sql';
const sql=name=>readFile(new URL('../../db/'+name,import.meta.url),'utf8');
const reply=()=>({code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
async function setup(t,{indexes=true}={}){
 const {db,store}=await libraryDB();t.after(()=>db.close());
 await db.exec(await sql('041-prepared-editions.sql'));
 if(indexes)await db.exec(await sql(migration));
 const preparedStore=new PreparedEditionStore(store.db);
 const queries=[];
 const query=preparedStore.db.query.bind(preparedStore.db);
 preparedStore.db={...preparedStore.db,query:(text,...args)=>{queries.push(text);return query(text,...args);}};
 const handler=createSongLibraryHandler({store,preparedStore,authStore:{authenticate:async()=>({id:'reader-a',isGuest:true})},
  loadLyrics:()=>assert.fail('lyric acquisition'),generateFn:()=>assert.fail('paid translation'),explainFn:()=>assert.fail('paid study'),
  translationAccess:()=>assert.fail('unlock'),waitUntilFn:()=>assert.fail('background work'),logger:{error(){}}});
 const call=async(body,authorized=true)=>{const r=reply();await handler({method:'POST',headers:authorized?{authorization:'Bearer lyrica_s_test_session'}:{},body},r);return r;};
 return {db,preparedStore,call,queries};
}
const pinned=(b,p,extra={})=>({editionID:b.editionID,generation:p.generation,use:'read',...extra});
const compact={artifactIndex:ARTIFACT_INDEX_FORMAT};
// Decode a compact listing the way a native client does.
function resolve(index){
 const raw=Buffer.from(index.entries,'base64'),ids=new Map();
 for(let i=0;i<index.count;i++)ids.set(raw.toString('hex',i*64,i*64+32),raw.toString('hex',i*64+32,i*64+64));
 return ids;
}
const sameIDs=(full,index)=>{
 const ids=resolve(index);
 assert.equal(ids.size,full.length);
 for(const item of full)assert.equal(ids.get(actionKey(item)),item.id,item.kind);
 assert.deepEqual(index.translations,full.filter(a=>a.kind==='translation'));
};
const withoutExpiry=body=>({...body,grant:{...body.grant,expiresAt:undefined}});

test('an opted-in first open reads and serves the compact listing, resolving every artifact to its full-listing ID',async t=>{
 const {preparedStore,call,queries}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 assert.deepEqual(p.artifactIndex,{format:ARTIFACT_INDEX_FORMAT,count:b.artifacts.length});
 const lookup={action:'prepared_lookup',variant:b.variants[0],use:'read'},grant={action:'prepared_grant',...pinned(b,p,{variant:b.variants[1]??b.variants[0]})};
 for(const body of [lookup,grant]){
  const full=await call(body);
  queries.length=0;
  const lean=await call({...body,...compact});
  assert.equal(lean.code,200);assert.equal(lean.headers['Cache-Control'],'private, no-store');
  assert.equal('artifacts' in lean.body,false);
  sameIDs(full.body.artifacts,lean.body.artifactIndex);
  // Everything else in the reply is the reply a full first open gets.
  const {artifactIndex,...rest}=lean.body,{artifacts,...expected}=full.body;
  assert.deepEqual(withoutExpiry(rest),withoutExpiry(expected));
  // Neither full read (lookup or edition, `|| jsonb_build_object('artifacts', …)`) runs.
  assert.ok(queries.some(text=>/prepared_edition_indexes/.test(text)));
  for(const text of queries)assert.doesNotMatch(text,/\|\|\s*jsonb_build_object\('artifacts'/);
 }
 // Each artifact read and the lean renewal are unchanged by the first open's listing.
 const ids=resolve((await call({...grant,...compact})).body.artifactIndex);
 for(const a of b.artifacts.slice(0,4)){
  const id=ids.get(actionKey(a));
  assert.deepEqual((await call({...grant,action:'prepared_artifact',artifactID:id})).body.artifact,a);
 }
 const renewed=await call({...grant,reuseArtifacts:true});
 assert.equal(renewed.body.artifactsUnchanged,true);
});

test('without the opt-in every reply and database read is the full listing it was before',async t=>{
 const {preparedStore,call,queries}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 const {preparedStore:older,call:olderCall}=await setup(t,{indexes:false}),q=await older.publish(b);
 assert.equal(q.artifactIndex,undefined);
 queries.length=0;
 for(const body of [{action:'prepared_lookup',variant:b.variants[0],use:'read'},{action:'prepared_grant',...pinned(b,p)}]){
  const now=await call(body),before=await olderCall(body.action==='prepared_grant'?{...body,generation:q.generation}:body);
  assert.deepEqual(withoutExpiry(now.body),withoutExpiry({...before.body,...(before.body.edition?{edition:{...before.body.edition,generation:p.generation}}:{}),
   grant:{...before.body.grant,generation:p.generation}}));
  assert.deepEqual(now.body.artifacts,b.artifacts.map(({id,kind,selector})=>({id,kind,selector})));
 }
 for(const text of queries)assert.doesNotMatch(text,/prepared_edition_indexes/);
});

test('an edition without a stored listing, or a database before 047, answers the opt-in in full',async t=>{
 const {db,preparedStore,call}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 await db.query('DELETE FROM prepared_edition_indexes');
 const lookup={action:'prepared_lookup',variant:b.variants[0],use:'read'};
 const full=(await call(lookup)).body.artifacts;
 assert.deepEqual((await call({...lookup,...compact})).body.artifacts,full);
 assert.deepEqual((await call({action:'prepared_grant',...pinned(b,p),...compact})).body.artifacts,full);
 const {preparedStore:older,call:olderCall}=await setup(t,{indexes:false}),q=await older.publish(b);
 assert.deepEqual((await olderCall({...lookup,...compact})).body.artifacts,full);
 assert.deepEqual((await olderCall({action:'prepared_grant',...pinned(b,q),...compact})).body.artifacts,full);
});

test('a stored listing that no longer matches its edition is never served',async t=>{
 const {db,preparedStore,call}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 const grant={action:'prepared_grant',...pinned(b,p),...compact};
 const stored=(await db.query('SELECT entries,translations FROM prepared_edition_indexes')).rows[0];
 const raw=Buffer.from(stored.entries,'base64'),swapped=Buffer.from(raw);
 raw.copy(swapped,32,96,128);raw.copy(swapped,96,32,64);
 await db.query('UPDATE prepared_edition_indexes SET entries=$1',[swapped.toString('base64')]);
 const full=b.artifacts.map(({id,kind,selector})=>({id,kind,selector}));
 assert.deepEqual((await call(grant)).body.artifacts,full);
 await db.query('UPDATE prepared_edition_indexes SET entries=$1,translations=$2',[stored.entries,JSON.stringify(stored.translations.map((t,i)=>i?t:{...t,id:stored.translations[1].id}))]);
 assert.deepEqual((await call(grant)).body.artifacts,full);
 await db.query('UPDATE prepared_edition_indexes SET translations=$1',[JSON.stringify(stored.translations)]);
 assert.ok((await call(grant)).body.artifactIndex);
 // The table refuses a listing whose length disagrees with its count.
 await assert.rejects(db.query('UPDATE prepared_edition_indexes SET artifact_count=artifact_count+1'),{code:'23514'});
});

test('the opt-in never changes a denial: withdrawal, stale generation, variant and malformed requests',async t=>{
 const {preparedStore,call}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 const lookup={action:'prepared_lookup',variant:b.variants[0],use:'read',...compact},grant={action:'prepared_grant',...pinned(b,p),...compact};
 assert.equal((await call(lookup,false)).code,401);
 for(const body of [{...grant,artifactIndex:'action-sha256-2'},{...grant,artifactIndex:true},{...grant,reuseArtifacts:true},
  {...grant,action:'prepared_artifact',artifactID:b.artifacts[0].id},{action:'prepared_starters',languages:['cmn'],...compact}])
  assert.equal((await call(body)).body.code,'invalid_request',JSON.stringify(body));
 assert.equal((await call({...grant,generation:'999'})).body.code,'publication_changed');
 assert.equal((await call({...grant,use:'play'})).body.code,'invalid_request');
 assert.equal((await call({...grant,use:'play',variant:{...b.variants[0],catalogID:'1'}})).body.code,'variant_unavailable');
 assert.equal((await call({...lookup,variant:{...b.variants[0],catalogID:'1'}})).body.state,'unprepared');
 await preparedStore.withdraw(b.editionID,p.generation);
 assert.equal((await call(grant)).body.code,'prepared_unavailable');
 assert.equal((await call(lookup)).body.code,'prepared_unavailable');
});

test('a licensed reading answers the opt-in the same way',async t=>{
 const {preparedStore,call}=await setup(t);
 const {licensedReadingFixture}=await import('../helpers/licensed-reading.js');
 const r=await licensedReadingFixture(),p=await preparedStore.publish(r);
 const full=await call({action:'prepared_reading',songID:r.songID}),lean=await call({action:'prepared_reading',songID:r.songID,...compact});
 assert.ok(p.artifactIndex);
 sameIDs(full.body.artifacts,lean.body.artifactIndex);assert.equal('artifacts' in lean.body,false);
 const {artifactIndex,artifacts:leanArtifacts,...leanRest}=lean.body,{artifacts,...fullRest}=full.body;
 assert.deepEqual(withoutExpiry(leanRest),withoutExpiry(fullRest));
 const grant=await call({action:'prepared_grant',editionID:r.editionID,generation:p.generation,use:'read',songID:r.songID,...compact});
 assert.equal(grant.code,200);
});

test('the owner backfill lists earlier editions once, and skips withdrawn ones',async t=>{
 const {db,preparedStore,call}=await setup(t,{indexes:false});
 // Publishing the replacement withdraws the earlier edition of the same recording.
 const other=bundle({duration:12}),o=await preparedStore.publish(other);
 const b=bundle(),p=await preparedStore.publish(b,{expectedHead:o.generation});
 assert.equal((await preparedStore.lookup(other.variants[0])).bundle.editionID,b.editionID);
 await db.exec(await sql(migration));
 const lookup={action:'prepared_lookup',variant:b.variants[0],use:'read',...compact};
 assert.ok((await call(lookup)).body.artifacts);
 assert.deepEqual(await preparedStore.indexEditions(),{format:ARTIFACT_INDEX_FORMAT,indexed:[{editionID:b.editionID,count:b.artifacts.length}],full:[]});
 assert.deepEqual(await preparedStore.indexEditions(),{format:ARTIFACT_INDEX_FORMAT,indexed:[],full:[]});
 const lean=(await call(lookup)).body;
 sameIDs(b.artifacts.map(({id,kind,selector})=>({id,kind,selector})),lean.artifactIndex);
});

test('the Sandbox bridge forwards the opt-in and retries an older publisher without it, never a denial',async t=>{
 const {preparedStore}=await setup(t),b=bundle(),p=await preparedStore.publish(b);
 const {createSharedPreparedHandler}=await import('../../api/shared-prepared-content.js');
 const {sharedPreparedReader,readPreparedContent}=await import('../../api/utils/prepared-editions/shared.js');
 const token='a'.repeat(64),env={LYRICA_STORE_ENVIRONMENT:'Sandbox',LYRICA_SHARED_PREPARED_TOKEN:token,LYRICA_SHARED_PREPARED_URL:'https://published.example/api/shared-prepared-content'};
 const publisher=createSharedPreparedHandler({env:{LYRICA_SHARED_PREPARED_TOKEN:token},store:preparedStore});
 const sent=[];
 const reader=older=>sharedPreparedReader(env,async(_,options)=>{
  const body=JSON.parse(options.body);sent.push(body);
  if(older&&body.artifactIndex)return Response.json({version:1,code:'invalid_request'},{status:400});
  const r=reply();await publisher({method:'POST',headers:{authorization:options.headers.Authorization},body},r);
  return Response.json(r.body,{status:r.code});
 });
 const empty={all:async()=>[],lookup:async()=>null,lookupReading:async()=>null,edition:async()=>null,editionListing:async()=>null};
 const grant={action:'prepared_grant',...pinned(b,p),...compact};
 sameIDs(b.artifacts.map(({id,kind,selector})=>({id,kind,selector})),(await readPreparedContent(grant,{store:empty,read:reader(false)})).artifactIndex);
 sent.length=0;
 assert.equal((await readPreparedContent(grant,{store:empty,read:reader(true)})).artifacts.length,b.artifacts.length);
 assert.deepEqual(sent.map(s=>'artifactIndex' in s),[true,false]);
 sent.length=0;
 await assert.rejects(readPreparedContent({...grant,generation:'999'},{store:empty,read:reader(false)}),{code:'publication_changed'});
 assert.equal(sent.length,1);
});

test('047 is registered once before 048, additive, read-only at runtime, and the production build requires the latest receipt',async t=>{
 assert.deepEqual(migrationNames.slice(migrationNames.indexOf(migration)),[migration,'048-runtime-alert-grants.sql']);
 assert.equal(migrationNames.filter(name=>name.startsWith('047-')).length,1);
 const text=await sql(migration);
 assert.match(text,/^BEGIN;\n/);assert.match(text,/\nCOMMIT;\n$/);
 // Privilege lists aside, the file only creates.
 const statements=text.split('\n').filter(line=>!/^\s*(--|GRANT |REVOKE )/.test(line)).join('\n');
 assert.doesNotMatch(statements,/\b(CASCADE|DROP|DELETE|TRUNCATE|ALTER|UPDATE|INSERT)\b/);
 await assert.rejects(verifyBuildSchema({env:{VERCEL:'1',VERCEL_ENV:'production'},open:()=>({query:async(_,args)=>({rows:args[0]===migrationNames.at(-1)?[]:[{name:args[0]}]}),close:async()=>{}}),log:()=>{}}),
  /library_schema_migration_required/);
 const {PGlite}=await import('@electric-sql/pglite');
 const adapter=db=>({transaction:fn=>db.transaction(tx=>fn({query:async(q,args)=>args?tx.query(q,args):(await tx.exec(q)).at(-1)}))});
 const can=async(db,p)=>(await db.query('SELECT has_table_privilege($1,$2,$3) AS ok',['lyrica_runtime_v1','prepared_edition_indexes',p])).rows[0].ok;
 for(const late of [false,true]){
  const db=new PGlite();t.after(()=>db.close());
  if(!late)await db.exec('CREATE ROLE lyrica_runtime_v1 NOLOGIN');
  assert.equal((await migrateLibrary(adapter(db))).at(-2),migration);
  if(late){
   await db.exec('CREATE ROLE lyrica_runtime_v1 NOLOGIN');
   const {replayMembershipRoleGrants}=await import('../../scripts/membership-role-grants.js');
   await replayMembershipRoleGrants({query:q=>db.exec(q)});
  }
  assert.equal(await can(db,'SELECT'),true);
  for(const p of ['INSERT','UPDATE','DELETE','TRUNCATE'])assert.equal(await can(db,p),false,p);
  await db.exec(text);
  assert.deepEqual(await migrateLibrary(adapter(db)),[]);
 }
});
