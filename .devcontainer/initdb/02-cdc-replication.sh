#!/usr/bin/env bash
# ============================================================================
# KAN-10 (Phase 0 of epic KAN-9) — CDC replication prerequisites.
# Runs automatically on FIRST PostgreSQL initialization only
# (docker-entrypoint-initdb.d, alphabetical order, after 01-create-test-db.sql).
#
# Creates the `debezium` replication role (password from DEBEZIUM_USER /
# DEBEZIUM_PASSWORD env, see analytics/.env.example). Idempotent: ALTER ROLE
# refreshes login/replication flags + password if the role already exists.
#
# NOTE: the logical publication (rewards_publication) CANNOT be fully created
# here — initdb runs before the app applies its schema (src/server/schema.sql,
# via ensureSchema at server startup or scripts/dev-up.sh). A guarded attempt
# below adds whichever of the four reward tables already exist; afterwards run
#   analytics/replication/ensure-replication-publication.sh
# once the app has booted (see .agents/work/KAN-10/handoff.md).
# ============================================================================
set -euo pipefail

DEBEZIUM_USER="${DEBEZIUM_USER:-debezium}"
DEBEZIUM_PASSWORD="${DEBEZIUM_PASSWORD:-debezium}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
DO \$do\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$DEBEZIUM_USER') THEN
    CREATE ROLE "$DEBEZIUM_USER" WITH LOGIN REPLICATION PASSWORD '$DEBEZIUM_PASSWORD';
  ELSE
    ALTER ROLE "$DEBEZIUM_USER" WITH LOGIN REPLICATION PASSWORD '$DEBEZIUM_PASSWORD';
  END IF;
END
\$do\$;

-- Publication: create only when at least one of the four reward tables
-- exists (fresh initdb volumes have none yet — see note above). Adding the
-- remaining tables is handled by analytics/replication/ensure-replication-publication.sql.
DO \$do\$
DECLARE
  t text;
  expected text[] := ARRAY['users', 'point_ledger', 'redemptions', 'reward_items'];
  existing int := 0;
BEGIN
  FOREACH t IN ARRAY expected LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      existing := existing + 1;
    END IF;
  END LOOP;

  IF existing > 0 THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'rewards_publication') THEN
      CREATE PUBLICATION rewards_publication;
    END IF;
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
  END IF;
END
\$do\$;
SQL
