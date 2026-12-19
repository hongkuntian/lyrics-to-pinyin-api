import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {libraryDB,source} from '../helpers/library-db.js';
import {createSongLibraryService,createSongLibraryHandler} from '../../api/song-library.js';
import {recordSourceFeedback,sourceFeedbackReport} from '../../api/utils/song-library/source-feedback.js';
import {makeSelectedDocument,selectedTextHash} from '../../api/utils/song-library/selected-source.js';
import {migrateLibrary,migrationNames} from '../../scripts/library-migrations.js';
import {verifyBuildSchema} from '../../scripts/vercel-library-build.js';
import {replayMembershipRoleGrants} from '../../scripts/membership-role-grants.js';

// Contract: SONG_LIBRARY.md, "Lyric source feedback". Real handler and store on PGlite.
const migration='046-lyric-source-feedback.sql',table='public.lyric_source_feedback_totals';
const reply=()=>({code:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
const totals=async db=>(await db.query(`SELECT document_id,shown::int AS shown,kept_timing::int AS kept_timing,kept_words::int AS kept_words
  FROM lyric_source_feedback_totals ORDER BY document_id`)).rows;
const recording={catalog_id:'123',artist:'Test artist',title:'Original test song',duration:12};

async function setup(t) {
  const {db,store}=await libraryDB();t.after(()=>db.close());
  const handler=createSongLibraryService({store,selectionRevision:'test',loadLyrics:async()=>structuredClone(source.response),
    generateFn:()=>assert.fail('generation'),apiKey:'test',waitUntilFn:()=>{},logger:{error(){}}});
  const call=async(body,token='token-a')=>{const res=reply();await handler({method:'POST',lyricaUser:await store.authenticate(token),body},res);return res;};
  const {document}=(await call({action:'lyrics',recording})).body;
  assert.match(document.id,/^[a-f0-9]{64}$/);
  return {db,store,call,document};
}

test('shown and kept totals accumulate per automatic document across accounts, with nothing about the caller stored',async t=>{
  const {db,call,document}=await setup(t);
  const event=fields=>({action:'source_feedback',documentID:document.id,sourceHash:document.sourceHash,...fields});
  const recorded=async(body,token)=>{const res=await call(body,token);assert.equal(res.code,200,JSON.stringify(res.body));
    assert.equal(res.headers['Cache-Control'],'private, no-store');assert.deepEqual(res.body,{version:1,state:'recorded'});};
  await recorded(event({shown:true}),'token-a');
  await recorded(event({shown:true}),'token-b');
  await recorded(event({kept:'words'}),'token-a');
  await recorded(event({kept:'timing'}),'token-b');
  await recorded(event({kept:'words'}),'token-b');
  assert.deepEqual(await totals(db),[{document_id:document.id,shown:2,kept_timing:1,kept_words:2}]);
  // Concurrent reports all count.
  await Promise.all(Array.from({length:8},(_,i)=>recorded(event(i%2?{shown:true}:{kept:'timing'}),i%2?'token-a':'token-b')));
  assert.deepEqual(await totals(db),[{document_id:document.id,shown:6,kept_timing:5,kept_words:2}]);
  assert.deepEqual((await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='lyric_source_feedback_totals' ORDER BY ordinal_position")).rows
    .map(row=>row.column_name),['document_id','shown','kept_timing','kept_words']);
  const stored=JSON.stringify((await db.query('SELECT * FROM lyric_source_feedback_totals')).rows);
  for(const secret of ['reader-a','reader-b','token-a','token-b','Test artist','把今天'])assert.equal(stored.includes(secret),false,secret);
  // Recording feedback starts no lookup, generation or spend.
  for(const table of ['translation_jobs','correction_reports','library_spend_operations'])
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,0,table);
});

test('malformed events, unknown or private documents and changed content record nothing',async t=>{
  const {db,store,call,document}=await setup(t);
  const base={action:'source_feedback',documentID:document.id,sourceHash:document.sourceHash};
  for(const body of [{action:'source_feedback'},{...base},{...base,shown:true,kept:'words'},{...base,shown:false},{...base,kept:'other'},
    {...base,shown:true,query:'Original test song'},{...base,kept:'words',provider:'lrclib'},{...base,kept:'words',itemID:'123'},
    {...base,shown:true,userID:'reader-a'},{...base,shown:true,lines:['x']},{...base,documentID:'doc-one',shown:true},{...base,sourceHash:'',shown:true}]) {
    const res=await call(body);
    assert.equal(res.code,400,JSON.stringify(body));assert.deepEqual(res.body,{version:1,code:'invalid_request'});
  }
  const absent=await call({...base,documentID:'f'.repeat(64),shown:true});
  assert.equal(absent.code,404);assert.deepEqual(absent.body,{version:1,code:'document_not_found'});
  const changed=await call({...base,sourceHash:'0'.repeat(64),kept:'timing'});
  assert.equal(changed.code,409);assert.deepEqual(changed.body,{version:1,code:'source_changed'});
  // A selected source is a private document: even its owner gets no totals for it.
  const lines=[{text:'Sing the exact source words.',timestamp:3}];
  const selected=await makeSelectedDocument({provider:'lrclib',itemID:'123',title:'Source title',artist:'Source artist',album:'Source album',duration:180,lines},
    {provider:'lrclib',itemID:'123',expectedTextHash:selectedTextHash(lines)},{analyzeLanguageFn:()=>({primary:'en',pronunciation_language:null})});
  await store.saveSelectedDocument(selected,'reader-a');
  for(const token of ['token-a','token-b']) {
    const res=await call({action:'source_feedback',documentID:selected.id,sourceHash:selected.sourceHash,kept:'words'},token);
    assert.equal(res.code,404,token);assert.deepEqual(res.body,{version:1,code:'document_not_found'});
  }
  assert.deepEqual(await totals(db),[]);
});

test('feedback sits behind the app session and the per-account rate limit',async t=>{
  const {db,store}=await libraryDB();t.after(()=>db.close());
  const authStore={authenticate:async token=>{assert.equal(token,'lyrica_s_session');return {id:'reader-a'};},limit:async()=>assert.fail('refresh limit')};
  const handler=createSongLibraryHandler({store,authStore,logger:{error(){}},selectionRevision:'test',loadLyrics:async()=>structuredClone(source.response),waitUntilFn:()=>{}});
  const post=async(body,authorization)=>{const res=reply();await handler({method:'POST',headers:authorization?{authorization}:{},body},res);return res;};
  const {document}=(await post({action:'lyrics',recording},'Bearer lyrica_s_session')).body;
  const body={action:'source_feedback',documentID:document.id,sourceHash:document.sourceHash,shown:true};
  for(const authorization of [undefined,'Bearer token-a'])assert.equal((await post(body,authorization)).code,401);
  assert.deepEqual(await totals(db),[]);
  assert.deepEqual((await post(body,'Bearer lyrica_s_session')).body,{version:1,state:'recorded'});
  await db.query("INSERT INTO library_rate_windows(user_id,window_start,count) VALUES('reader-a',date_trunc('minute',now()),60),('reader-a',date_trunc('minute',now()+interval '1 minute'),60) ON CONFLICT(user_id,window_start) DO UPDATE SET count=60");
  const limited=await post(body,'Bearer lyrica_s_session');
  assert.equal(limited.code,429);assert.equal(limited.body.code,'rate_limited');
  assert.deepEqual((await totals(db)).map(row=>row.shown),[1]);
});

test('the operator report flags elevated kept rates and kept choices that reports agree with, and changes nothing',async t=>{
  const {db,document}=await setup(t);
  const ids=['1','2','3'].map(digit=>digit.repeat(64));
  for(const id of ids)await db.query(`INSERT INTO lyric_documents(id,recording_key,source_hash,selection_revision,response,structure)
    SELECT $1,recording_key,source_hash,selection_revision,response,structure FROM lyric_documents WHERE id=$2`,[id,document.id]);
  const add=(id,shown,keptTiming,keptWords)=>recordSourceFeedback(db,{documentID:id,shown,keptTiming,keptWords});
  await add(document.id,40,1,1); // 5%: below the rate
  await add(ids[0],25,1,2);      // 12%: elevated
  await add(ids[1],4,2,1);       // few showings, but a timing report agrees
  await add(ids[2],50,0,0);      // nothing kept: not listed
  await db.query(`INSERT INTO correction_reports(id,user_id,document_id,source_id,category,detail,fingerprint) VALUES
    ($1,'reader-a',$2,'L0001','timing','Lines run early.','f-1'),($3,'reader-b',$4,'L0001','translation','Meaning.','f-2')`,[randomUUID(),ids[1],randomUUID(),document.id]);
  const before=JSON.stringify((await db.query('SELECT * FROM lyric_documents ORDER BY id')).rows);
  const report=await sourceFeedbackReport(db);
  assert.deepEqual(report.thresholds,{minimumShown:20,keptRate:0.1,minimumKept:3});
  assert.equal(report.investigate,2);
  assert.deepEqual(report.documents.map(row=>[row.documentID,row.keptRate,row.reasons]),
    [[ids[1],0.75,['kept_with_reports']],[ids[0],0.12,['elevated_kept_rate']],[document.id,0.05,[]]]);
  assert.deepEqual({...report.documents[0],documentID:undefined},{documentID:undefined,title:'Original test song',artist:'Test artist',source:'test',
    shown:4,keptTiming:2,keptWords:1,lyricReports:0,timingReports:1,keptRate:0.75,reasons:['kept_with_reports']});
  assert.equal((await sourceFeedbackReport(db,{minimumShown:40,keptRate:0.05})).documents.find(row=>row.documentID===document.id).reasons[0],'elevated_kept_rate');
  assert.equal(JSON.stringify((await db.query('SELECT * FROM lyric_documents ORDER BY id')).rows),before);
});

// Migration 046 on the full registered history.
const sql=name=>readFile(new URL('../../db/'+name,import.meta.url),'utf8');
const adapter=db=>({transaction:fn=>db.transaction(tx=>fn({query:async(text,args)=>args?tx.query(text,args):(await tx.exec(text)).at(-1)}))});
const roles=['lyrica_runtime_v1','lyrica_account_v1'];
async function database(t,{withRoles=true}={}){
  const db=new PGlite();t.after(()=>db.close());
  if(withRoles)for(const role of roles)await db.exec(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
  return db;
}
const can=async(db,role,privilege)=>(await db.query('SELECT has_table_privilege($1,$2,$3) AS ok',[role,table,privilege])).rows[0].ok;

test('046 is registered once before 047, additive, and the production build requires the latest receipt',async()=>{
  assert.deepEqual(migrationNames.slice(migrationNames.indexOf(migration)),[migration,'047-prepared-artifact-indexes.sql','048-runtime-alert-grants.sql']);
  assert.equal(migrationNames.filter(name=>name.startsWith('046-')).length,1);
  const text=await sql(migration);
  assert.match(text,/^BEGIN;\n/);assert.match(text,/\nCOMMIT;\n$/);
  const statements=text.split('\n').filter(line=>!line.trim().startsWith('--')).join('\n');
  assert.doesNotMatch(statements,/\b(CASCADE|DROP|DELETE|TRUNCATE|ALTER|UPDATE(?! ON))\b/);
  const production={VERCEL:'1',VERCEL_ENV:'production'};
  await assert.rejects(verifyBuildSchema({env:production,open:()=>({query:async(_,args)=>({rows:args[0]===migrationNames.at(-1)?[]:[{name:args[0]}]}),close:async()=>{}}),log:()=>{}}),
    /library_schema_migration_required/);
});

test('the runtime login can read, insert and update the totals and nothing broader; the account login gets nothing',async t=>{
  const db=await database(t);
  const applied=await migrateLibrary(adapter(db));
  assert.deepEqual(applied.slice(applied.indexOf(migration)),[migration,'047-prepared-artifact-indexes.sql','048-runtime-alert-grants.sql']);
  for(const [privilege,allowed] of [['SELECT',true],['INSERT',true],['UPDATE',true],['DELETE',false],['TRUNCATE',false],['REFERENCES',false],['TRIGGER',false]])
    assert.equal(await can(db,'lyrica_runtime_v1',privilege),allowed,privilege);
  for(const privilege of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'])assert.equal(await can(db,'lyrica_account_v1',privilege),false,privilege);
  assert.equal((await db.query(`SELECT relacl::text AS acl FROM pg_class WHERE oid='${table}'::regclass`)).rows[0].acl.includes('=r/'),false,'no PUBLIC grant');
  const id='d'.repeat(64);
  await db.query(`INSERT INTO lyric_documents(id,recording_key,source_hash,selection_revision,response,structure) VALUES($1,'r','s','x','{}','{}')`,[id]);
  // A total belongs to a stored document and cannot go negative.
  await assert.rejects(db.query(`INSERT INTO lyric_source_feedback_totals(document_id) VALUES('${'e'.repeat(64)}')`),{code:'23503'});
  for(const column of ['shown','kept_timing','kept_words'])
    await assert.rejects(db.query(`INSERT INTO lyric_source_feedback_totals(document_id,${column}) VALUES($1,-1)`,[id]),{code:'23514'},column);
  await db.exec('SET ROLE lyrica_runtime_v1');
  try{
    const runtime={query:(text,args)=>db.query(text,args)};
    await recordSourceFeedback(runtime,{documentID:id,shown:1,keptTiming:0,keptWords:0});
    await recordSourceFeedback(runtime,{documentID:id,shown:0,keptTiming:0,keptWords:1});
    assert.deepEqual(await totals(db),[{document_id:id,shown:1,kept_timing:0,kept_words:1}]);
    await assert.rejects(db.query('DELETE FROM lyric_source_feedback_totals'),{code:'42501'});
    await assert.rejects(db.query('TRUNCATE lyric_source_feedback_totals'),{code:'42501'});
  }finally{await db.exec('RESET ROLE');}
  // A rerun of the file keeps every total.
  await db.exec(await sql(migration));
  assert.deepEqual(await totals(db),[{document_id:id,shown:1,kept_timing:0,kept_words:1}]);
  assert.deepEqual(await migrateLibrary(adapter(db)),[]);
});

test('a runtime login provisioned after 046 gets the same three rights from the role replay',async t=>{
  const db=await database(t,{withRoles:false});await migrateLibrary(adapter(db));
  assert.equal((await db.query(`SELECT relacl::text AS acl FROM pg_class WHERE oid='${table}'::regclass`)).rows[0].acl,null);
  for(const role of roles)await db.exec(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
  const replay={query:text=>db.exec(text)};
  await replayMembershipRoleGrants(replay);await replayMembershipRoleGrants(replay);
  for(const [privilege,allowed] of [['SELECT',true],['INSERT',true],['UPDATE',true],['DELETE',false],['TRUNCATE',false]])
    assert.equal(await can(db,'lyrica_runtime_v1',privilege),allowed,privilege);
  for(const privilege of ['SELECT','INSERT','UPDATE'])assert.equal(await can(db,'lyrica_account_v1',privilege),false,privilege);
});
