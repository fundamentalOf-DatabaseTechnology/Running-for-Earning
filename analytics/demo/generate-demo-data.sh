#!/usr/bin/env bash
# ============================================================================
# KAN-17 (Phase 7 of epic KAN-9) — demo data generator (runner).
#
# Seeds scripted, FK-safe, append-only, idempotent, demo-tagged activity into
# the APP database (running_rewards) so the 4 "Rewards Economy" Superset
# charts render non-empty, plausible content. The SQL body is
# analytics/demo/demo_data.sql (see its header for the safety contract).
#
# Usage:
#   ./analytics/demo/generate-demo-data.sh            # seed (idempotent)
#   ./analytics/demo/generate-demo-data.sh --status   # show demo row counts
#   ./analytics/demo/generate-demo-data.sh --clean    # remove demo rows (FK-safe)
#
# Connectivity (in order of preference):
#   1. docker exec into the app-db container (APP_DB_CONTAINER, default
#      devcontainer-db-1 — the .devcontainer compose service) — no credentials
#      needed (local trust inside the official postgres image).
#   2. host psql with PG* variables (defaults match the published dev db:
#      PGHOST=localhost PGPORT=54329 PGUSER=postgres PGPASSWORD=postgres
#      PGDATABASE=running_rewards — override any of them in the environment;
#      or export the full DATABASE_URL as PGCONN, e.g.
#      PGCONN="postgresql://user:pass@host:5432/db").
#
# Volume knobs (env, optional; KAN-17 BA defaults):
#   DEMO_USERS=12         demo users (hard-capped 1..15)
#   DEMO_DAYS=45          earning window length in days (>= 30 distinct days)
#   Redemptions are derived (2 per demo user, capped at 40) and expiry
#   adjustments are min(6, DEMO_USERS), keeping one run inside the
#   200-400 ledger / 20-40 redemption bands.
#
# Credentials: never committed — dev defaults are only the ones already
# published by .devcontainer/docker-compose.yml; real deployments pass PG* env.
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEMO_TAG_NS="demo.kan17-"          # users.email namespace
DEMO_CODE_NS="DEMO17-"             # redemptions.redemption_code namespace

APP_DB_CONTAINER="${APP_DB_CONTAINER:-devcontainer-db-1}"
PGHOST="${PGHOST:-localhost}"
PGPORT="${PGPORT:-54329}"
PGUSER="${PGUSER:-postgres}"
PGPASSWORD="${PGPASSWORD:-postgres}"
PGDATABASE="${PGDATABASE:-running_rewards}"
PGCONN="${PGCONN:-}"

DEMO_USERS="${DEMO_USERS:-12}"
DEMO_DAYS="${DEMO_DAYS:-45}"
DEMO_REDEMPTIONS="${DEMO_REDEMPTIONS:-$((DEMO_USERS * 2))}"
DEMO_ADJUSTMENTS="${DEMO_ADJUSTMENTS:-6}"

DEMO_USERS=$((DEMO_USERS > 15 ? 15 : (DEMO_USERS < 1 ? 1 : DEMO_USERS)))
DEMO_DAYS=$((DEMO_DAYS < 30 ? 30 : DEMO_DAYS))
DEMO_REDEMPTIONS=$((DEMO_REDEMPTIONS > 40 ? 40 : DEMO_REDEMPTIONS))
DEMO_ADJUSTMENTS=$((DEMO_ADJUSTMENTS > DEMO_USERS ? DEMO_USERS : DEMO_ADJUSTMENTS))

# --- connectivity helpers ----------------------------------------------------
container_running() {
  docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$1"
}

psql_exec() {  # psql_exec "<label>" ; SQL arrives on stdin
  local label="$1"; shift
  if [[ -n "$PGCONN" ]]; then
    psql -v ON_ERROR_STOP=1 -X "$PGCONN" "$@"
  elif container_running "$APP_DB_CONTAINER"; then
    docker exec -i "$APP_DB_CONTAINER" psql -v ON_ERROR_STOP=1 -X -U postgres -d "$PGDATABASE" "$@"
  elif command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$PGPASSWORD" psql -v ON_ERROR_STOP=1 -X \
      -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"
  else
    echo "ERROR [$label]: app db unreachable — start it first (./scripts/dev-up.sh)" \
         "or set APP_DB_CONTAINER / PG* env." >&2
    exit 2
  fi
}

# --- demo volume probes ------------------------------------------------------
demo_counts_sql() {
  cat <<SQL
SELECT 'users=' || (SELECT count(*) FROM users WHERE email LIKE '${DEMO_TAG_NS}%@demo.invalid')
    || ' ledger_rows=' || (SELECT count(*) FROM point_ledger pl
        JOIN users u ON u.id = pl.user_id
       WHERE u.email LIKE '${DEMO_TAG_NS}%@demo.invalid')
    || ' redemptions=' || (SELECT count(*) FROM redemptions r
        JOIN users u ON u.id = r.user_id
       WHERE u.email LIKE '${DEMO_TAG_NS}%@demo.invalid')
    || ' distinct_utc_days=' || (
        SELECT count(DISTINCT (pl.created_at AT TIME ZONE 'UTC')::date)
          FROM point_ledger pl
          JOIN users u ON u.id = pl.user_id
         WHERE u.email LIKE '${DEMO_TAG_NS}%@demo.invalid')
    || ' expiry_adjustments=' || (SELECT count(*) FROM point_ledger pl
        JOIN users u ON u.id = pl.user_id
       WHERE u.email LIKE '${DEMO_TAG_NS}%@demo.invalid'
         AND pl.reason = 'expiry_adjustment')
    || ' used_vouchers=' || (SELECT count(*) FROM redemptions r
        JOIN users u ON u.id = r.user_id
       WHERE u.email LIKE '${DEMO_TAG_NS}%@demo.invalid' AND r.used_at IS NOT NULL);
SQL
}

case "${1:-}" in
  --status)
    psql_exec status -tA -c "$(demo_counts_sql)"
    exit 0 ;;
  --clean)
    exec "$SCRIPT_DIR/cleanup-demo-data.sh" ;;
  ""|--seed) : ;;
  *)
    echo "usage: $0 [--status|--clean]" >&2; exit 2 ;;
esac

# --- seed --------------------------------------------------------------------
echo "[demo] seeding demo data into '$PGDATABASE' (users=$DEMO_USERS, days=$DEMO_DAYS,"
echo "[demo]   redemptions=$DEMO_REDEMPTIONS, expiry_adjustments=$DEMO_ADJUSTMENTS) ..."

set +e
# NOTE: the SQL body is piped via stdin (NOT `-f`) because in the
# docker-exec path psql runs inside the app-db container, which cannot see
# host paths.
SEED_OUT="$(psql_exec seed \
  -v demo_users="$DEMO_USERS" -v demo_days="$DEMO_DAYS" \
  -v demo_redemptions="$DEMO_REDEMPTIONS" -v demo_adjustments="$DEMO_ADJUSTMENTS" \
  < "$SCRIPT_DIR/demo_data.sql" 2>&1)"
SEED_RC=$?
set -e

if [[ $SEED_RC -ne 0 ]] && grep -q "KAN-17 demo data already present" <<<"$SEED_OUT"; then
  echo "[demo] demo data already present — nothing to do (idempotent re-run)."
  psql_exec status -tA -c "$(demo_counts_sql)" | sed 's/^/[demo] current: /'
  exit 0
fi
if [[ $SEED_RC -ne 0 ]]; then
  echo "[demo] ERROR: seeding failed (psql exit $SEED_RC):" >&2
  echo "$SEED_OUT" >&2
  exit 1
fi
echo "$SEED_OUT" | grep -E "KAN-17 demo seed OK" | sed 's/^/[demo] /' || true

# --- volume assertions (KAN-17 AC-1 bands; enforced for the default volumes) --
COUNTS="$(psql_exec assert -tA -c "$(demo_counts_sql)")"
echo "[demo] $COUNTS"
parse_kv() { tr ' ' '\n' | grep "^$1=" | cut -d= -f2; }
USERS_N="$(parse_kv users <<<"$COUNTS")"
LEDGER_N="$(parse_kv ledger_rows <<<"$COUNTS")"
REDEMPTIONS_N="$(parse_kv redemptions <<<"$COUNTS")"
DAYS_N="$(parse_kv distinct_utc_days <<<"$COUNTS")"

fail=0
if [[ "$DEMO_USERS" == 12 && "$DEMO_DAYS" == 45 ]]; then
  # bands pinned by the KAN-17 BA spec for the default volumes
  if [[ "$USERS_N" -lt 10 || "$USERS_N" -gt 15 ]]; then echo "[demo] ERROR: users=$USERS_N outside 10..15" >&2; fail=1; fi
  if [[ "$LEDGER_N" -lt 200 || "$LEDGER_N" -gt 400 ]]; then echo "[demo] ERROR: ledger_rows=$LEDGER_N outside 200..400" >&2; fail=1; fi
  if [[ "$REDEMPTIONS_N" -lt 20 || "$REDEMPTIONS_N" -gt 40 ]]; then echo "[demo] ERROR: redemptions=$REDEMPTIONS_N outside 20..40" >&2; fail=1; fi
  if [[ "$DAYS_N" -lt 30 ]]; then echo "[demo] ERROR: distinct_utc_days=$DAYS_N < 30" >&2; fail=1; fi
  [[ $fail -ne 0 ]] && exit 1
fi

echo "[demo] done. Silver/gold converge within the pinned bounds (silver <= 120 s,"
echo "[demo] gold <= 180 s); the dashboard is current within ~5 min. Re-run is a no-op;"
echo "[demo] remove everything with: $SCRIPT_DIR/cleanup-demo-data.sh"
