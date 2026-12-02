#!/usr/bin/env bash
# Auto-starts the API and the React client whenever the container starts
# (devcontainer.json postStartCommand), so the app is live on forwarded
# port 5173 without any manual commands. Safe to re-run at any time as a
# manual "up" / restart command.
set -u
cd /workspace

# Stop stale instances from a previous container start. Patterns are anchored
# to the exact binary paths so they cannot match this script's own command
# line or unrelated VS Code server processes.
pkill -f "node_modules/\.bin/tsx watch server/index\.ts" 2>/dev/null || true
pkill -f "node_modules/\.bin/vite" 2>/dev/null || true
sleep 1

# 1. Wait for PostgreSQL (on a stopped-and-restarted codespace the db
#    container may still be recovering; the API exits FATAL without it).
echo "==> Waiting for PostgreSQL (db:5432)"
if ! timeout 60 bash -c 'until pg_isready -h db -U postgres -d running_rewards -q; do sleep 1; done'; then
  echo "ERROR: PostgreSQL did not become ready within 60s; aborting auto-start." >&2
  exit 1
fi

# 2. Start the API, then verify it is actually serving before starting the
#    client (a dead API behind a live page is the worst failure to debug).
echo "==> Starting API (log: /tmp/api.log)"
nohup npm --prefix src run dev:server > /tmp/api.log 2>&1 &

api_healthy() {
  curl -sf -m 2 http://localhost:4000/api/health > /dev/null 2>&1
}

api_up=0
for _ in $(seq 1 30); do
  if api_healthy; then
    api_up=1
    echo "==> API healthy on :4000"
    break
  fi
  sleep 1
done

if [ "$api_up" -ne 1 ]; then
  echo "ERROR: API did not become healthy on :4000. Last log lines:" >&2
  tail -20 /tmp/api.log >&2
  exit 1
fi

# 3. Start the client. In Codespaces the browser reaches the API through the
#    forwarded 4000 URL; vite binds all interfaces (see vite.config.ts) and
#    allows the app.github.dev host names.
echo "==> Starting client (log: /tmp/vite.log)"
VITE_API_BASE_URL="https://${CODESPACE_NAME:-localhost}-4000.app.github.dev" \
  nohup npm --prefix src run dev > /tmp/vite.log 2>&1 &

echo "==> App starting on :5173 (open the forwarded Ports panel if it does not open by itself)"
echo "==> Restart later with: bash .devcontainer/start-app.sh   Stop with: bash .devcontainer/stop-app.sh"
