#!/usr/bin/env bash
# KAN-11 (Phase 1): apply analytics/replication/ensure-replica-identity.sql against
# the dev Postgres (db service in .devcontainer/docker-compose.yml) so Debezium
# UPDATE events for `users` carry full before-images.
# Idempotent — safe to run repeatedly. Run AFTER the app schema exists.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT/.devcontainer/docker-compose.yml"

docker compose -f "$COMPOSE_FILE" exec -T db \
  psql -v ON_ERROR_STOP=1 -U postgres -d running_rewards \
  < "$ROOT/analytics/replication/ensure-replica-identity.sql"
