BEGIN;
-- A TestFlight install, proven by Apple's signed Sandbox app transaction, gives
-- its account Pro on the production deployment without a purchase. Each
-- verified check-in extends access; it lapses a few days after the account
-- stops presenting a TestFlight install. anchor_at fixes the monthly
-- allowance period, like a subscription's original purchase date.
CREATE TABLE IF NOT EXISTS membership_testflight_access (
  user_id text PRIMARY KEY REFERENCES library_users(id),
  anchor_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_runtime_v1') THEN
    GRANT SELECT,INSERT,UPDATE ON public.membership_testflight_access TO lyrica_runtime_v1;
  END IF;
END $$;
COMMIT;
