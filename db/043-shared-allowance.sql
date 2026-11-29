BEGIN;
-- Pro's shared monthly allowance. Each usage row records the units it
-- reserved; rows written before this migration have none and count with their
-- legacy weights (translation 4, study 1). A "Prepare nearby lines" batch is
-- quoted once: its lines share batch_id and batch_size, and only the first
-- admitted line carries the batch's units.
ALTER TABLE membership_usage
  ADD COLUMN IF NOT EXISTS units integer CHECK(units>=0),
  ADD COLUMN IF NOT EXISTS batch_id uuid,
  ADD COLUMN IF NOT EXISTS batch_size smallint CHECK(batch_size BETWEEN 2 AND 5);
CREATE INDEX IF NOT EXISTS membership_usage_batch ON membership_usage(user_id,batch_id) WHERE batch_id IS NOT NULL;
COMMIT;
