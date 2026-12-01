# Test US-02 Onboarding on a GitHub VM (Codespaces)

The `.devcontainer/` setup provisions a GitHub Codespace VM with Node 22,
PostgreSQL 16, the npm dependencies, and the applied schema — so you can click
through the onboarding flow in a browser before approving the merge.

## 1. Create the codespace

1. Open https://github.com/fundamentalOf-DatabaseTechnology/Running-for-Earning
2. Switch to the branch `feat/KAN-5-implement-us-02` (this setup lives on that branch).
3. **Code → Codespaces → Create codespace on `feat/KAN-5-implement-us-02`.**

The first start runs `.devcontainer/setup.sh` automatically: it installs
dependencies, points `src/.env` at the `db` service, and applies
`src/server/schema.sql` (tables `users` and `point_ledger`, nothing seeded).
A `running_rewards_test` database is also created for `npm test`.

## 2. Run the app

Two terminals in the codespace:

```bash
# Terminal 1 — API (listens on 4000)
npm --prefix src run dev:server

# Terminal 2 — React client (listens on 5173)
# VITE_API_BASE_URL points the browser at the forwarded API port.
VITE_API_BASE_URL=https://$CODESPACE_NAME-4000.app.github.dev npm --prefix src run dev
```

Port **5173** auto-forwards and opens in your browser (Ports panel if not).
Complete the onboarding flow, then reload the page — you should land on the
dashboard (AC-2), not the carousel.

## 3. Optional checks in the codespace

```bash
npm --prefix src run lint                                   # typecheck
DATABASE_URL=postgres://postgres:postgres@db:5432/running_rewards_test npm --prefix src test
psql "postgres://postgres:postgres@db:5432/running_rewards" -c 'SELECT * FROM users;'
```

## 4. Cleanup

Codespaces → delete the codespace when done (the `postgres-data` volume is
deleted with it; nothing persists on GitHub).

## Local alternative (no GitHub VM)

```bash
docker run -d --name running-rewards-pg -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=running_rewards -p 5432:5432 postgres:16-alpine
cp src/.env.example src/.env
npm --prefix src install
npm --prefix src run dev:server          # terminal 1
npm --prefix src run dev                 # terminal 2
```
