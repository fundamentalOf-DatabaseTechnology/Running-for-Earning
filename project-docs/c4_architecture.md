# Running & Earning: C4 Architecture (branch `Chiranjeev-Sharma`)

Derived from the repository at commit `4de720c` plus the uncommitted dashboard files (`docker-compose.dashboard.yml`, `docker/superset/`, `scripts/dremio_publish_gold.sh`, `scripts/superset_bootstrap_dashboard.py`). Anything not confirmed in code is marked **Assumption**.

## How to read this

The C4 model zooms in step by step:
- **Level 1, Context:** who uses the system and which outside systems it depends on.
- **Level 2, Container:** each separately running process or data store (a compose service, the APK, a Render service) and the protocols between them.
- **Level 3, Component:** the inside of the two containers that hold most of the logic, the Express API and the PySpark job.

Each level expands one box from the level above. "Running & Earning" in Level 1 becomes the containers in Level 2, and "Express API" and "PySpark" in Level 2 become the components in Level 3. Level 4 (Code) is skipped. For the table-level view see [`erd.md`](erd.md).

---

## 1. Context (C4 Level 1)

```mermaid
C4Context
  title System Context: Running & Earning

  Person(runner, "Runner", "Uses the web app or the Android APK: logs or live-tracks runs, earns points, redeems rewards, shows voucher QR codes")
  Person(staff, "Staff / Admin", "Same app, admin flag on the account: scans a runner's voucher QR to mark it used, uploads reward images")
  Person(analyst, "Analyst", "Reads the Rewards Economy dashboard")

  System(rr, "Running & Earning", "Runs, points ledger, reward catalog, redemptions and vouchers, plus a CDC lakehouse and dashboards")

  System_Ext(osm, "OpenStreetMap tiles", "tile.openstreetmap.org, map background for live and historical run maps")
  System_Ext(unsplash, "Unsplash", "Hotlinked product photos for the 12 seeded rewards")
  System_Ext(s3, "S3-compatible object storage", "Reward image uploads (S3_* env vars)")
  System_Ext(render, "Render", "Hosts the app: API, nginx client and managed Postgres 16")
  System_Ext(codespaces, "GitHub Codespaces", "Runs the local Docker analytics stack")

  Rel(runner, rr, "Uses", "HTTPS")
  Rel(staff, rr, "Validates vouchers, uploads images", "HTTPS")
  Rel(analyst, rr, "Views dashboards", "HTTPS")
  Rel(rr, osm, "Map tiles loaded by the browser or WebView", "HTTPS")
  Rel(rr, unsplash, "Image URLs loaded by the browser", "HTTPS")
  Rel(rr, s3, "PutObject", "AWS SDK v3")
  Rel(rr, render, "Deployed on", "render.yaml")
  Rel(rr, codespaces, "Analytics stack runs in", "docker compose")
```

| Element | Evidence |
|---|---|
| Runner, web and Android | `src/client/views/*`, `capacitor.config.ts`, `android/` |
| Staff/Admin is the same `users` row with the admin flag | `staff.ts` calls `requireAdminWith('Only staff can validate vouchers.')`; `admin.ts` calls `requireAdmin` |
| OSM, Unsplash | `components/constants.ts` `MAP_TILES`; `seed.ts` (`images.unsplash.com`) |
| Render | `render.yaml`: services `server` and `client`, database `db` (Postgres 16) |
| S3 storage | `src/server/storage.ts`, the only module that imports `@aws-sdk/*` |

**Assumptions:**
- **Partner Shop is not modelled as a separate actor.** Handoff S4-Q-1 chose option B, "staff scan another user's voucher", and Doc §13 says "voucher validation at a partner is out of scope". Shop staff who validate vouchers are the **Staff/Admin** actor.
- **The image-upload bucket provider isn't pinned in the repo:** `S3_BUCKET` is `sync: false` in `render.yaml`.
- **The analyst/dashboard user** is implied by Superset; no app role exists for it.

---

## 2. Container (C4 Level 2)

```mermaid
C4Container
  title Containers: Running & Earning (app + analytics)

  Person(runner, "Runner / Staff")
  Person(analyst, "Analyst")
  System_Ext(osm, "OpenStreetMap tiles")
  System_Ext(s3, "S3-compatible storage", "reward images")

  System_Boundary(app, "Operational app (docker-compose.yml, Render)") {
    Container(spa, "React SPA", "React 18 + Vite, served by nginx", "client.Dockerfile, docker/nginx.conf: proxies /api/ to Express")
    Container(apk, "Android APK", "Capacitor 9 WebView", "Same SPA bundle (webDir dist/client), Geolocation plugin, calls the Render API")
    Container(api, "Express API", "Node >= 22, Express", "server.Dockerfile, /api/* routers")
    ContainerDb(db, "PostgreSQL 16", "postgres:16-alpine", "7 OLTP tables + dw star schema; logical replication publication rr_debezium_pub")
  }

  System_Boundary(lake, "Lakehouse (docker-compose.pipeline.yml)") {
    Container(connect, "Debezium Connect", "Kafka Connect 3.0 + Aiven S3 sink", "Source: pgoutput CDC of 5 tables. Sink: bronze JSON")
    Container(kafka, "Kafka", "apache/kafka 3.9, KRaft", "Topics rr.public.<table>")
    ContainerDb(minio, "MinIO", "S3 API", "Buckets lake-bronze, lake-silver, lake-gold, spark-checkpoints")
    Container(spark, "PySpark", "Spark 3.5.10 + Iceberg 1.12", "pipeline.py: silver streaming. gold_aggregates.py: gold batch")
    ContainerDb(catalog, "Iceberg catalog DB", "Postgres 16 (catalog-db)", "Iceberg JdbcCatalog 'lake'")
    ContainerDb(azurite, "Azurite", "Azure Blob emulator 3.33", "Started by compose, no consumer in repo (legacy)")
  }

  System_Boundary(bi, "Dashboards (docker-compose.dashboard.yml)") {
    Container(dremio, "Dremio OSS", "SQL engine", "Source 'minio' reads gold Iceberg tables")
    Container(superset, "Superset 6.1", "sqlalchemy-dremio (forked)", "Rewards Economy dashboard, 7 charts")
  }

  Rel(runner, spa, "Uses", "HTTPS")
  Rel(runner, apk, "Uses", "Android")
  Rel(spa, api, "/api/*, rr_session cookie", "HTTPS via nginx proxy")
  Rel(apk, api, "/api/* to onrender.com", "HTTPS, CORS")
  Rel(spa, osm, "Tiles", "HTTPS")
  Rel(apk, osm, "Tiles", "HTTPS")
  Rel(api, db, "SQL, transactions with FOR UPDATE", "pg")
  Rel(api, s3, "Image PutObject", "AWS SDK")
  Rel(connect, db, "Logical replication", "pgoutput")
  Rel(connect, kafka, "CDC events", "Kafka protocol")
  Rel(kafka, connect, "S3 sink consumes rr.public.*", "Kafka protocol")
  Rel(connect, minio, "Bronze raw JSON", "S3")
  Rel(spark, kafka, "Silver streaming reads topics", "Kafka protocol")
  Rel(spark, minio, "Silver and gold Iceberg data", "S3A")
  Rel(spark, catalog, "Table metadata", "JDBC")
  Rel(dremio, minio, "Reads gold Iceberg tables", "S3")
  Rel(superset, dremio, "SQL", "Arrow Flight :32010")
  Rel(analyst, superset, "Dashboards", "HTTPS :8088")
```

**Data flow:** React or APK → Express → PostgreSQL → Debezium → Kafka, and from Kafka two separate branches:
- **Bronze:** Kafka → Aiven S3 sink → MinIO `lake-bronze` (raw JSON archive).
- **Silver and Gold:** Kafka → PySpark Structured Streaming → Iceberg **silver** (5 tables) → PySpark batch → Iceberg **gold** (5 tables) → Dremio → Superset.

**Differences from the requested flow:**
- **Silver reads Kafka directly, not Bronze** (`scripts/pipeline.py` docstring). Bronze is a parallel raw archive.
- **The Android APK uses the Render API**, not the local stack (`src/client/api.ts:13`).
- **`sessions` and `login_attempts` are not captured.** Debezium's `table.include.list` covers only users, point_ledger, runs, reward_items and redemptions.

**Assumptions:**
- **Gold has no scheduler in the repo.** It is run by hand or by an external loop (`docker compose … run --rm spark python3 /opt/rr/scripts/gold_aggregates.py`), followed by `dremio_publish_gold.sh` and Dremio `REFRESH METADATA`.
- **Azurite is "legacy":** it is started by the compose file, but no code in the repo reads or writes it.

---

## 3. Component (C4 Level 3)

### 3a. Express API

```mermaid
C4Component
  title Components: Express API (src/server)

  Container(spa, "React SPA / APK")
  ContainerDb(db, "PostgreSQL 16")
  System_Ext(s3, "S3-compatible storage")

  Container_Boundary(api, "Express API") {
    Component(app, "app.ts", "Express", "CORS allow-list, 256 kb JSON for /api/runs and 32 kb elsewhere, mounts routers, serves dist/client in production")
    Component(auth, "auth.ts", "Router /api/auth", "register, login, logout, me; scrypt hashes; rr_session = sha256(token) in DB; 24 h sliding expiry; lockout after 5 failures for 15 min; requireSession")
    Component(onb, "onboarding.ts", "Router /api/onboarding", "+250 welcome bonus, once")
    Component(profile, "profile.ts", "Router /api/profile", "GET dashboard + full ledger, PATCH profile")
    Component(rewards, "rewards.ts", "Router /api/rewards", "catalog, items, redeem (atomic, Idempotency-Key), wallet, vouchers, mark used")
    Component(runs, "runs.ts", "Router /api/runs", "log run with optional GPS route; 25 km/h gate; +20 points/km run_credit")
    Component(staff, "staff.ts", "Router /api/staff", "POST vouchers/redeem: admin-only, idempotent, rate-limited on 404s")
    Component(admin, "admin.ts", "Router /api/admin", "POST rewards/items/:id/image: multer, magic-byte sniff")
    Component(ledger, "ledger.ts", "Module", "Append-only INSERTs; balance = SUM(delta); lockUser FOR UPDATE; expiry pass")
    Component(storage, "storage.ts", "Module", "Only importer of @aws-sdk; null when S3_* is incomplete, then 503")
    Component(valid, "validation.ts", "Module", "Server-side validators (authoritative)")
    Component(etl, "etl.ts", "Module + CLI scripts/etl.ts", "Nightly OLTP to dw star schema; advisory lock; REPEATABLE READ; ON CONFLICT")
    Component(dbm, "db.ts / errors.ts / env.ts", "Infrastructure", "pg pool and transactions, type parsers, error envelope, .env")
  }

  Rel(spa, app, "HTTPS /api/*")
  Rel(app, auth, "mount")
  Rel(app, rewards, "mount")
  Rel(app, runs, "mount")
  Rel(app, staff, "mount")
  Rel(app, admin, "mount")
  Rel(app, onb, "mount")
  Rel(app, profile, "mount")
  Rel(rewards, ledger, "debit inside the redemption transaction")
  Rel(runs, ledger, "credit inside the run transaction")
  Rel(onb, ledger, "welcome bonus")
  Rel(rewards, valid, "uses")
  Rel(runs, valid, "uses")
  Rel(admin, storage, "putObject")
  Rel(storage, s3, "AWS SDK v3")
  Rel(dbm, db, "pg")
  Rel(etl, db, "dw.fact_points, dim_date, dim_user, etl_runs")
```

**Assumptions:**
- **Not every arrow is drawn.** Every router also uses `db.ts`, `errors.ts` and `requireSession` from `auth.ts`.
- **`staff.ts` reuses `readIdempotencyKey`** from `rewards.ts`, per the `staff.ts` header.
- **The "nightly" schedule is external to the repo.** `etl.ts` is a CLI (`npm run etl`), and the repo has no cron entry for it.

### 3b. PySpark lakehouse

```mermaid
C4Component
  title Components: Lakehouse jobs (scripts/)

  Container(kafka, "Kafka", "rr.public.* topics")
  ContainerDb(minio, "MinIO")
  ContainerDb(catalog, "catalog-db")
  Container(dremio, "Dremio")

  Container_Boundary(spark, "PySpark container (scripts/spark.Dockerfile)") {
    Component(lh, "lakehouse.py", "Shared config", "build_spark(): Iceberg JdbcCatalog 'lake', S3A to MinIO, warehouse paths")
    Component(pipe, "pipeline.py", "Structured Streaming", "5 queries, one per table: users, runs, point_ledger, redemptions, reward_items; drops PII")
    Component(gold, "gold_aggregates.py", "Batch", "Rebuilds daily_points, top_users, top_rewards, redemption_funnel, expiring_soon")
    Component(verify, "verify_gold.py", "Batch check", "12 consistency checks of gold against silver")
  }
  Component(pub, "dremio_publish_gold.sh", "Host script", "Copies current metadata to vN.metadata.json and writes version-hint.text so Dremio can read gold")

  Rel(pipe, lh, "build_spark")
  Rel(gold, lh, "build_spark")
  Rel(verify, lh, "build_spark")
  Rel(pipe, kafka, "readStream")
  Rel(pipe, minio, "silver.* Iceberg")
  Rel(gold, minio, "reads silver, writes gold.*")
  Rel(lh, catalog, "JDBC catalog")
  Rel(pub, catalog, "reads metadata_location")
  Rel(pub, minio, "mc cp")
  Rel(dremio, minio, "reads gold")
```

**PII dropped in Silver** (`pipeline.py` `TableSpec.dropped`):
- **users:** email, display_name, password_hash (also excluded at the connector), weight_kg, height_cm; date_of_birth is reduced to birth_year.
- **redemptions:** voucher_code, address_name, address_street, address_postal_code. address_city and address_country are kept as coarse location.

---

## 4. Differences from `main`

`main` (commit `e8df604`) and this branch share **no merge base**, so this is a comparison of file trees, not a diff.

**Only on this branch:**
- `runs` table with the anti-cheat `CHECK (distance_km * 144 <= duration_seconds)`.
- Nightly star schema `dw.fact_points`, `dw.dim_date`, `dw.dim_user`, `dw.etl_runs` (`dw-schema.sql`, `etl.ts`).
- Android APK (`android/`, Capacitor).
- Staff voucher QR scanner (`StaffVoucherScanner.tsx`, `/api/staff`).
- Live GPS runs and historical run maps (`LiveRun/`, `Runs/RunRouteMap`).
- Kafka → Iceberg lakehouse with Dremio, and PII dropped in Silver (see 3b).

**Only on `main`:**
- Pipeline Performance dashboard (`analytics/superset/provision-perf-dashboard.sh`).
- C4 architecture page in HTML (`project-docs/analytics-c4-architecture.html`).
- Its own Superset setup under `analytics/`.

This branch documents C4 here in Markdown instead.

---

## 5. Verified against

**Compose and deploy:**
- `docker-compose.yml`: db, server, client.
- `docker-compose.pipeline.yml`: kafka (KRaft); debezium with debezium-init (pgoutput, `table.include.list`, `topic.prefix rr`) and bronze-sink-init (Aiven S3 sink to `lake-bronze`); azurite; minio with minio-ready and minio-init; catalog-db; spark.
- `docker-compose.dashboard.yml`, `docker/superset/Dockerfile`.
- `render.yaml`, `server.Dockerfile`, `client.Dockerfile`, `docker/nginx.conf`, `capacitor.config.ts`, `package.json`.

**Server (`src/server/`):**
- `app.ts`: router mounts, CORS, body limits, static client.
- `auth.ts`, `ledger.ts`, `rewards.ts`, `runs.ts`, `staff.ts`, `admin.ts`, `storage.ts`, `etl.ts`, `validation.ts`, `onboarding.ts`, `profile.ts`: module headers and routes.
- `schema.sql`, `dw-schema.sql`, `seed.ts`.

**Client (`src/client/`):**
- `api.ts`.
- `liveRunTrack.ts`.
- `views/`: AuthView, CatalogView, DashboardView, LiveRunContainer, LogRunContainer, OnboardingView, RunDetailContainer, StaffVoucherScanner, WalletView.
- `components/constants.ts`.

**Lakehouse:**
- `scripts/pipeline.py`, `gold_aggregates.py`, `lakehouse.py`, `verify_gold.py`, `dremio_publish_gold.sh`.
- `scripts/spark.Dockerfile`, `scripts/connect.Dockerfile`, `scripts/superset_bootstrap_dashboard.py`.

**Docs:**
- `project-docs/Big_Data_Pipeline_Plan.md`, `project-docs/erd.md`.
- `.agents/work/handoff.md`: Sprints 1–5, S4-Q-1 (staff validation, option B).

**Commits:**
- This branch: `4de720c`, plus `1d13f23` (Bronze sink) and `6bb91a9` / `53c8538` (Silver, Gold, MinIO, Iceberg).
- `main` compared at `e8df604`.
