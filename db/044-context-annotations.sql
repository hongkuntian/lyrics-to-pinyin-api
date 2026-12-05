BEGIN;
CREATE TABLE context_annotation_sets (
  document_id text NOT NULL REFERENCES lyric_documents(id), source_hash text NOT NULL,
  language text NOT NULL, current_revision uuid,
  PRIMARY KEY(document_id,source_hash,language)
);
CREATE TABLE context_annotation_revisions (
  id uuid PRIMARY KEY, document_id text NOT NULL, source_hash text NOT NULL, language text NOT NULL,
  origin text NOT NULL CHECK(origin IN ('automatic','editorial')),
  content jsonb NOT NULL CHECK(jsonb_typeof(content)='array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(document_id,source_hash,language,id),
  FOREIGN KEY(document_id,source_hash,language) REFERENCES context_annotation_sets
);
ALTER TABLE context_annotation_sets ADD FOREIGN KEY(document_id,source_hash,language,current_revision)
  REFERENCES context_annotation_revisions(document_id,source_hash,language,id);
CREATE TABLE context_annotation_jobs (
  document_id text NOT NULL, source_hash text NOT NULL, language text NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','ready','failed','unknown','obsolete')),
  selection_revision text NOT NULL, recipe text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz,
  eligible_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0,
  finished_at timestamptz, audit jsonb,
  PRIMARY KEY(document_id,source_hash,language),
  FOREIGN KEY(document_id,source_hash,language) REFERENCES context_annotation_sets
);
CREATE INDEX context_annotation_jobs_dispatch ON context_annotation_jobs(state,created_at);
CREATE TABLE context_annotation_attempts (
  id uuid PRIMARY KEY, document_id text NOT NULL, source_hash text NOT NULL, language text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  accounted_micros bigint NOT NULL CHECK(accounted_micros>=0), settled_at timestamptz,
  FOREIGN KEY(document_id,source_hash,language) REFERENCES context_annotation_jobs
);
CREATE INDEX context_annotation_attempt_usage ON context_annotation_attempts(started_at);
CREATE TABLE context_annotation_reports (
  id uuid PRIMARY KEY, revision_id uuid NOT NULL REFERENCES context_annotation_revisions(id),
  note_id text NOT NULL, detail text NOT NULL, user_id text NOT NULL REFERENCES library_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,revision_id,note_id,detail)
);
CREATE INDEX context_annotation_reports_user ON context_annotation_reports(user_id,created_at);
CREATE OR REPLACE VIEW public.library_spend_totals AS
SELECT
 coalesce(sum(accounted_micros) FILTER(WHERE state IN ('reserved','submitted','unknown') OR settled_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),0) AS daily,
 coalesce(sum(accounted_micros) FILTER(WHERE state IN ('reserved','submitted','unknown') OR settled_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),0) AS monthly,
 coalesce(sum(accounted_micros) FILTER(WHERE state IN ('reserved','submitted','unknown')),0) AS held,
 coalesce(sum(accounted_micros) FILTER(WHERE kind IN ('review_assessment','review_verification') AND (state IN ('reserved','submitted','unknown') OR settled_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')),0) AS review_daily,
 coalesce(sum(accounted_micros) FILTER(WHERE kind IN ('review_assessment','review_verification') AND (state IN ('reserved','submitted','unknown') OR settled_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')),0) AS review_monthly
FROM (
 SELECT accounted_micros,state,settled_at,kind FROM public.library_spend_operations
 UNION ALL
 SELECT accounted_micros,state,settled_at,'prepared_generation' FROM public.prepared_generation_runs
 UNION ALL
 SELECT accounted_micros,CASE WHEN settled_at IS NULL THEN 'unknown' ELSE 'settled' END,settled_at,'context_annotation'
 FROM public.context_annotation_attempts
) operations;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_runtime_v1')
  AND to_regclass('public.context_annotation_attempts') IS NOT NULL THEN
  GRANT SELECT,INSERT ON context_annotation_sets TO lyrica_runtime_v1;
  GRANT UPDATE(current_revision) ON context_annotation_sets TO lyrica_runtime_v1;
  GRANT SELECT,INSERT ON context_annotation_revisions,context_annotation_reports,context_annotation_attempts TO lyrica_runtime_v1;
  GRANT SELECT,INSERT,UPDATE ON context_annotation_jobs TO lyrica_runtime_v1;
  GRANT UPDATE(accounted_micros,settled_at) ON context_annotation_attempts TO lyrica_runtime_v1;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_account_v1')
  AND to_regclass('public.context_annotation_reports') IS NOT NULL THEN
  GRANT DELETE ON context_annotation_reports TO lyrica_account_v1;
  GRANT SELECT(user_id) ON context_annotation_reports TO lyrica_account_v1;
 END IF;
END $$;
COMMIT;
