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

The app starts itself: on every container start (including after an idle stop
or machine restart), `postStartCommand` runs `.devcontainer/start-app.sh`,
which waits for PostgreSQL, launches the API (health-checked on port 4000),
and starts the client on port 5173 with the correct forwarded API URL. No
manual commands needed.

Manual control inside the codespace:

```bash
bash .devcontainer/start-app.sh   # up / restart (idempotent)
bash .devcontainer/stop-app.sh    # down (stops API + client; db keeps running)
tail -20 /tmp/api.log /tmp/vite.log   # logs
```

Port **5173** auto-forwards and opens in your browser (Ports panel if not).
Complete the onboarding flow, then reload the page — you should land on the
dashboard (AC-2), not the carousel.

> Note: the client's Vite config allows the `*.app.github.dev` forwarded-host
> names (`server.allowedHosts` in `src/vite.config.ts`). Vite >= 5.4.12 blocks
> requests with a non-localhost `Host` header, which is exactly what the
> Codespaces proxy sends — without that setting the page would never load.

## 3. Optional checks in the codespace

```bash
npm --prefix src run lint                                   # typecheck
DATABASE_URL=postgres://postgres:postgres@db:5432/running_rewards_test npm --prefix src test
psql "postgres://postgres:postgres@db:5432/running_rewards" -c 'SELECT * FROM users;'
```

## 4. Using this codespace as your test deployment

The codespace behaves like a small test deployment:

- **The app starts itself.** See step 2 above; `postStartCommand` runs
  `.devcontainer/start-app.sh` on every container start. If the port page
  shows HTTP 502 right after a restart, the container was still booting —
  wait a few seconds and reload. Recover with `bash .devcontainer/start-app.sh`.
- **Data survives restarts.** The `postgres-data` volume persists for the
  lifetime of the codespace, so a test user you created stays onboarded
  across stops — convenient for verifying AC-2 (relaunch lands on the
  dashboard, not the carousel).
- **Idle timeout.** GitHub stops the machine after inactivity (default
  30 min). This is a GitHub account setting, not devcontainer config:
  github.com → Settings → Codespaces → **Default idle timeout** → up to
  240 minutes. After a stop, reopening the codespace restarts the app
  automatically; if the port page shows HTTP 502, the container was
  still booting — wait a few seconds and reload.
- **Stop/cost control.** Codespaces → your codespace → `...` → **Stop
  codespace** when you are done for the day; the volume and your test
  data are kept.
- **Logs.** If the app ever fails to appear: `tail -20 /tmp/api.log
  /tmp/vite.log` inside the codespace.
## 5. Cleanup

Codespaces → delete the codespace when done for good (the
`postgres-data` volume is deleted with it; nothing persists on GitHub).

## Local alternative (no GitHub VM)

```bash
docker run -d --name running-rewards-pg -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=running_rewards -p 5432:5432 postgres:16-alpine
cp src/.env.example src/.env
npm --prefix src install
npm --prefix src run dev:server          # terminal 1
npm --prefix src run dev                 # terminal 2
```
