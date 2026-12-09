-- ============================================================================
-- KAN-11 (Phase 1 of epic KAN-9) — REPLICA IDENTITY FULL on `users`.
--
-- WHY: with the default replica identity ('d'), Debezium UPDATE events for
-- `users` carry a before-image containing ONLY the primary key. The Phase 1
-- acceptance requires full before-images on `users` UPDATEs, so this sets
-- REPLICA IDENTITY FULL there (plan doc §5 Phase 1 deliverable). Only `users`
-- needs it; the other published tables are append-only or key-complete.
--
-- Idempotent: no-op when the table is missing (app schema not applied yet)
-- or already 'f'. Safe to re-run any time.
--   runner:  analytics/replication/ensure-replica-identity.sh
--   (also wired non-fatal into scripts/dev-up.sh, like ensure-publication)
-- ============================================================================

DO $do$
BEGIN
  IF to_regclass('public.users') IS NOT NULL
     AND (
       SELECT relreplident
       FROM pg_class
       WHERE oid = 'public.users'::regclass
     ) <> 'f' THEN
    EXECUTE 'ALTER TABLE public.users REPLICA IDENTITY FULL';
  END IF;
END
$do$;
