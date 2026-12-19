import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

export const migrationNames=['001-song-library.sql','002-dashboard-views.sql','003-correction-foundation.sql','004-correction-dashboard.sql','005-correction-batches.sql','006-batch-dashboard.sql','007-correction-publication.sql','008-publication-dashboard.sql','009-study-explanations.sql','010-dashboard-controls.sql','011-operational-alerts.sql','012-multilingual-content.sql','013-pronunciation-aids.sql','014-lyric-source-refresh.sql','015-gpt6-luna.sql','016-personal-unlimited-access.sql','017-translation-reuse.sql','018-translation-attempts.sql','019-translation-reuse-dashboard.sql','020-catalog-recording-bindings.sql','021-app-auth.sql','022-live-lyrics-push.sql','023-live-lyrics-runtime.sql','024-live-lyrics-cleanup.sql'];
// Additive account and paid-feature policy; deployment starts with public access disabled.
migrationNames.push('025-memberships.sql');
// Independent-source Spotify V2 documents and request-bound match evidence.
migrationNames.push('026-spotify-recordings.sql');
// Durable broker, activity publisher and queue recovery.
migrationNames.push('027-spotify-background.sql');
// Explicit provider-source learning, independent from playback/catalog binding.
migrationNames.push('028-selected-lyrics-learning.sql');
// Public auth token row-lock admission; 030/031 deliberately remain unregistered.
migrationNames.push('032-auth-token-row-locks.sql');
// Retained account-data deletion rights without creating optional feature schema.
migrationNames.push('036-account-data-privacy.sql');
// One hard prerelease namespace cutover; no aliases or data rewrites.
migrationNames.push('037-lyrica-namespace.sql');
// Spotify is native-only: drop the retired server observer's grants and state.
migrationNames.push('038-retire-spotify-observer.sql');
// Anonymous accounts: Sign in with Apple removed, DeviceCheck hold, relay access, sliding guest expiry.
migrationNames.push('039-anonymous-accounts.sql');
// Starter songs: shown and picked totals per pool song, no account data.
migrationNames.push('040-starter-song-totals.sql');
// Read-only prepared editions; publication is private offline administration.
migrationNames.push('041-prepared-editions.sql');
// TestFlight installs receive Pro on the production deployment without a purchase.
migrationNames.push('042-testflight-access.sql');
// Pro's shared monthly allowance: units per usage row and Prepare nearby lines batches.
migrationNames.push('043-shared-allowance.sql');
migrationNames.push('044-context-annotations.sql');
// Generated pronunciation profiles (ar-latin): one shared job per lyric source and its spend kind.
migrationNames.push('045-generated-readings.sql');
// Lyric source feedback: shown and kept-replacement totals per automatic document, no account data.
migrationNames.push('046-lyric-source-feedback.sql');
// Compact first-open artifact listings for prepared editions; read-only at runtime.
migrationNames.push('047-prepared-artifact-indexes.sql');
// The daily alert check's runtime grants, including the live-conditions view.
migrationNames.push('048-runtime-alert-grants.sql');
export async function migrateLibrary(database,{expectedPending}={}) {
  return database.transaction(async db=> {
    await db.query("SET LOCAL lock_timeout='5s'");
    await db.query('SELECT pg_advisory_xact_lock(71309,1)');
    await db.query('CREATE TABLE IF NOT EXISTS library_schema_migrations(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    const pending=[];
    for(const name of migrationNames) {
      const sql=await readFile(new URL(`../db/${name}`,import.meta.url),'utf8');
      const hash=createHash('sha256').update(sql).digest('hex');
      const prior=(await db.query('SELECT sha256 FROM library_schema_migrations WHERE name=$1',[name])).rows[0];
      if(prior) {
        if(prior.sha256!==hash) throw Object.assign(new Error('migration_changed'),{code:'migration_changed'});
        continue;
      }
      pending.push({name,sql,hash});
    }
    if(expectedPending!==undefined&&(!Array.isArray(expectedPending)||expectedPending.length!==pending.length
      ||pending.some(({name,hash},index)=>expectedPending[index]?.name!==name||expectedPending[index]?.sha256!==hash)))
      throw Object.assign(new Error('migration_plan_changed'),{code:'migration_plan_changed'});
    const applied=[];
    for(const {name,sql,hash} of pending) {
      await db.query(sql.replace(/^BEGIN;\s*/, '').replace(/COMMIT;\s*$/, ''));
      await db.query('INSERT INTO library_schema_migrations(name,sha256) VALUES($1,$2)',[name,hash]);
      applied.push(name);
    }
    return applied;
  });
}
