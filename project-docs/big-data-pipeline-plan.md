# Big Data Pipeline Plan — Running for Earning Analytics

**Status:** Draft for review · **Stack decision:** Local Docker Compose · Kafka/Debezium → MinIO → PySpark Structured Streaming → Apache Iceberg → Dremio → Apache Superset

---

## 1. Goal & Scope

Build an offline analytics layer for the Running-for-Earning reward app that streams changes out of the operational PostgreSQL database (`running_rewards`) through a CDC pipeline into a lakehouse, without adding load or risk to the OLTP app, and exposes aggregated insights on a BI dashboard.

**In scope**
- CDC capture from PostgreSQL via Debezium (Kafka Connect)
- Raw landing (bronze) in MinIO via a Kafka Connect S3 sink
- Cleaning/conforming (silver) and business aggregates (gold) with PySpark Structured Streaming, written as Apache Iceberg tables
- SQL federation/acceleration via Dremio; dashboards via Apache Superset

**Out of scope (for now)**
- Production/cloud deployment (MSK, S3, EMR…), Kubernetes, multi-node Kafka/Spark clusters
- Serving analytics back into the app (recommendations etc.) — read-only analytics first

## 2. Current state (verified in repo)

- PostgreSQL 16, service `db` in `.devcontainer/docker-compose.yml`, DB `running_rewards`, exposed on host port `54329`.
- Relevant tables (`src/server/schema.sql`):

| Table | Role in analytics | CDC value |
|---|---|---|
| `point_ledger` | Append-only event log (earn / redeem / expiry_adjustment) with `delta`, `reason`, `expires_at` | **High — the core event stream** |
| `redemptions` | Redemption + voucher lifecycle (`used_at`, cost, fulfillment, address) | **High — funnel/behavior analytics** |
| `users` | Dimension (profile, goals) | Medium — initial snapshot + slow changes |
| `reward_items` | Dimension (catalog, cost, stock) | Medium |
| `sessions`, `login_attempts` | Auth/security noise, PII-adjacent | **Exclude** from CDC |

## 3. Target architecture

```
+------------------------+
| PostgreSQL (running_   |  logical WAL + replication slot
| rewards, existing db)  |
+-----------+------------+
            v
+------------------------+     +------------------------------+
| Debezium (Kafka Connect|---->| Kafka (KRaft, single broker) |
| PostgreSQL connector)  |     | rewards.public.<table> topics|
+------------------------+     +--------------+---------------+
                                              v
                              +------------------------------+
                              | Kafka Connect S3 Sink        |
                              | (bronze: raw JSON, partition |
                              |  by topic/date)              |
                              +--------------+---------------+
                                              v
        +-------------------------------------------------------------------+
        | MinIO (S3 API) — buckets: lake-bronze / lake-silver /             |
        | lake-gold / spark-checkpoints / iceberg catalog metadata          |
        +--------------+----------------------------------------------------+
                       v
        +------------------------------+      +-----------------------+
        | PySpark Structured Streaming |----->| Dremio (queries       |
        | bronze -> silver/gold Iceberg|      | Iceberg on MinIO,     |
        +------------------------------+      | reflections)          |
                                              +-----------+-----------+
                                                          v
                                              +-----------------------+
                                              | Apache Superset       |
                                              | (dashboards)          |
                                              +-----------------------+
```

**Flow rationale:** Spark reads from **MinIO bronze files**, not directly from Kafka. The S3 sink decouples capture from processing: bronze is an immutable, replayable raw archive; Spark streaming micro-batches over new files (`maxFilesPerTrigger`) into Iceberg.

## 4. Technology choices (ADRs to formalize)

| # | Decision | Choice | Why |
|---|---|---|---|
| ADR-1 | CDC mechanism | Debezium 2.x PostgreSQL connector | Standard logical-decoding CDC; supports initial snapshot + streaming; no triggers on OLTP DB |
| ADR-2 | Bronze format | Raw Debezium JSON envelope (op/before/after/source/ts_ms), partitioned `topic/dt/` | Immutable, replayable, schema-agnostic; Silver is where structure is applied |
| ADR-3 | Table format | Apache Iceberg (Spark writes, Dremio reads) | Native Dremio integration, ACID, schema evolution, time travel |
| ADR-4 | Iceberg catalog | JDBC catalog backed by a dedicated Postgres DB in the analytics compose (simple, local) | Minimal moving parts; Nessie/Polaris REST catalogs are an upgrade path |
| ADR-5 | Streaming consumer | PySpark Structured Streaming, file source on bronze, `forEachBatch` merge/upsert into Iceberg | Handles CDC semantics (insert/update/delete tombstones) cleanly |
| ADR-6 | BI | Superset with `sqlalchemy-dremio` driver (custom Superset image) | Native Dremio connector, free, dashboard-oriented |
| ADR-7 | Deployment | Separate `docker-compose.analytics.yml` (standalone file, optional compose profile) so the dev/devcontainer stack stays untouched | Analytics stack ≈ 8–10 GB RAM; don't force it on every dev start |

Suggested images/versions: Kafka 3.7+ KRaft (e.g. `bitnami/kafka` or `confluentinc/cp-kafka`), `debezium/connect:2.x`, `minio/minio` + `minio/mc`, `apache/spark:3.5.x` (+ `iceberg-spark-runtime-3.5_2.12`, `hadoop-aws`/S3FileIO jars), `dremio/dremio-oss:latest`, `apache/superset:latest`.

## 5. Delivery phases (each becomes a Jira story)

### Phase 0 — Prereqs & PG CDC enablement (0.5 wk)
- Analytics compose file skeleton, shared network/volumes, `.env` for credentials
- PostgreSQL configured for logical replication: `wal_level=logical`, `max_replication_slots`, a dedicated `debezium` user with `REPLICATION` role; **only** `users`, `point_ledger`, `redemptions`, `reward_items` in the publication
- Memory budget documented (what to run simultaneously on a laptop)

### Phase 1 — CDC capture: Kafka + Debezium (1 wk)
- Kafka (KRaft) + Kafka Connect + Debezium connector up in compose
- Connector config: snapshot mode `initial`, table include list per above, `REPLICA IDENTITY FULL` on `users` (needed for UPDATE before-images)
- **Acceptance:** insert/update/delete on `point_ledger` in psql appears within seconds in `rewards.public.point_ledger` topic (kafka-console-consumer)

### Phase 2 — Bronze landing in MinIO (1 wk)
- MinIO + buckets (`lake-bronze`, `lake-silver`, `lake-gold`, `spark-checkpoints`), access keys, `mc` init job
- Kafka Connect S3 sink (JSON, `topics/rewards.public.*`, time-based partitioning `dt=YYYY-MM-DD`, flush interval small enough for demo latency)
- **Acceptance:** a DB change lands as a readable JSON object under `lake-bronze/rewards.public.point_ledger/dt=…/` within ~1 min

### Phase 3 — Silver Iceberg tables via PySpark (1.5 wk)
- Spark image with Iceberg runtime + S3 jars; JDBC Iceberg catalog against the catalog DB; checkpointing on MinIO
- Streaming job: read bronze JSON → flatten Debezium envelope (`op`, `ts_ms`, before/after) → dedupe by (pk, source_lsn/ts) → upsert into Iceberg silver tables `silver.users`, `silver.point_ledger`, `silver.redemptions`, `silver.reward_items` (`MERGE INTO` in `forEachBatch`)
- Handle deletes (Debezium `d` / tombstones) so current-state tables stay correct
- **Acceptance:** after a mixed sequence of inserts/updates/deletes, silver tables match the source DB (row-count + checksum comparison script)

### Phase 4 — Gold aggregates (1 wk)
- Iceberg gold tables, e.g.:
  - `gold.daily_points` — points earned/redeemed/expired per day (`point_ledger` by `reason`/`delta`)
  - `gold.redemption_funnel` — redemptions by item, fulfillment type, used/voucher-expiry status
  - `gold.expiring_soon` — points expiring in next 30/60/90 days per user
  - `gold.top_rewards` — most redeemed items, stock pressure
- **Acceptance:** gold tables refresh via the same streaming/batch job; spot-check aggregates against SQL on the source DB

### Phase 5 — Dremio (1 wk)
- Dremio OSS in compose; register MinIO S3 source + Iceberg catalog; define physical datasets over silver/gold; build 2–3 reflections for dashboard latency
- **Acceptance:** `SELECT * FROM gold.daily_points` runs in Dremio SQL runner with correct results

### Phase 6 — Superset dashboard (1 wk)
- Custom Superset image incl. `sqlalchemy-dremio`; Dremio connection; role/admin setup
- Dashboard "Rewards Economy": points earned vs redeemed vs expired over time, redemption funnel, top rewards, expiring-soon table
- **Acceptance:** end-to-end demo — make a change in the app (earn/redeem points), see it reflected in the dashboard within the demo latency target (≤ ~5 min)

### Phase 7 — Hardening & handoff (0.5 wk)
- Seed/demo data generator script (scripted users/ledger activity so dashboards look alive)
- Restart-resilience check (kill stack, restart, verify no duplicate/lost records; offsets + checkpoints)
- README/runbook: how to start, stop, reset the analytics stack; memory guidance
- Retention policy for bronze (e.g. delete partitions older than N days)

## 6. Service inventory & ports (analytics compose)

| Service | Image | Ports | Notes |
|---|---|---|---|
| kafka | Kafka KRaft | 9092 | single broker, replication factor 1 |
| kafka-connect | debezium/connect | 8083 | hosts Debezium source + S3 sink |
| minio | minio/minio | 9000/9001 | S3 API + console |
| spark | apache/spark 3.5 | 4040 (UI) | driver runs streaming job; master/worker optional for demo |
| dremio | dremio/dremio-oss | 9047 / 31010 | ~4 GB RAM |
| superset | apache/superset (custom) | 8088 | + dremio driver |
| catalog-db | postgres:16-alpine | internal | Iceberg JDBC catalog (+ optional Dremio metadata) |

## 7. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Full stack exceeds laptop RAM | Compose profile so analytics starts on demand; tune Dremio/Spark memory; document minimum ~10 GB free |
| Debezium initial snapshot on existing data + WAL growth | Dedicated replication user, monitor slot lag, table include list, snapshot in one batch |
| CDC deletes/tombstones mishandled in silver | Explicit `MERGE` + delete handling in `forEachBatch`; Phase 3 acceptance includes delete tests |
| Iceberg catalog/S3 consistency | JDBC catalog + S3FileIO; single writer discipline (one Spark job per table) |
| Superset ↔ Dremio driver friction | Custom Superset image built once in Phase 6, pinned deps |
| Demo data too sparse | Phase 7 data generator; can be pulled earlier if dashboards look empty |
| Schema evolution (app migrations add columns) | Iceberg schema evolution in silver; re-check connector after each app schema change |

## 8. Milestone summary

| Phase | Deliverable | Est. |
|---|---|---|
| 0 | Compose skeleton + PG logical replication | 0.5 wk |
| 1 | CDC → Kafka topics verified | 1 wk |
| 2 | Bronze JSON in MinIO verified | 1 wk |
| 3 | Silver Iceberg upsert/delete-correct | 1.5 wk |
| 4 | Gold aggregate tables | 1 wk |
| 5 | Dremio datasets + reflections | 1 wk |
| 6 | Superset dashboard (end-to-end demo) | 1 wk |
| 7 | Hardening, runbook, demo data | 0.5 wk |
| | **Total** | **~7.5 wk** |

## 9. Open questions

1. Demo latency target — is "within 5 minutes" acceptable, or tune for <1 min (smaller sink flush + trigger intervals)?
2. Historical reprocessing (rebuild gold from bronze)? If yes, keep bronze JSON forever (cheap in MinIO).
3. Analytics stack in this repo (`docker-compose.analytics.yml`) or a sibling repo? (Default: this repo, separate compose file.)
