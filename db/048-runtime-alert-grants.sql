BEGIN;
-- The daily alert check (operational-alerts.js) runs as the restricted
-- runtime login. When that login was set up on 30 Sep 2026, its alert
-- grants were made outside the migrations and missed the live-conditions
-- view, so every scheduled check failed on its first read and rolled
-- back: nothing was recorded and no alert email could be sent. Grant
-- exactly what the check uses. Migration 011 creates the four relations
-- together; the guard keeps late-role replay working on old fixtures.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='lyrica_runtime_v1')
  AND to_regclass('public.library_alert_conditions') IS NOT NULL THEN
  GRANT SELECT ON public.library_alert_conditions TO lyrica_runtime_v1;
  GRANT SELECT,UPDATE ON public.library_alert_monitor TO lyrica_runtime_v1;
  GRANT SELECT,INSERT,UPDATE ON public.library_alert_incidents,
   public.library_alert_deliveries TO lyrica_runtime_v1;
  -- The monitor holds one row that migration 011 inserts; the check only updates it.
  REVOKE INSERT,DELETE,TRUNCATE ON public.library_alert_monitor FROM lyrica_runtime_v1;
 END IF;
END $$;
COMMIT;
