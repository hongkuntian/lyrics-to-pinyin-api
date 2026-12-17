BEGIN;
-- Compact first-open listing of each published edition's artifacts, derived
-- from its immutable descriptors: one row per edition and listing format.
-- The offline publisher writes it in the publication transaction, and the
-- owner backfills earlier editions. Without a row an edition keeps serving
-- its full descriptor list. Dropping the table changes no publication.
CREATE TABLE IF NOT EXISTS public.prepared_edition_indexes (
 edition_id text NOT NULL REFERENCES public.prepared_editions(edition_id),
 format text NOT NULL CHECK(format='action-sha256-1'),
 artifact_count integer NOT NULL CHECK(artifact_count BETWEEN 1 AND 20000),
 entries text NOT NULL CHECK(octet_length(entries)=4*((artifact_count*64+2)/3) AND entries ~ '^[A-Za-z0-9+/]+={0,2}$'),
 translations jsonb NOT NULL CHECK(jsonb_typeof(translations)='array'),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(edition_id,format)
);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_runtime_v1')
  AND to_regclass('public.prepared_edition_indexes') IS NOT NULL THEN
  GRANT SELECT ON public.prepared_edition_indexes TO lyrica_runtime_v1;
  REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.prepared_edition_indexes FROM lyrica_runtime_v1;
 END IF;
END $$;
COMMIT;
