# Ticket: KAN-16 — Phase 6: Superset dashboard (end-to-end demo)
- **Type:** Requirement (Story — part of epic KAN-9)
- **Branch:** `feat/KAN-16-superset-dashboard`
- **Current Stage:** BA
- **QA Retry Count:** 0 / 2

## BA Specification
- **Status:** READY_FOR_DEV

### Summary / Expected vs. Actual
Phase 6 (per plan §5 Phase 6 + ADR-6) replaces the `superset` stub in `analytics/docker-compose.yml` (currently `apache/superset:latest` + `sleep infinity`) with a working BI layer:

1. **Custom Superset image** — Dockerfile under `analytics/superset/` installing the pinned `sqlalchemy-dremio` driver (ADR-6); compose `superset` service switches to this image and a real Superset launch (no more `sleep infinity` stub).
2. **Dremio connection** — a Superset database connection to Dremio (port 31010 / Flight/ODBC endpoint exposed as `DREMIO_ODBC_HOST_PORT`, default 31010) created from credentials in `analytics/.env` only, using the KAN-15 `provision.sh` credential convention (`DREMIO_ADMIN_USER` / `DREMIO_ADMIN_PASSWORD` / `DREMIO_HOST`, the latter defaulting to `http://localhost:${DREMIO_UI_HOST_PORT:-9047}` when unset).
3. **Dashboard "Rewards Economy"** with the 4 required visualizations, all sourced from the Dremio `gold.*` datasets provisioned in KAN-15:
   - **Points earned vs redeemed vs expired over time** — line chart on `gold.daily_points` (`day`, `earned_points`, `redeemed_points`, `expired_points`; `net_points` optional series).
   - **Redemption funnel** — from `gold.redemption_funnel` (`item_slug`, `item_title`, `status`, `points_spent`, `distinct_users`, …).
   - **Top rewards** — from `gold.top_rewards` (`popularity_rank`, `item_title`, `redemption_count`, `points_spent`, `stock_pressure`, …).
   - **Expiring-soon table** — from `gold.expiring_soon` (`user_id`, `expiring_points`, `earliest_expires_at`, `window_days`).

Expected: dashboard renders live Dremio data and reflects new app activity (earn/redeem) end-to-end. Actual (pre-Phase-6): superset service is an inert stub; no driver, no connection, no dashboard.

### Acceptance Criteria
- **AC-1 — Custom image builds & Superset first-run setup**
  - Given the repo on `feat/KAN-16-superset-dashboard`, when `analytics/superset/` Dockerfile is built and `docker compose --env-file analytics/.env -f analytics/docker-compose.yml --profile analytics up -d superset` runs, then the image builds with `sqlalchemy-dremio` pinned to an explicit version, and Superset is reachable at `http://localhost:${SUPERSET_HOST_PORT:-8088}`.
  - Given a **fresh** `superset-data` volume, when Superset first starts, then the standard first-run admin setup completes (admin user creatable; `superset-init`/bootstrap runs idempotently) and the login page works.
  - Given an **existing** `superset-data` volume from a prior run (re-init path), when Superset restarts, then it comes up without setup errors and previously created dashboards/connections persist.
- **AC-2 — Dremio connection from env only**
  - Given credentials in `analytics/.env` (`DREMIO_ADMIN_USER`, `DREMIO_ADMIN_PASSWORD`, `DREMIO_HOST`; gitignored), when the Dremio database connection is created in Superset (scripted or documented manual step), then the connection tests OK and queries `gold.*` datasets, and **no** credential literal appears in any committed file (Dockerfile, compose, scripts, dashboard export). Non-secret defaults follow the KAN-15 convention (`DREMIO_HOST` may default to `http://localhost:${DREMIO_UI_HOST_PORT:-9047}`).
- **AC-3 — "Rewards Economy" dashboard renders real data**
  - Given KAN-15 datasets are provisioned and gold tables contain data (KAN-14 pipeline ran), when the dashboard is opened in Superset, then all 4 visualizations render against the correct Dremio datasets with non-empty, plausible values matching a spot-check query (e.g. `provision.sh --verify` / direct SQL on `gold.daily_points`): line chart (`gold.daily_points`), funnel (`gold.redemption_funnel`), top rewards (`gold.top_rewards`), expiring-soon table (`gold.expiring_soon`).
- **AC-4 — End-to-end demo within latency target**
  - Given the full analytics stack is up (kafka, kafka-connect, minio, spark, dremio, superset, catalog-db) and the app is running, when an earn/redeem points event is performed in the app, then the event flows Debezium → Kafka → S3 sink → bronze → Spark → `gold.daily_points` (and relevant gold tables) and the change is visible on the "Rewards Economy" dashboard within the demo latency target of **≤ ~5 minutes** worst case (Spark micro-batch trigger + gold recompute + Dremio refresh/reflection).
- **Non-regression**
  - `docker compose --env-file analytics/.env -f analytics/docker-compose.yml config -q` exits 0.
  - No changes under `src/` or `.devcontainer/`; dev/devcontainer stack untouched (ADR-7).
  - Existing connectors (Debezium source, S3 sink) and Spark silver/gold jobs behave as before — no changes to their configs or code paths.
  - No credential literals committed anywhere (spot-check diff: Dockerfile, compose, scripts, any exported dashboard assets).

### Edge Cases & Non-Regression Scope
- **Fresh vs existing `superset-data` volume:** fresh volume → first-run admin setup path must work; existing volume → re-init must be non-destructive (no dashboard/connection loss, no duplicate setup failure). Volume wipe + rebuild is an acceptable documented reset, but must be explicit, not a silent side effect of `up`.
- **Dremio restart:** with Dremio bounced (e.g. `docker compose restart dremio`), Superset should recover — subsequent dashboard queries succeed after Dremio is back (connection error state acceptable only transiently while Dremio is down); no need to recreate the Superset database connection.
- **Missing / empty gold rows:** dashboard visualizations must degrade gracefully (empty state / "no data" chart) when a gold table has zero rows for the window (e.g. brand-new volume before any app activity); no dashboard crash or broken-query error state as the steady state.
- **Reflection/refresh timing:** Dremio reflections (KAN-15, incl. ON_DEMAND) may serve slightly stale aggregates; within the ~5 min AC-4 budget this is acceptable — the check is dashboard-visible data, not Dremio raw-query freshness.
- **Out of scope:** `src/` app changes, `.devcontainer/`, Phase 7 items (seed data generator, restart-resilience soak test, retention policy), and any Dremio dataset/reflection re-provisioning beyond what KAN-15 shipped.

### Open Questions
None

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
