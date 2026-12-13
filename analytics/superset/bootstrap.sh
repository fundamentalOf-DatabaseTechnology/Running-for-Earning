#!/usr/bin/env bash
# KAN-16 (Phase 6): Superset container bootstrap — replaces the stock
# apache/superset entrypoint so the first-run admin + roles come from
# analytics/.env (KAN-15 convention), then execs the stock gunicorn
# launcher. Idempotent on an existing superset-data volume: on re-init
# create-admin just updates the existing admin's password.
set -e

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
