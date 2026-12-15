BEGIN;
-- Lyric source feedback: per automatic lyric document, how many devices were
-- shown it and how many later kept a lyric source the person chose by hand in
-- its place, split by whether the kept choice changed the words or only the
-- timing. A row holds no account, device, address, search, provider item,
-- lyric or time of any kind, and nothing relabels a document from the totals.
-- Contract: SONG_LIBRARY.md, "Lyric source feedback".
--
-- Apply this before deploying the backend that uses it: the production build
-- requires this receipt. Every statement is a no-op on a repeat.
CREATE TABLE IF NOT EXISTS public.lyric_source_feedback_totals (
  document_id text PRIMARY KEY CONSTRAINT lyric_source_feedback_totals_document_id_fkey REFERENCES public.lyric_documents(id),
  shown bigint NOT NULL DEFAULT 0 CONSTRAINT lyric_source_feedback_totals_shown_check CHECK (shown>=0),
  kept_timing bigint NOT NULL DEFAULT 0 CONSTRAINT lyric_source_feedback_totals_kept_timing_check CHECK (kept_timing>=0),
  kept_words bigint NOT NULL DEFAULT 0 CONSTRAINT lyric_source_feedback_totals_kept_words_check CHECK (kept_words>=0)
);

-- The song-library handler's login adds to the totals with one upsert. It
-- gets no DELETE or TRUNCATE, and the account login gets nothing. The
-- relation guard lets the role replay run on databases migrated before 046.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_runtime_v1')
    AND to_regclass('public.lyric_source_feedback_totals') IS NOT NULL THEN
    GRANT SELECT,INSERT,UPDATE ON public.lyric_source_feedback_totals TO lyrica_runtime_v1;
  END IF;
END $$;
COMMIT;
