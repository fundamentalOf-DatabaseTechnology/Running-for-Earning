# Ticket: KAN-10 — Phase 0: Analytics compose skeleton + PG logical replication enablement
- **Type:** Requirement (Story, child of epic KAN-9 — Big Data Pipeline)
- **Branch:** `feat/KAN-10-analytics-compose-cdc-prereqs`
- **Current Stage:** QA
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
    - AC-2 (part 2) COMPLETED by coordinator with explicit user approval (2025-12): role created on the pre-existing volume with the dev-default password from `analytics/.env.example`:
      `docker compose -f .devcontainer/docker-compose.yml exec db psql -U postgres -d postgres -c "CREATE ROLE debezium WITH LOGIN REPLICATION PASSWORD 'debezium';"` then `./analytics/replication/ensure-replication-publication.sh` (SELECT grants).
      Verified live: `pg_roles` → `debezium: rolreplication=t`; `pg_publication_tables` → exactly the 4 reward tables. ✅ AC-2 fully satisfied on this machine.
      Note: password is the documented dev default (matches `analytics/.env.example`); production/real credentials must come from `.env` (never committed).
    - Full fresh-volume path (role + publication from initdb) can be verified with: `docker compose -f .devcontainer/docker-compose.yml down && docker volume rm devcontainer_postgres-data && docker compose -f .devcontainer/docker-compose.yml up -d db` (DESTRUCTIVE to local dev data — QA to run at their discretion), then the `SHOW wal_level` / `pg_roles` / `pg_publication_tables` checks above.
- **GitHub PR:** https://github.com/fundamentalOf-DatabaseTechnology/Running-for-Earning/pull/19 (DRAFT → `main`, titled "[KAN-10] Phase 0: analytics compose skeleton + PG logical replication").

## QA Verification
- **Verdict:** PASS
- **QA run:** branch `feat/KAN-10-analytics-compose-cdc-prereqs` @ `73b43cb` (in sync with `origin/feat/KAN-10-analytics-compose-cdc-prereqs`; PR #19 draft). All checks re-run independently by QA, not taken from dev notes.
- **AC Verification Notes:**
  - **AC-1 PASS** — `docker compose -f analytics/docker-compose.yml config` → exit 0 (valid). `config --services` with no profile → 0 services (nothing starts by default). With `--profile analytics` → exactly 8 services: kafka, kafka-connect, minio, minio-init, spark, dremio, superset, catalog-db. All services carry `profiles: ["analytics"]`; dedicated network `running-rewards-analytics` + named volumes defined; ports/creds env-overridable.
  - **AC-2 PASS** — live db container (`devcontainer-db-1`, postgres:16-alpine, up & healthy): `SHOW wal_level;` → `logical`; `max_replication_slots=4`, `max_wal_senders=4`. `pg_roles` → `debezium`, `rolreplication=true`, `rolcanlogin=true`. Role verified working: connected as `debezium` (password from `analytics/.env.example`) and ran `SELECT current_user` → `debezium`.
  - **AC-3 PASS** — `pg_publication_tables` for `rewards_publication` → exactly `public.users`, `public.point_ledger`, `public.redemptions`, `public.reward_items` (4 rows, no others). `sessions` and `login_attempts` both exist in the schema and are NOT members — exclusion confirmed meaningful. Only one publication exists (`rewards_publication`). `debezium` has SELECT on all 4 tables + USAGE on schema public.
  - **AC-4 PASS** — `git diff main...HEAD` secret grep: no real secrets added. Only matches are `change-me-*` placeholders in `analytics/.env.example` (DEBEZIUM/MINIO/CATALOG_DB) and the pre-existing dev-default `POSTGRES_PASSWORD: postgres` line (context from `main`, not added by this PR). `analytics/.env.example` exists with placeholder-only values; `kafka-connect`'s `DATABASE_PASSWORD` defaults to empty (good). `.gitignore` rules `.env` / `.env.*` / `!.env.example` present; `git check-ignore` confirms `analytics/.env` is ignored.
  - **AC-5 PASS** — `cd src && npm run lint` (tsc --noEmit) → clean, exit 0. `cd src && npm test` → 19 files / 202 tests, all passed, 0 failed. `docker compose -f .devcontainer/docker-compose.yml config` → exit 0, valid; services unchanged (`db`, `app`).
- **Regression Suite Status:** PASS (lint + 202/202 tests + devcontainer compose config valid). db change is additive (one `command:` line + two env passthroughs); existing `POSTGRES_*`, ports, volumes, healthcheck untouched.
- **File-Level Review:** PASS.
  - `analytics/docker-compose.yml` — well structured: all 8 services profile-gated, KRaft single-broker Kafka config sensible (RF=1 demo defaults), healthchecks on kafka/kafka-connect/minio/catalog-db, one-shot `minio-init` with `mb --ignore-existing` (idempotent), memory budget documented in header, spark/superset are explicit stubs.
  - `analytics/replication/ensure-replication-publication.sql` — genuinely idempotent: creates publication if missing, adds only existing expected tables, DROPS any non-expected member (enforces AC-3 "exactly"), grants guarded by role existence. Re-runnable by design.
  - `.devcontainer/initdb/02-cdc-replication.sh` — idempotent DO block (CREATE-or-ALTER role), `set -euo pipefail` + `ON_ERROR_STOP`, publication created only when ≥1 reward table exists (correct: initdb runs before app schema).
  - `scripts/dev-up.sh` — additive, non-fatal ensure step after schema apply. `bash -n` OK on both new scripts. **No files under `src/` touched** (app code untouched, confirmed via `git diff main...HEAD --stat`).
- **Failure Details (if FAIL):** n/a — PASS.
- **QA Concerns for later phases (non-blocking):**
  1. Dev-default fallback `DEBEZIUM_PASSWORD: ${DEBEZIUM_PASSWORD:-debezium}` is committed in `.devcontainer/docker-compose.yml` (and as the fallback in the initdb script). Acceptable for dev (matches documented default), but production must source real credentials from `.env` — consider an empty default like kafka-connect's `DATABASE_PASSWORD` for consistency.
  2. The initdb script interpolates `$DEBEZIUM_PASSWORD` directly into the SQL heredoc — a password containing a single quote would break the DO block (dev-only risk; fine with placeholder values).
  3. Fresh-volume initdb path (role + publication created by `02-cdc-replication.sh`) was reviewed statically only — runtime verification would require the destructive volume re-creation listed in Dev Implementation; QA did not run it (data-preservation constraint). The pre-existing-volume path was fully verified live instead.
  4. Untracked file `project-docs/ai_coding_tools_and_good_practices.html` present in the working tree — not part of this PR; coordinator to decide whether to commit or remove.
- **Wiring note for Phase 1+:** `DATABASE_PORT` default in `analytics/docker-compose.yml` is `54329` (published dev-db port); keep in mind when the connector config lands.
