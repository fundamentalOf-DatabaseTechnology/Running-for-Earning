#!/usr/bin/env bash
# ============================================================================
# KAN-17 (Phase 7 of epic KAN-9) — demo data cleanup (the --clean path).
#
# Removes EXACTLY the rows seeded by generate-demo-data.sh, in reverse FK
# order (no cascade is relied upon):
#   1. redemptions        (demo users / DEMO17- codes)
#   2. expiry_adjustment  (demo users; these reference their earning rows)
#   3. point_ledger       (all remaining demo-user rows: earns + deductions)
#   4. users              (demo.kan17- namespace)
#
# Never touches organic rows: every predicate is anchored on the demo
# namespaces ('demo.kan17-%@demo.invalid' emails / 'DEMO17-%' codes).
# Idempotent: with no demo data present it is a no-op (exit 0).
#
# Connectivity: same convention as generate-demo-data.sh (docker exec into
# APP_DB_CONTAINER preferred, PG* env overrides otherwise).
# ============================================================================
set -euo pipefail

APP_DB_CONTAINER="${APP_DB_CONTAINER:-devcontainer-db-1}"
PGHOST="${PGHOST:-localhost}"
PGPORT="${PGPORT:-54329}"
PGUSER="${PGUSER:-postgres}"
PGPASSWORD="${PGPASSWORD:-postgres}"
PGDATABASE="${PGDATABASE:-running_rewards}"
PGCONN="${PGCONN:-}"

container_running() {
  docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$1"
}

psql_exec() {
  local label="$1"; shift
  if [[ -n "$PGCONN" ]]; then
    psql -v ON_ERROR_STOP=1 -X "$PGCONN" "$@"
  elif container_running "$APP_DB_CONTAINER"; then
    docker exec -i "$APP_DB_CONTAINER" psql -v ON_ERROR_STOP=1 -X -U postgres -d "$PGDATABASE" "$@"
  elif command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$PGPASSWORD" psql -v ON_ERROR_STOP=1 -X \
      -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"
  else
    echo "ERROR: app db unreachable — start it first (./scripts/dev-up.sh)" \
         "or set APP_DB_CONTAINER / PG* env." >&2
    exit 2
  fi
}

BEFORE="$(psql_exec probe -tA -c "
  SELECT (SELECT count(*) FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid')
       || '/' ||
         (SELECT count(*) FROM redemptions WHERE redemption_code LIKE 'DEMO17-%')")"

if [[ "$BEFORE" == "0/0" ]]; then
  echo "[demo-clean] no KAN-17 demo data found — nothing to do."
  exit 0
fi
echo "[demo-clean] removing KAN-17 demo data (demo users/redemptions before: $BEFORE) ..."

psql_exec clean <<'SQL'
BEGIN;

-- 1. demo redemptions (references demo users + demo ledger rows)
DELETE FROM redemptions
 WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid')
    OR redemption_code LIKE 'DEMO17-%';

-- 2. demo expiry_adjustment rows BEFORE their earning rows (source_ledger_id FK)
DELETE FROM point_ledger
 WHERE reason = 'expiry_adjustment'
   AND user_id IN (SELECT id FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid');

-- 3. all remaining demo-user ledger rows (earns + redemption deductions)
DELETE FROM point_ledger
 WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid');

-- 4. demo users (cascades their sessions, if any)
DELETE FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid';

COMMIT;
SQL

AFTER="$(psql_exec probe -tA -c "
  SELECT (SELECT count(*) FROM users WHERE email LIKE 'demo.kan17-%@demo.invalid')
       || '/' ||
         (SELECT count(*) FROM redemptions WHERE redemption_code LIKE 'DEMO17-%')")"

if [[ "$AFTER" != "0/0" ]]; then
  echo "[demo-clean] ERROR: demo rows remain after cleanup (users/redemptions: $AFTER)" >&2
  exit 1
fi
echo "[demo-clean] done — app DB back to its pre-demo state."
