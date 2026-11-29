BEGIN;
-- A TestFlight install, proven by Apple's signed Sandbox app transaction, gives
-- its account Pro on the production deployment without a purchase. One row per
-- Apple app transaction (one Apple account's download of the app): it has one
-- holder, the account that most recently presented it, so a proof can never
-- grant several accounts. Each verified check-in extends access; it lapses a
-- few days after check-ins stop, and an operator can revoke it. anchor_at fixes
-- the monthly allowance period, like a subscription's original purchase date.
CREATE TABLE IF NOT EXISTS membership_testflight_access (
  app_transaction_id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES library_users(id),
  anchor_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS membership_testflight_access_user ON membership_testflight_access(user_id,expires_at);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_runtime_v1') THEN
    GRANT SELECT,INSERT,UPDATE(user_id,verified_at,expires_at) ON public.membership_testflight_access TO lyrica_runtime_v1;
  END IF;
END $$;
COMMIT;
