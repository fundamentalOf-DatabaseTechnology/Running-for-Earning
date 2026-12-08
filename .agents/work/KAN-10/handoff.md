# Ticket: KAN-10 — Phase 0: Analytics compose skeleton + PG logical replication enablement
- **Type:** Requirement (Story, child of epic KAN-9 — Big Data Pipeline)
- **Branch:** `feat/KAN-10-analytics-compose-cdc-prereqs`
- **Current Stage:** DEV
- **QA Retry Count:** 0 / 2

## BA Specification
- **Status:** READY
- **Summary / Expected vs. Actual:**
  Stand up the foundation of the analytics stack (see plan: `project-docs/big-data-pipeline-plan.md`, §5 Phase 0) without touching the existing dev/devcontainer compose stack.
- **Acceptance Criteria:**
  - [ ] AC-1: Given the repo root, When `docker compose -f analytics/docker-compose.yml config` is run, Then the file validates and defines the analytics network/volumes skeleton (kafka, kafka-connect, minio, spark, dremio, superset, catalog-db services may be stubbed/defined, not all started by default)
  - [ ] AC-2: Given the app Postgres (`running_rewards`), When `SHOW wal_level;` is queried, Then it returns `logical`; the `debezium` role exists with REPLICATION privilege
  - [ ] AC-3: A logical publication exists containing exactly `users`, `point_ledger`, `redemptions`, `reward_items` (excluding `sessions`, `login_attempts`)
  - [ ] AC-4: Credentials are supplied via `.env` (no hardcoded secrets committed; `.env.example` provided)
  - [ ] AC-5: Given the changes, When the existing dev/devcontainer compose (`db`, `app`) is started, Then it still builds and starts unchanged (`npm test` suite unaffected)
- **Edge Cases & Non-Regression Scope:**
  - Postgres config change must be persistent across `db` container recreation (volume + command/config preserved)
  - Existing schema init (`initdb` scripts) must not conflict with the new replication setup
- **Open Questions:** None (latency target deferred to Phase 2; repo placement decided: this repo)

## Dev Implementation
- **Root Cause / Design Approach:**
  - Analytics stack isolated in a standalone `analytics/docker-compose.yml` (per plan ADR-7): every service is behind the `analytics` compose profile, so `docker compose -f analytics/docker-compose.yml up` starts NOTHING by default and the dev/devcontainer stack stays untouched. All 8 services (kafka KRaft single-broker, kafka-connect/debezium 2.7, minio + minio-init bucket bootstrap, spark 3.5 stub, dremio 26 stub, superset stub, catalog-db for the Iceberg JDBC catalog) share a dedicated network (`running-rewards-analytics`) and named volumes; ports/creds are overridable via env (see `analytics/.env.example`). Memory budget documented in the file header (~8–10 GB full stack; per-service starts recommended on laptops).
  - PG logical replication on the app db (`.devcontainer/docker-compose.yml`): `command: postgres -c wal_level=logical -c max_replication_slots=4 -c max_wal_senders=4` — runtime flags on every start, so they survive container recreation WITHOUT re-initializing the existing data volume. Ports/volumes/healthcheck unchanged.
  - Role + publication are split by lifecycle: `.devcontainer/initdb/02-cdc-replication.sh` (runs once, on first init of a FRESH volume) creates the `debezium` role (LOGIN + REPLICATION, password from `DEBEZIUM_USER`/`DEBEZIUM_PASSWORD` env, idempotent DO block) and adds whichever of the four reward tables already exist. Because the app schema (`src/server/schema.sql`, applied at server startup / by `scripts/dev-up.sh`) does NOT exist yet at initdb time, `analytics/replication/ensure-replication-publication.sql` is the authoritative idempotent "ensure" step: creates `rewards_publication` if missing, adds the four tables when they exist, drops any non-expected member (guarantees AC-3 "exactly"), and grants the `debezium` role SELECT on them. Wired into `scripts/dev-up.sh` (non-fatal on failure) so a normal `dev-up` boot satisfies AC-3 automatically.
  - Credentials via env only (AC-4): `analytics/.env.example` (repo-root template; DEBEZIUM_USER/DEBEZIUM_PASSWORD + all analytics stack ports/creds placeholders). `.gitignore` already ignores `.env` (keeps `!.env.example`). No real secrets committed; compose files use safe dev defaults only.
- **Files Changed:**
  - `analytics/docker-compose.yml` — NEW: profile-gated analytics stack skeleton (AC-1).
  - `analytics/.env.example` — NEW: DEBEZIUM_* + analytics placeholders (AC-4).
  - `analytics/replication/ensure-replication-publication.sql` — NEW: idempotent publication ensure (AC-3).
  - `analytics/replication/ensure-replication-publication.sh` — NEW: applies the SQL via the db container.
  - `.devcontainer/docker-compose.yml` — db: added logical-replication `command` + `DEBEZIUM_USER`/`DEBEZIUM_PASSWORD` passthrough (AC-2).
  - `.devcontainer/initdb/02-cdc-replication.sh` — NEW: fresh-volume role + guarded publication creation (stays here; mounted by docker-entrypoint-initdb.d).
  - `scripts/dev-up.sh` — applies the ensure SQL after schema apply (non-fatal).
  - `project-docs/big-data-pipeline-plan.md`, `.agents/work/KAN-10/handoff.md` — path updates to `analytics/` layout.
- **Tests Added & Executed:**
  - No app-code changes → no new unit tests; regression suite run with the final layout:
  - `cd src && npm run lint` → PASS (tsc --noEmit, exit 0).
  - `cd src && npm test` → PASS: 19 files / 202 tests, 0 failed (Vitest).
  - `docker compose -f analytics/docker-compose.yml config` → valid; `config --services` with no profile → 0 services (nothing starts by default); with `--profile analytics` → all 8 services (kafka, kafka-connect, minio, minio-init, spark, dremio, superset, catalog-db).
  - `docker compose -f .devcontainer/docker-compose.yml config` → valid (dev stack unchanged shape).
  - `bash -n` on both new shell scripts → OK.
  - Runtime verification (Docker available, db container recreated with new command, data volume preserved):
    - AC-2 (part 1): `SHOW wal_level;` → `logical` (also `max_replication_slots=4`, `max_wal_senders=4`). ✅
    - AC-3: ensure SQL applied via `analytics/replication/ensure-replication-publication.sh`; `pg_publication_tables` shows `rewards_publication` = exactly `public.users, public.point_ledger, public.redemptions, public.reward_items` (sessions/login_attempts excluded). ✅
    - AC-2 (part 2) PENDING on this machine (see manual step below): the `debezium` role is created by initdb only on a FRESH volume; this dev db has a pre-existing volume (initdb did not re-run), and the role-creation step was blocked by the local approval policy during dev. Manual one-liner (then re-run the ensure script to pick up the SELECT grants):
      `docker compose -f .devcontainer/docker-compose.yml exec db psql -U postgres -d postgres -c "CREATE ROLE debezium WITH LOGIN REPLICATION PASSWORD '<from .env DEBEZIUM_PASSWORD>';" && ./analytics/replication/ensure-replication-publication.sh`
      Verify: `docker compose -f .devcontainer/docker-compose.yml exec db psql -U postgres -d running_rewards -c "SELECT rolname, rolcanlogin, rolreplication FROM pg_roles WHERE rolname='debezium';"`
    - Full fresh-volume path (role + publication from initdb) can be verified with: `docker compose -f .devcontainer/docker-compose.yml down && docker volume rm devcontainer_postgres-data && docker compose -f .devcontainer/docker-compose.yml up -d db` (DESTRUCTIVE to local dev data — QA to run at their discretion), then the `SHOW wal_level` / `pg_roles` / `pg_publication_tables` checks above.
- **GitHub PR:** https://github.com/fundamentalOf-DatabaseTechnology/Running-for-Earning/pull/19 (DRAFT → `main`, titled "[KAN-10] Phase 0: analytics compose skeleton + PG logical replication").

## QA Verification
- **Verdict:** PENDING
- **AC Verification Notes:**
- **Regression Suite Status:**
- **Failure Details (if FAIL):**
