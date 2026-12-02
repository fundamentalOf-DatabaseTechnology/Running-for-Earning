#!/usr/bin/env bash
# Stops the API and the React client inside the container ("down").
# The PostgreSQL db service is managed by the devcontainer itself and is
# left running (its data volume persists for the codespace's lifetime).
set -u

stopped=0

kill_if_live() {
  local pid="$1"
  local state
  state="$(ps -p "$pid" -o state= 2>/dev/null | tr -d '[:space:]')"
  if [ -n "$state" ] && [ "${state:0:1}" != "Z" ]; then
    if kill -TERM "$pid" 2>/dev/null; then
      stopped=1
      sleep 1
      kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
}

# Precise patterns: match the exact bin paths so no unrelated processes
# (VS Code server, this script, etc.) are killed.
for pid in $(ps -axo pid=,command= | awk '/node_modules\/\.bin\/(tsx watch server\/index\.ts|vite)/ && !/awk/ {print $1}'); do
  kill_if_live "$pid"
done

if [ "$stopped" -eq 1 ]; then
  echo "==> App stopped (API + client). Restart with: bash .devcontainer/start-app.sh"
else
  echo "==> No app processes found (already stopped)."
fi
