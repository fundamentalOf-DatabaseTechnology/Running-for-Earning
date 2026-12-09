#!/usr/bin/env bash
# KAN-11 (Phase 1): register the Debezium PostgreSQL source connector
# `rewards-cdc` (analytics/connect/rewards-connector.json) with Kafka Connect.
#
# Idempotent — safe to run repeatedly:
#   - POST /connectors -> 201 Created  : registered
#   - POST /connectors -> 409 Conflict : already registered with an identical
#     config -> treated as SUCCESS (the replication slot `rewards_slot` is
#     never touched on re-register; it holds the CDC resume position).
#
# Config values come from the Phase 0 wiring (analytics/docker-compose.yml):
#   analytics/.env (if present) overrides the dev defaults, same as compose:
#     DATABASE_HOST (default host.docker.internal), DATABASE_PORT (54329),
#     DATABASE_NAME (running_rewards), DEBEZIUM_USER (debezium),
#     DEBEZIUM_PASSWORD (empty default — an .env / exported var is required).
#   KAFKA_CONNECT_URL overrides the target (default http://localhost:8083).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONFIG_FILE="$ROOT/analytics/connect/rewards-connector.json"

# Pick up analytics/.env (gitignored, never committed) like compose does.
if [ -f "$ROOT/analytics/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/analytics/.env"
  set +a
fi

CONNECT_URL="${KAFKA_CONNECT_URL:-http://localhost:${KAFKA_CONNECT_HOST_PORT:-8083}}"
DATABASE_HOST="${DATABASE_HOST:-host.docker.internal}"
DATABASE_PORT="${DATABASE_PORT:-54329}"
DATABASE_NAME="${DATABASE_NAME:-running_rewards}"
DATABASE_USER="${DEBEZIUM_USER:-debezium}"
DATABASE_PASSWORD="${DEBEZIUM_PASSWORD:-}"

# Resolve the ${VAR} placeholders in the connector JSON with the values above.
# `|` is the sed delimiter; escape any occurrence in the substituted values.
esc() { printf '%s' "$1" | sed -e 's/[&|\\]/\\&/g'; }
PAYLOAD="$(sed -e "s|\${DATABASE_HOST}|$(esc "$DATABASE_HOST")|g" \
               -e "s|\${DATABASE_PORT}|$(esc "$DATABASE_PORT")|g" \
               -e "s|\${DATABASE_USER}|$(esc "$DATABASE_USER")|g" \
               -e "s|\${DATABASE_PASSWORD}|$(esc "$DATABASE_PASSWORD")|g" \
               -e "s|\${DATABASE_NAME}|$(esc "$DATABASE_NAME")|g" \
               "$CONFIG_FILE")"

if [ -z "$DATABASE_PASSWORD" ]; then
  echo "ERROR: DEBEZIUM_PASSWORD is empty. Copy analytics/.env.example to analytics/.env" >&2
  echo "and set DEBEZIUM_PASSWORD (dev default on the existing db volume: 'debezium')." >&2
  exit 1
fi

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
HTTP_CODE="$(curl -s -o "$TMP" -w '%{http_code}' \
  -X POST -H 'Content-Type: application/json' -d "$PAYLOAD" \
  "$CONNECT_URL/connectors")"

case "$HTTP_CODE" in
  201)
    echo "Connector 'rewards-cdc' registered (201 Created)."
    ;;
  409)
    echo "Connector 'rewards-cdc' already registered with an identical config (409) — OK."
    ;;
  *)
    echo "ERROR: Kafka Connect returned HTTP $HTTP_CODE:" >&2
    cat "$TMP" >&2
    exit 1
    ;;
esac

echo
echo "Connector status:"
curl -sf "$CONNECT_URL/connectors/rewards-cdc/status" || {
  echo "(status endpoint not ready yet — check again in a few seconds:"
  echo "  curl $CONNECT_URL/connectors/rewards-cdc/status)"
}
