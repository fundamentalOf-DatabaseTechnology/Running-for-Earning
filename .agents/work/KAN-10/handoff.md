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
  - [ ] AC-1: Given the repo root, When `docker compose -f docker-compose.analytics.yml config` is run, Then the file validates and defines the analytics network/volumes skeleton (kafka, kafka-connect, minio, spark, dremio, superset, catalog-db services may be stubbed/defined, not all started by default)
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
- **Files Changed:**
- **Tests Added & Executed:**
- **GitHub PR:**

## QA Verification
- **Verdict:** PENDING
- **AC Verification Notes:**
- **Regression Suite Status:**
- **Failure Details (if FAIL):**
