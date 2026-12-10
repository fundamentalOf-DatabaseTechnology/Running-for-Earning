#!/usr/bin/env bash
# KAN-12 (Phase 2): register the MinIO S3 sink connector `rewards-s3-sink`
# (analytics/connect/rewards-s3-sink.json) with Kafka Connect. Pattern of the
# Phase 1 register-connector.sh (rewards-cdc source — that script is untouched).
#
# Idempotent — safe to run repeatedly:
#   - POST /connectors -> 201 Created  : registered
#   - POST /connectors -> 409 Conflict : already registered with an identical
#     config -> treated as SUCCESS (sink offsets live in connect-offsets and
#     are never touched on re-register).
#
# Fails fast with a clear error when:
#   - the S3 sink plugin (io.confluent.connect.s3.S3SinkConnector) is not
#     loaded — run analytics/connect/download-s3-sink-plugin.sh and recreate
#     kafka-connect (debezium/connect does not ship the plugin);
#   - MINIO_ROOT_USER / MINIO_ROOT_PASSWORD are empty (compose defaults
#     minioadmin are placeholders, NOT committed credentials — set them in
#     analytics/.env, gitignored).
#
# KAFKA_CONNECT_URL overrides the target (default http://localhost:8083).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONFIG_FILE="$ROOT/analytics/connect/rewards-s3-sink.json"

# Pick up analytics/.env (gitignored, never committed) like compose does.
if [ -f "$ROOT/analytics/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/analytics/.env"
  set +a
fi

CONNECT_URL="${KAFKA_CONNECT_URL:-http://localhost:${KAFKA_CONNECT_HOST_PORT:-8083}}"
MINIO_ROOT_USER="${MINIO_ROOT_USER:-}"
MINIO_ROOT_PASSWORD="${MINIO_ROOT_PASSWORD:-}"

if [ -z "$MINIO_ROOT_USER" ] || [ -z "$MINIO_ROOT_PASSWORD" ]; then
  echo "ERROR: MINIO_ROOT_USER / MINIO_ROOT_PASSWORD are empty. Copy" >&2
  echo "analytics/.env.example to analytics/.env and set both (they must" >&2
  echo "match the minio service credentials in the same file)." >&2
  exit 1
fi

if ! curl -sf "$CONNECT_URL/connector-plugins" | grep -q io.confluent.connect.s3.S3SinkConnector; then
  echo "ERROR: io.confluent.connect.s3.S3SinkConnector is not loaded in Kafka" >&2
  echo "Connect (debezium/connect does not ship it). Run:" >&2
  echo "  ./analytics/connect/download-s3-sink-plugin.sh" >&2
  echo "  docker compose --env-file analytics/.env -f analytics/docker-compose.yml \\" >&2
  echo "    --profile analytics up -d --force-recreate kafka-connect" >&2
  exit 1
fi

# Resolve the ${VAR} placeholders in the connector JSON with the values above.
# `|` is the sed delimiter; escape any occurrence in the substituted values.
esc() { printf '%s' "$1" | sed -e 's/[&|\\]/\\&/g'; }
PAYLOAD="$(sed -e "s|\${MINIO_ROOT_USER}|$(esc "$MINIO_ROOT_USER")|g" \
               -e "s|\${MINIO_ROOT_PASSWORD}|$(esc "$MINIO_ROOT_PASSWORD")|g" \
               "$CONFIG_FILE")"

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
HTTP_CODE="$(curl -s -o "$TMP" -w '%{http_code}' \
  -X POST -H 'Content-Type: application/json' -d "$PAYLOAD" \
  "$CONNECT_URL/connectors")"

case "$HTTP_CODE" in
  201)
    echo "Connector 'rewards-s3-sink' registered (201 Created)."
    ;;
  409)
    echo "Connector 'rewards-s3-sink' already registered with an identical config (409) — OK."
    ;;
  *)
    echo "ERROR: Kafka Connect returned HTTP $HTTP_CODE:" >&2
    cat "$TMP" >&2
    exit 1
    ;;
esac

echo
echo "Connector status:"
curl -sf "$CONNECT_URL/connectors/rewards-s3-sink/status" || {
  echo "(status endpoint not ready yet — check again in a few seconds:"
  echo "  curl $CONNECT_URL/connectors/rewards-s3-sink/status)"
}
