#!/usr/bin/env bash
# KAN-16 (Phase 6): Superset container bootstrap — replaces the stock
# apache/superset entrypoint so the first-run admin + roles come from
# analytics/.env (KAN-15 convention), then execs the stock gunicorn
# launcher. Idempotent on an existing superset-data volume: on re-init
# create-admin just updates the existing admin's password.
set -e

# KAN-16 rework loop 1 (QA defect 1): compose injects the Dremio admin
# credentials (DREMIO_ADMIN_USER / DREMIO_ADMIN_PASSWORD from
# analytics/.env); SUPERSET_ADMIN_* are optional overrides. Without the
# fallback a fresh superset-data volume bootstraps an admin with an EMPTY
# username and the .env login then fails ("Not authorized").
SUPERSET_ADMIN_USER="${SUPERSET_ADMIN_USER:-${DREMIO_ADMIN_USER:-}}"
SUPERSET_ADMIN_PASSWORD="${SUPERSET_ADMIN_PASSWORD:-${DREMIO_ADMIN_PASSWORD:-}}"
if [ -z "$SUPERSET_ADMIN_USER" ] || [ -z "$SUPERSET_ADMIN_PASSWORD" ]; then
  echo "bootstrap ERROR: DREMIO_ADMIN_USER / DREMIO_ADMIN_PASSWORD are" >&2
  echo "empty — set both in analytics/.env (gitignored, never committed)." >&2
  exit 1
fi

echo "superset bootstrap: applying DB migrations..."
superset db upgrade

echo "superset bootstrap: creating/updating admin '${SUPERSET_ADMIN_USER}'..."
superset fab create-admin \
  --username "${SUPERSET_ADMIN_USER}" \
  --password "${SUPERSET_ADMIN_PASSWORD}" \
  --firstname Superset \
  --lastname Admin \
  --email admin@localhost || echo "bootstrap: admin '${SUPERSET_ADMIN_USER}' already exists — skipping"

echo "superset bootstrap: setting up roles and permissions..."
superset init

echo "superset bootstrap: done — starting the web server."
exec /usr/bin/run-server.sh
