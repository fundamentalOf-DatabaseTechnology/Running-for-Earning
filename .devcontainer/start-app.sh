#!/usr/bin/env bash
# Auto-starts the API and the React client whenever the container starts
# (devcontainer.json postStartCommand), so the app is live on forwarded
# port 5173 without any manual commands.
set -u
cd /workspace

# Stop stale instances from a previous container start.
pkill -f "tsx watch server/index.ts" 2>/dev/null || true
pkill -f "vite" 2>/dev/null || true
sleep 1

echo "==> Starting API (log: /tmp/api.log)"
nohup npm --prefix src run dev:server > /tmp/api.log 2>&1 &

for _ in $(seq 1 30); do
  if curl -sf http://localhost:4000/api/health > /dev/null 2>&1; then
    echo "==> API healthy on :4000"
    break
  fi
  sleep 1
done

echo "==> Starting client (log: /tmp/vite.log)"
# In Codespaces the browser reaches the API through the forwarded 4000 URL.
VITE_API_BASE_URL="https://${CODESPACE_NAME:-localhost}-4000.app.github.dev" \
  nohup npm --prefix src run dev > /tmp/vite.log 2>&1 &

echo "==> App starting on :5173 (open the forwarded Ports panel if it does not open by itself)"
