BEGIN;
CREATE TABLE context_annotation_sets (
  id uuid PRIMARY KEY, document_id text NOT NULL REFERENCES lyric_documents(id), language text NOT NULL,
  current_revision uuid, generation_base uuid, operation_id uuid,
  state text NOT NULL DEFAULT 'idle' CHECK(state IN ('idle','queued','running','failed','unknown','obsolete')),
  created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz,
  eligible_at timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
  queued_by text REFERENCES library_users(id) ON DELETE SET NULL,
  UNIQUE(document_id,language)
);
CREATE INDEX context_annotation_dispatch ON context_annotation_sets(eligible_at,created_at) WHERE state='queued';
CREATE INDEX context_annotation_running ON context_annotation_sets(started_at) WHERE state='running';
CREATE INDEX context_annotation_admissions ON context_annotation_sets(queued_by,created_at) WHERE queued_by IS NOT NULL;
CREATE TABLE context_annotation_revisions (
  id uuid PRIMARY KEY, set_id uuid NOT NULL REFERENCES context_annotation_sets(id),
  origin text NOT NULL CHECK(origin IN ('automatic','editorial')), recipe text,
  content jsonb NOT NULL CHECK(jsonb_typeof(content)='array'), audit jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(set_id,id), CHECK((origin='automatic')=(recipe IS NOT NULL))
);
ALTER TABLE context_annotation_sets ADD FOREIGN KEY(id,current_revision) REFERENCES context_annotation_revisions(set_id,id);
ALTER TABLE context_annotation_sets ADD FOREIGN KEY(id,generation_base) REFERENCES context_annotation_revisions(set_id,id);

ALTER TABLE library_spend_operations ADD COLUMN context_annotation_id uuid REFERENCES context_annotation_sets(id),
  ADD COLUMN context_annotation_stages jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(context_annotation_stages)='object');
ALTER TABLE library_spend_operations DROP CONSTRAINT library_spend_operations_kind_check,
  DROP CONSTRAINT library_spend_operations_check;
ALTER TABLE library_spend_operations ADD CHECK(kind IN ('generation','review_assessment','review_verification','study_explanation','context_annotation')),
  ADD CHECK(
    (kind='generation' AND generation_job_id IS NOT NULL AND review_id IS NULL AND explanation_id IS NULL AND context_annotation_id IS NULL) OR
    (kind IN ('review_assessment','review_verification') AND generation_job_id IS NULL AND review_id IS NOT NULL AND explanation_id IS NULL AND context_annotation_id IS NULL) OR
    (kind='study_explanation' AND generation_job_id IS NULL AND review_id IS NULL AND explanation_id IS NOT NULL AND context_annotation_id IS NULL) OR
    (kind='context_annotation' AND generation_job_id IS NULL AND review_id IS NULL AND explanation_id IS NULL AND context_annotation_id IS NOT NULL));
CREATE INDEX context_annotation_spend_set ON library_spend_operations(context_annotation_id) WHERE context_annotation_id IS NOT NULL;
CREATE INDEX context_annotation_spend ON library_spend_operations(created_at) WHERE kind='context_annotation';
ALTER TABLE context_annotation_sets ADD FOREIGN KEY(operation_id) REFERENCES library_spend_operations(id);
ALTER TABLE context_annotation_sets ADD CHECK((operation_id IS NOT NULL)=(state='running'));

CREATE TABLE context_annotation_reports (
  id uuid PRIMARY KEY, revision_id uuid NOT NULL REFERENCES context_annotation_revisions(id),
  note_id text NOT NULL, detail text NOT NULL, detail_hash text NOT NULL,
  user_id text NOT NULL REFERENCES library_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,revision_id,note_id,detail_hash)
);
CREATE INDEX context_annotation_reports_user ON context_annotation_reports(user_id,created_at);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_runtime_v1')
  AND to_regclass('public.context_annotation_sets') IS NOT NULL THEN
  GRANT SELECT,INSERT ON public.context_annotation_sets,public.context_annotation_revisions,public.context_annotation_reports TO lyrica_runtime_v1;
  GRANT UPDATE(current_revision,generation_base,operation_id,state,started_at,eligible_at,attempts)
    ON public.context_annotation_sets TO lyrica_runtime_v1;
  GRANT SELECT(context_annotation_id,context_annotation_stages),INSERT(context_annotation_id),
    UPDATE(context_annotation_stages) ON public.library_spend_operations TO lyrica_runtime_v1;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_account_v1')
  AND to_regclass('public.context_annotation_reports') IS NOT NULL THEN
  GRANT DELETE ON public.context_annotation_reports TO lyrica_account_v1;
  GRANT SELECT(user_id) ON public.context_annotation_reports TO lyrica_account_v1;
  GRANT SELECT(queued_by),UPDATE(queued_by) ON public.context_annotation_sets TO lyrica_account_v1;
 END IF;
END $$;
COMMIT;
