#!/usr/bin/env bash
# One-time codespace setup: install deps, wire .env, apply the schema.
set -euo pipefail

cd /workspace

echo "==> Installing npm dependencies (src/)"
npm --prefix src install

echo "==> Writing src/.env (db service hostname from docker-compose)"
if [ ! -f src/.env ]; then
  cat > src/.env <<'EOF'
DATABASE_URL=postgres://postgres:postgres@db:5432/running_rewards
PORT=4000
EOF
fi

echo "==> Waiting for PostgreSQL"
until pg_isready -h db -U postgres -d running_rewards -q; do
  sleep 1
done

echo "==> Applying schema (src/server/schema.sql)"
psql "postgres://postgres:postgres@db:5432/running_rewards" \
  -v ON_ERROR_STOP=1 -f src/server/schema.sql

echo "==> Setup complete."
echo "    Terminal 1: npm --prefix src run dev:server"
echo "    Terminal 2: VITE_API_BASE_URL=https://\$CODESPACE_NAME-4000.app.github.dev npm --prefix src run dev"
