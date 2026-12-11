import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyBuildSchema,buildFailureCode,languagePolicyFingerprint} from '../../scripts/vercel-library-build.js';
import {migrationNames} from '../../scripts/library-migrations.js';
const production={VERCEL:'1',VERCEL_ENV:'production'};
test('build failure classification reports schema codes without credential-bearing exception details',()=>{
 assert.equal(buildFailureCode(Object.assign(new Error('secret database connection URL'),{code:'42501',detail:'never-log-secret'})),'42501');
 assert.equal(buildFailureCode(new Error('migration_changed')),'migration_changed');
 assert.equal(buildFailureCode(Object.assign(new Error('secret'),{code:'arbitrary-secret-value'})),'build_preflight_failed');
});
test('local and preview builds never access the production database',async()=>{
 for(const env of [{},{VERCEL:'1',VERCEL_ENV:'preview'}])await verifyBuildSchema({env,open:()=>assert.fail('database access')});
 await assert.rejects(verifyBuildSchema({env:{LYRICA_LIBRARY_MIGRATE_ON_BUILD:'1'},open:()=>assert.fail('database access')}),/migration_requires_production_build/);
});
test('normal production build checks schema without applying migrations',async()=>{
 let closed=0;
 await verifyBuildSchema({env:production,open:()=>({query:async(sql,args)=>{assert.deepEqual(args,[migrationNames.at(-1)]);return {rows:[{name:args[0]}]};},close:async()=>closed++}),migrate:()=>assert.fail('migration'),log:()=>{}});
 assert.equal(closed,1);
});
test('missing schema fails the build and releases its connection',async()=>{
 let closed=0;
 await assert.rejects(verifyBuildSchema({env:production,open:()=>({query:async()=>({rows:[]}),close:async()=>closed++}),log:()=>{}}),/library_schema_migration_required/);
 assert.equal(closed,1);
});
test('explicit production migration runs before readiness check and logs only receipt names',async()=>{
 const events=[];
 await verifyBuildSchema({env:{...production,LYRICA_LIBRARY_MIGRATE_ON_BUILD:'1'},open:()=>({query:async()=>{events.push('verify');return {rows:[{}]};},close:async()=>events.push('close')}),
  migrate:async()=>{events.push('migrate');return [migrationNames.at(-1)];},migrateSources:async()=>{events.push('sources');return {migrated:2};},repairTranslations:async()=>{events.push('reuse');return {indexed:3,recovered:1,deferred:[]};},log:message=>{assert.ok(!message.includes('postgres'));events.push('log');}});
 assert.deepEqual(events,['migrate','log','sources','log','reuse','log','verify','log','close']);
});
test('migration errors never continue to readiness and still close',async()=>{
 let closed=0;
 await assert.rejects(verifyBuildSchema({env:{...production,LYRICA_LIBRARY_MIGRATE_ON_BUILD:'1'},open:()=>({query:()=>assert.fail('query'),close:async()=>closed++}),migrate:async()=>{throw new Error('migration_changed');},log:()=>assert.fail('log')}),/migration_changed/);
 assert.equal(closed,1);
});

test('production admission is validated before database access and recorded without secrets',async()=>{
 await assert.rejects(verifyBuildSchema({env:{...production,LYRICA_TRANSLATION_DIRECTIONS:'invalid'},open:()=>assert.fail('database access')}),{code:'invalid_language_policy'});
 const events=[];
 await verifyBuildSchema({env:{...production,LYRICA_TRANSLATION_DIRECTIONS:'["*:en","en:fr"]',LYRICA_EXPLANATION_DIRECTIONS:'["*:en"]',OPENAI_API_KEY:'never-log-this'},
  open:()=>({query:async()=>({rows:[{}]}),close:async()=>{}}),log:s=>events.push(JSON.parse(s))});
 assert.deepEqual(events[0].translationDirections,['*:en','en:fr']);
 assert.deepEqual(events[0].explanationDirections,['*:en']);
 assert.ok(!JSON.stringify(events).includes('never-log-this'));
});

test('policy fingerprint records the ordered production direction lists without their values',()=>{
 const env={LYRICA_TRANSLATION_DIRECTIONS:' [ "*:en", "ar:fr" ] ',LYRICA_EXPLANATION_DIRECTIONS:'["*:en"]'};
 assert.deepEqual(languagePolicyFingerprint(env),{
  event:'language_policy_fingerprint',
  translation:{count:2,sha256:'9a48e762228bc9cfca1ee95345db6f39c23a74cbcc3b9be5477fd2fee05e9728'},
  explanation:{count:1,sha256:'e772162455f7a96ffc12445ef932da2b57b4783c31d0e987e1ffe6877458d91a'},
 });
});
