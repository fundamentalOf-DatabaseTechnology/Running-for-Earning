-- ============================================================================
-- KAN-10 (Phase 0 of epic KAN-9) — ensure the CDC logical publication.
--
-- Idempotent: makes `rewards_publication` exist and contain EXACTLY the four
-- reward tables (AC-3): users, point_ledger, redemptions, reward_items —
-- explicitly excluding sessions / login_attempts. Also grants the `debezium`
-- role SELECT on those tables (needed for the initial snapshot).
--
-- WHY NOT initdb ONLY: the app schema (src/server/schema.sql) is applied at
-- server startup / by scripts/dev-up.sh, AFTER docker-entrypoint-initdb.d
-- scripts run on a fresh volume. Run this script after the app has booted:
--   scripts/ensure-replication-publication.sh        (via the db container)
-- It is safe to re-run any time (e.g. after new tables appear).
-- ============================================================================

DO $do$
DECLARE
  t        text;
  member   record;
  expected text[] := ARRAY['users', 'point_ledger', 'redemptions', 'reward_items'];
BEGIN
  -- 1. Create the publication if missing.
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'rewards_publication') THEN
    EXECUTE 'CREATE PUBLICATION rewards_publication';
  END IF;

  -- 2. Add each expected table that exists and is not yet a member.
  FOREACH t IN ARRAY expected LOOP
    IF to_regclass('public.' || t) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'rewards_publication'
           AND schemaname = 'public' AND tablename = t
       ) THEN
      EXECUTE format('ALTER PUBLICATION rewards_publication ADD TABLE public.%I', t);
    END IF;
  END LOOP;

  -- 3. Drop any member that is NOT one of the expected tables
  --    (keeps the publication "exactly" the four reward tables).
  FOR member IN
    SELECT tablename FROM pg_publication_tables
    WHERE pubname = 'rewards_publication'
      AND schemaname = 'public'
      AND NOT tablename = ANY (expected)
  LOOP
    EXECUTE format('ALTER PUBLICATION rewards_publication DROP TABLE public.%I', member.tablename);
  END LOOP;

  -- 4. Snapshot read access for the replication role (when it exists).
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'debezium') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO debezium';
    FOREACH t IN ARRAY expected LOOP
      IF to_regclass('public.' || t) IS NOT NULL THEN
        EXECUTE format('GRANT SELECT ON public.%I TO debezium', t);
      END IF;
    END LOOP;
  END IF;
END
$do$;
