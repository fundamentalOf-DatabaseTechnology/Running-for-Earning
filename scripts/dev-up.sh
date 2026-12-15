#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_PORT="${DB_PORT:-54329}"
COMPOSE_FILE="$ROOT/.devcontainer/docker-compose.yml"
DC="docker compose -f $COMPOSE_FILE"
DB_URL="postgres://postgres:postgres@localhost:${DB_PORT}/running_rewards"

log() { printf '\n\033[1;36m[dev-up]\033[0m %s\n' "$*"; }

# Host-side env for the seed script and the dev servers: the compose db
# service publishes localhost:$DB_PORT (see .devcontainer/docker-compose.yml).
# Existing env is respected; this only makes the scripts work without a .env.
export DATABASE_URL="${DATABASE_URL:-postgres://postgres:postgres@localhost:${DB_PORT}/running_rewards}"
export PORT="${PORT:-4000}"

# 1. Start PostgreSQL in Docker
log "Starting PostgreSQL (Docker)..."
$DC up -d db
log "Waiting for PostgreSQL to become healthy..."
for _ in $(seq 1 30); do
  $DC exec -T db pg_isready -U postgres -d running_rewards >/dev/null 2>&1 && break
  sleep 1
done
$DC exec -T db pg_isready -U postgres -d running_rewards >/dev/null

# 2. Create the database + apply the schema — all inside the container
log "Creating database / applying schema (in Docker)..."
$DC exec -T db psql -U postgres -d postgres -tAc \
  "SELECT 1 FROM pg_database WHERE datname = 'running_rewards'" | grep -q 1 \
  || $DC exec -T db psql -U postgres -c "CREATE DATABASE running_rewards;"
$DC exec -T db psql -U postgres -d running_rewards -q < "$ROOT/src/server/schema.sql"

# 2b. Ensure the CDC logical publication (KAN-10 Phase 0) covers exactly the
# four reward tables. Idempotent; non-fatal so dev boot never breaks on it.
log "Ensuring logical replication publication (rewards_publication)..."
if ! $DC exec -T db psql -U postgres -d running_rewards -v ON_ERROR_STOP=1 -q \
     < "$ROOT/analytics/replication/ensure-replication-publication.sql"; then
  log "WARNING: could not ensure rewards_publication — rerun analytics/replication/ensure-replication-publication.sh after the app schema exists."
fi

# 2c. Ensure REPLICA IDENTITY FULL on `users` (KAN-11 Phase 1) so Debezium
# UPDATE events for users carry full before-images. Idempotent; non-fatal so
# dev boot never breaks on it.
log "Ensuring REPLICA IDENTITY FULL on users (CDC before-images)..."
if ! $DC exec -T db psql -U postgres -d running_rewards -v ON_ERROR_STOP=1 -q \
     < "$ROOT/analytics/replication/ensure-replica-identity.sql"; then
  log "WARNING: could not set REPLICA IDENTITY FULL on users — rerun analytics/replication/ensure-replica-identity.sh after the app schema exists."
fi

# 3. Seed QA/Dev accounts (Node pg driver — connects to localhost:54329)
log "Seeding QA/Dev accounts..."
cd "$ROOT/src"
[ -d node_modules ] || npm install
npm run seed

# 3b. Optionally start the full analytics stack (opt-in: --analytics).
# Non-fatal: a failed analytics boot never blocks the dev servers.
if [ "${1:-}" = "--analytics" ]; then
  log "Starting analytics stack (kafka, connect, minio, spark, dremio, superset)..."
  ANALYTICS_UP=1 "$ROOT/analytics/stack.sh" up \
    || log "WARNING: analytics stack failed to start — dev servers continue without it."
fi

# 4. Run API + client
trap 'kill 0' EXIT INT TERM
log "Starting API (http://localhost:4000) + Vite client (http://localhost:5173)..."
npm run dev:server &
npm run dev
wait
