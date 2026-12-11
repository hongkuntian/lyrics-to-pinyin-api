// Build-only administration: no HTTP endpoint and no exported credentials.
import {open} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {runEvaluation} from './evaluate-multilingual.js';
import {evaluateContentInBuild} from './content-quality-build.mjs';
import {pathToFileURL} from 'node:url';
import {environmentLanguagePolicy} from '../api/utils/song-library/languages.js';
import {database} from '../api/utils/song-library/database.js';
import {migrateLibrary,migrationNames} from './library-migrations.js';
import {migrateSourceContent} from './migrate-source-content.js';
import {repairTranslationReuse} from './repair-translation-reuse.js';

export function languagePolicyFingerprint(env=process.env) {
  const policy=environmentLanguagePolicy(env);
  const fingerprint=list=>({count:list.length,sha256:createHash('sha256').update(JSON.stringify(list)).digest('hex')});
  return {event:'language_policy_fingerprint',translation:fingerprint(policy.translation),explanation:fingerprint(policy.explanation)};
}

export function buildFailureCode(error) {
  const allowed=new Set(['migration_changed','library_schema_migration_required','invalid_language_policy',
    'library_not_configured','migration_requires_production_build','evaluation_only_complete','ETIMEDOUT','ENOTFOUND','ECONNREFUSED','ECONNRESET']);
  if(allowed.has(error?.code))return error.code;
  if(allowed.has(error?.message))return error.message;
  // PostgreSQL SQLSTATE is safe diagnostic classification; never emit its
  // message/detail, a connection string or arbitrary exception properties.
  if(typeof error?.code==='string'&&/^[0-9]{2}[A-Z0-9]{3}$/.test(error.code))return error.code;
  return 'build_preflight_failed';
}

export async function verifyBuildSchema({env=process.env,open=database,migrate=migrateLibrary,migrateSources=migrateSourceContent,repairTranslations=repairTranslationReuse,log=console.log}={}) {
  const requested=env.LYRICA_LIBRARY_MIGRATE_ON_BUILD==='1';
  const production=env.VERCEL==='1'&&env.VERCEL_ENV==='production';
  if(requested&&!production)throw new Error('migration_requires_production_build');
  if(!production)return;
  const policy=environmentLanguagePolicy(env);
  let db;
  try {
    db=open(env);
    if(requested){
      const applied=await migrate(db);
      log(JSON.stringify({event:'library_migrations_applied',migrations:applied}));
      const sources=await migrateSources(db);
      log(JSON.stringify({event:'library_sources_migrated',...sources}));
      const reuse=await repairTranslations(db);
      log(JSON.stringify({event:'library_translations_repaired',indexed:reuse.indexed,recovered:reuse.recovered,deferred:reuse.deferred.length}));
    }
    const {rows}=await db.query('SELECT name FROM library_schema_migrations WHERE name=$1',[migrationNames.at(-1)]);
    if(!rows.length)throw new Error('library_schema_migration_required');
    log(JSON.stringify({event:'library_schema_ready',migration:migrationNames.at(-1),translationDirections:policy.translation,explanationDirections:policy.explanation}));
  } finally {await db?.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  // The packaging wrapper discards a preflight's stdout and reports only
  // stderr of a failed step, so an evaluation-only build logs records there.
  const evaluationOnly=process.env.LYRICA_EVALUATION_ONLY_BUILD==='1',log=evaluationOnly?console.error:console.log;
  try {
    await verifyBuildSchema({log});
    await evaluateContentInBuild();
    if(process.env.LYRICA_MULTILINGUAL_EVALUATE_ON_BUILD==='1') {
      if(process.env.VERCEL!=='1'||process.env.VERCEL_ENV!=='production')throw new Error('evaluation_requires_production_build');
      // Vercel's legacy multi-function builder can invoke this hook repeatedly.
      // One build container evaluates once; other invocations leave it alone.
      const claim=await open('/tmp/lyrica-multilingual-evaluation.lock','wx').catch(error=>{if(error.code!=='EEXIST')throw error;});
      if(claim){await claim.close();await runEvaluation(process.env,log);}
    }
    if(evaluationOnly||process.env.VERCEL==='1'&&process.env.VERCEL_ENV==='production') {
      log(JSON.stringify(languagePolicyFingerprint()));
    }
    // An evaluation-only build must never become a promotable deployment.
    if(evaluationOnly)throw new Error('evaluation_only_complete');
  }
  catch(error) {console.error(JSON.stringify({event:'library_build_failed',code:buildFailureCode(error)}));process.exitCode=1;}
}
