---
title: "Running & Earning: Full-Stack Data Platform"
subtitle: "From a points app to a CDC lakehouse with live dashboards"
date: "2026-12-16 · branch Chiranjeev-Sharma"
---

# Running & Earning

- A running-rewards app: log or live-track a run, earn points, redeem them for rewards
- One operational PostgreSQL database feeding two analytics paths: a star schema and a medallion lakehouse
- Built by a BA → UX → Dev → QA agent pipeline over 5 sprints
- Every number in this deck comes from the repo, `handoff.md` or a `verify_gold.py` run

::: notes
Sources: CLAUDE.md (stack, workflow), .agents/work/handoff.md (Sprints 1–5), project-docs/verify_gold_output.txt.
:::

---

# The App

- **Stack:** React 18.3 + Vite 5.4 · Express on Node ≥ 22 · PostgreSQL 16 (no ORM)
- **Android APK** via Capacitor 9 (`android/`, `capacitor.config.ts`)
- **Features:** live GPS run tracking (Sprint 4), historical run maps (Sprint 5), staff voucher QR scanner (Sprint 4), reward catalog with photos, My Rewards wallet
- **Sessions:** `rr_session` httpOnly cookie storing only sha256(token) in the DB; no JWT
- **Production API:** `https://running-for-earning.onrender.com` (used by the web build and the APK)

::: notes
Sources: CLAUDE.md; package.json ("node": ">=22", @capacitor/* ^9); node_modules react 18.3.1 / vite 5.4.21; docker-compose.yml (postgres:16-alpine); handoff.md Epics E9 (live GPS), E11 (QR scanner), E12 (historical maps), R1.4/R1.5 (session cookie); src/client/api.ts:13 and .env.mobile (Render URL).
:::

---

# The Core Database

- **7 tables:** users, sessions, login_attempts, point_ledger, runs, reward_items, redemptions
- **Append-only ledger:** balance is always `SUM(delta)` and is never cached
- **Atomic redemption:** one transaction that locks `users` and `reward_items` `FOR UPDATE`, plus an idempotency key (body `idempotency_key` or `Idempotency-Key` header)
- **Anti-cheat in the database:** `CHECK (distance_km * 144 <= duration_seconds)`, meaning average speed ≤ 25 km/h

::: notes
Sources: src/server/schema.sql (7 CREATE TABLE statements; runs_speed_chk at line 101); src/server/ledger.ts:3,18 (SUM(delta)); src/server/rewards.ts:4-5,154-186,272 (transaction order, FOR UPDATE, idempotency key); project-docs/erd.md.
:::

---

# The Star Schema (`dw`)

- **Fact table:** `dw.fact_points`
- **Dimensions:** `dw.dim_date`, `dw.dim_user`
- **Audit table:** `dw.etl_runs`
- **Nightly points ETL:** `npm run etl` (`scripts/etl.ts` CLI; logic in `src/server/etl.ts`)
- **Idempotent re-runs:** loads use `INSERT … ON CONFLICT` (4 upserts)

::: notes
Sources: src/server/dw-schema.sql (4 CREATE TABLE statements); scripts/etl.ts:2; src/server/etl.ts (4 ON CONFLICT clauses); handoff.md Epic E8 (Sprint 3).
:::

---

# The Medallion Lakehouse

- **Change capture:** Debezium reads Postgres changes into Kafka (KRaft mode: `broker,controller`, no ZooKeeper)
- **Bronze:** a Kafka Connect S3 sink (Aiven) writes raw JSON to MinIO
- **Silver:** PySpark Structured Streaming builds 5 Iceberg tables (users, runs, point_ledger, redemptions, reward_items)
- **Gold:** a PySpark batch job builds 5 tables (daily_points, top_users, top_rewards, redemption_funnel, expiring_soon), served by **Dremio** and shown in **Superset**
- **Latency:** the plan's demo target is ≤ ~5 min from an app change to the dashboard. No end-to-end latency has been measured yet.

::: notes
Sources: docker-compose.pipeline.yml (KAFKA_PROCESS_ROLES at line 58, AivenKafkaConnectS3SinkConnector at line 192); scripts/pipeline.py (silver topic and table map); scripts/gold_aggregates.py; docker-compose.dashboard.yml; project-docs/Big_Data_Pipeline_Plan.md:124 (latency target). No measured latency is recorded in handoff.md or project-docs.
:::

---

# Privacy by Design in Silver

- **users:** drops email, display_name, password_hash (also excluded at the connector), weight_kg and height_cm; date_of_birth is kept only as birth_year
- **redemptions:** drops voucher_code (a bearer secret), address_name, address_street and address_postal_code
- **Kept for analytics:** address_city and address_country (coarse location only)

::: notes
Source: scripts/pipeline.py, TableSpec.dropped maps (lines ~109-124 and 157-159).
:::

---

# Verified Numbers

- **Component tests:** 204 / 204 passing (12 files, green on 3 consecutive runs)
- **Integration tests:** 198 / 198 passing (12 files, 3 of 3 runs) against real Postgres
- **Gold checks:** 12 / 12 PASS (`verify_gold.py`, gold as_of 2026-12-16 22:53:33 UTC)
- **daily_points:** earned 700 (welcome bonus 500 + run credit 200) · redeemed 200 · net 500
- **Gold row counts:** redemption_funnel 1 (Coffee Voucher, Active) · top_rewards 12 · top_users 1 · expiring_soon 3 users, 0 points expiring within 90 days (next expiry 2027-12-16)

::: notes
Sources: handoff.md:4065-4066 and 4198 (Sprint 5 QA sign-off 2026-12-10: 204/204, 198/198); project-docs/verify_gold_output.txt (run of scripts/verify_gold.py, 2026-12-16).
These are live development numbers and they change as the data does: an earlier run the same day showed earned 450 / net 250 before a third user signed up.
expiring_soon has 3 rows (one per user with points), not 0. What is 0 is the number of points expiring within 30, 60 and 90 days.
:::

---

# The Agent Workflow

- **Strict pipeline:** BA → UX → Dev → QA, with one agent definition each in `.claude/agents/` (plus MOBILE)
- **5 sprints:** auth, ledger and redemption → runs and anti-cheat → reward images and star-schema ETL → live GPS, photos and QR scanner → historical maps
- **Shared contract:** `.agents/work/handoff.md` holds specs, acceptance criteria, UX/Dev notes and QA results
- **Sign-off:** QA records PASS/FAIL per acceptance criterion; the PO signs off each sprint

::: notes
Sources: CLAUDE.md (Workflow); .claude/agents/{BA,UX,DEV,QA,MOBILE}.md; handoff.md sprint headings (Sprints 1-5) and sign-off lines.
Token usage (~189.4M from ccusage) is NOT included: no ccusage report or token figure exists in project-docs or anywhere in the repo.
:::

---

# This Branch vs `main`

- **Only on this branch:** `runs` table and anti-cheat CHECK · `dw` star schema and ETL · Android APK · voucher QR scanner · historical maps · Kafka/Iceberg lakehouse with Dremio
- **Also on this branch:** silver drops PII (see the privacy slide)
- **Only on `main`:** Pipeline Performance dashboard (`analytics/superset/provision-perf-dashboard.sh`) · C4 architecture doc (`project-docs/analytics-c4-architecture.html`)
- **Note:** `main` has its own Superset setup under `analytics/superset/`, and the two branches share no git history (no merge base)

::: notes
Sources: `git ls-tree origin/main` (commit e8df604) compared with this branch: main has no android/, no runs table in schema.sql, no dw-schema.sql/etl.ts/RunRouteMap/Scanner files, and only 2 lakehouse-related paths. `git diff origin/main...HEAD` reports "no merge base".
:::

---

# Future Work

- **Done:** Dremio + Superset "Rewards Economy" dashboard (7 charts on 5 gold datasets)
- **Next:** port the Pipeline Performance dashboard from `main`
- **Next:** port or write the C4 architecture doc for this branch's lakehouse
- **Next:** cloud deployment of the analytics stack (only the app API is on Render today)
- **Next:** measure end-to-end pipeline latency against the ≤ 5 min target

::: notes
Sources: scripts/superset_bootstrap_dashboard.py (dashboard definition); origin/main file list; Big_Data_Pipeline_Plan.md:124,172.
:::

---

# Live Demo URLs

- **App API (Render):** https://running-for-earning.onrender.com
- **Superset dashboard:** https://legendary-space-halibut-r95j4w794p2xrwv-8088.app.github.dev/superset/dashboard/rewards-economy/
- **Dremio:** https://legendary-space-halibut-r95j4w794p2xrwv-9047.app.github.dev
- **MinIO console:** https://legendary-space-halibut-r95j4w794p2xrwv-9001.app.github.dev
- **Web app (Codespace):** https://legendary-space-halibut-r95j4w794p2xrwv-8080.app.github.dev

::: notes
The Codespace URLs are private by default: they need a GitHub login, and the Codespace must be running. Set a port to Public in the Ports tab for an audience.
The Render URL is the API backend: / returns 404, and /api/rewards/catalog returns 401 without a session (checked 2026-12-16).
:::
