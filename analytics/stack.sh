#!/usr/bin/env bash
# stack.sh — one command to enable / disable the full analytics stack.
#
# Usage (from anywhere):
#   ./analytics/stack.sh up        # start everything (idempotent)
#   ./analytics/stack.sh down      # stop containers (state/volumes kept)
#   ./analytics/stack.sh destroy   # stop AND wipe all analytics volumes
#   ./analytics/stack.sh status    # show what is running

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

COMPOSE="docker compose --env-file analytics/.env -f analytics/docker-compose.yml --profile analytics"

warn_missing_env() {
  if [ ! -f analytics/.env ]; then
    echo "==> analytics/.env missing — creating from .env.example"
    cp analytics/.env.example analytics/.env
    echo "NOTE: edit analytics/.env if the defaults do not fit your machine."
  fi
}

up() {
  warn_missing_env

  echo "==> Starting the analytics stack"
  $COMPOSE up -d

  echo "==> Registering Debezium CDC source connector (idempotent)"
  ./analytics/connect/register-connector.sh || echo "WARN: connector registration failed; continuing."

  echo "==> Registering S3 sink connector (idempotent)"
  ./analytics/connect/register-s3-sink.sh || echo "WARN: sink registration failed; continuing."

  echo "==> Provisioning Dremio (admin, S3 sources, reflections)"
  ./analytics/dremio/provision.sh || echo "WARN: Dremio provisioning failed; the stack is still up."

  echo "==> Provisioning Superset (datasets + dashboard)"
  ./analytics/superset/provision.sh || echo "WARN: Superset provisioning failed; the stack is still up."

  echo ""
  echo "Analytics stack is up."
  echo "  - Superset dashboard: http://localhost:8088"
  echo "  - Kafka UI:           http://localhost:8085"
  echo "  - MinIO console:      http://localhost:9001"
  echo "  - Dremio UI:          http://localhost:9047"
}

down() {
  echo "==> Stopping analytics stack (volumes and state are kept)"
  $COMPOSE down
  echo "Done. Re-run ./analytics/stack.sh up to resume."
}

destroy() {
  echo "This will DELETE all analytics containers AND volumes (Kafka offsets,"
  echo "MinIO lake data, Dremio/Superset state, catalog DB). The app database"
  echo "in .devcontainer is NOT touched."
  read -r -p "Type 'yes' to continue: " confirm
  if [ "$confirm" != "yes" ]; then
    echo "Aborted — nothing was deleted."
    exit 1
  fi
  echo "==> Tearing down analytics stack including volumes"
  $COMPOSE down -v
  echo "Done. All analytics state is wiped."
}

case "${1:-}" in
  up)      up ;;
  down)    down ;;
  destroy) destroy ;;
  status)  $COMPOSE ps ;;
  *)       echo "Usage: $0 {up|down|destroy|status}"; exit 1 ;;
esac
