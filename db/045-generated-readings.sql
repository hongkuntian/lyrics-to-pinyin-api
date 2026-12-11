BEGIN;
-- A generated pronunciation profile (ar-latin) is written by a model once per lyric source and
-- shared through pronunciation_aids by every reader. One job per pronunciation key; it records no reader.
CREATE TABLE pronunciation_jobs (
  id text PRIMARY KEY, document_id text NOT NULL REFERENCES lyric_documents(id), source_hash text NOT NULL,
  profile_id text NOT NULL, engine_version text NOT NULL, operation_id uuid,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','ready','failed','unknown','obsolete')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3), error_code text CHECK(length(error_code)<=100),
  created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz, eligible_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pronunciation_jobs_dispatch ON pronunciation_jobs(eligible_at,created_at) WHERE state='queued';
CREATE INDEX pronunciation_jobs_running ON pronunciation_jobs(started_at) WHERE state='running';

ALTER TABLE library_spend_operations ADD COLUMN pronunciation_job_id text REFERENCES pronunciation_jobs(id),
  -- Each part's response id, spend and error, so an operator can reconcile a song whose spend is unknown.
  ADD COLUMN pronunciation_parts jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(pronunciation_parts)='array');
ALTER TABLE library_spend_operations DROP CONSTRAINT library_spend_operations_kind_check,
  DROP CONSTRAINT library_spend_operations_check;
ALTER TABLE library_spend_operations
  ADD CONSTRAINT library_spend_operations_kind_check
    CHECK(kind IN ('generation','review_assessment','review_verification','study_explanation','context_annotation','pronunciation')),
  ADD CONSTRAINT library_spend_operations_check CHECK(
    (kind='generation' AND generation_job_id IS NOT NULL AND review_id IS NULL AND explanation_id IS NULL AND context_annotation_id IS NULL AND pronunciation_job_id IS NULL) OR
    (kind IN ('review_assessment','review_verification') AND generation_job_id IS NULL AND review_id IS NOT NULL AND explanation_id IS NULL AND context_annotation_id IS NULL AND pronunciation_job_id IS NULL) OR
    (kind='study_explanation' AND generation_job_id IS NULL AND review_id IS NULL AND explanation_id IS NOT NULL AND context_annotation_id IS NULL AND pronunciation_job_id IS NULL) OR
    (kind='context_annotation' AND generation_job_id IS NULL AND review_id IS NULL AND explanation_id IS NULL AND context_annotation_id IS NOT NULL AND pronunciation_job_id IS NULL) OR
    (kind='pronunciation' AND generation_job_id IS NULL AND review_id IS NULL AND explanation_id IS NULL AND context_annotation_id IS NULL AND pronunciation_job_id IS NOT NULL));
CREATE INDEX pronunciation_spend_job ON library_spend_operations(pronunciation_job_id) WHERE pronunciation_job_id IS NOT NULL;
CREATE INDEX pronunciation_spend ON library_spend_operations(created_at) WHERE kind='pronunciation';
ALTER TABLE pronunciation_jobs ADD FOREIGN KEY(operation_id) REFERENCES library_spend_operations(id);
ALTER TABLE pronunciation_jobs ADD CHECK((operation_id IS NOT NULL)=(state='running'));
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_runtime_v1')
  AND to_regclass('public.pronunciation_jobs') IS NOT NULL THEN
  GRANT SELECT,INSERT ON public.pronunciation_jobs TO lyrica_runtime_v1;
  GRANT UPDATE(operation_id,state,attempts,error_code,started_at,eligible_at) ON public.pronunciation_jobs TO lyrica_runtime_v1;
  GRANT SELECT(pronunciation_job_id,pronunciation_parts),INSERT(pronunciation_job_id),UPDATE(pronunciation_parts)
    ON public.library_spend_operations TO lyrica_runtime_v1;
 END IF;
END $$;
COMMIT;
