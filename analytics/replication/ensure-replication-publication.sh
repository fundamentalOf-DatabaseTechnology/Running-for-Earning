#!/usr/bin/env bash
# KAN-10 (Phase 0): apply analytics/replication/ensure-replication-publication.sql against
# the dev Postgres (db service in .devcontainer/docker-compose.yml).
# Idempotent — safe to run repeatedly. Run AFTER the app schema exists
# (server startup or scripts/dev-up.sh applies it).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT/.devcontainer/docker-compose.yml"

docker compose -f "$COMPOSE_FILE" exec -T db \
  psql -v ON_ERROR_STOP=1 -U postgres -d running_rewards \
  < "$ROOT/analytics/replication/ensure-replication-publication.sql"
