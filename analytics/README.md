# Analytics stack (big-data pipeline, epic KAN-9)

Everything in this directory is behind the compose profile `analytics` in
`docker-compose.yml`, so the dev/devcontainer stack is unaffected. Memory
budget and phase overview: `project-docs/big-data-pipeline-plan.md`.

## Quick reference — start / stop / reset (consolidated runbook, KAN-17)

The full walkthrough lives in the phase sections below; this is the
copy-pasteable sequence (run everything from the repo root).

**Start from scratch (fresh clone, no prior state):**

    cp analytics/.env.example analytics/.env
    # edit DEBEZIUM_PASSWORD etc. if needed (never commit .env)
    ./scripts/dev-up.sh                     # app db up + seeded + replication SQL
    ./analytics/connect/download-s3-sink-plugin.sh     # one-time: S3 sink plugin
    ./analytics/spark/download-spark-jars.sh           # one-time: Iceberg/s3a/JDBC jars
    docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
      --profile analytics up -d             # full analytics stack
    ./analytics/connect/register-connector.sh          # Debezium source (idempotent)
    ./analytics/connect/register-s3-sink.sh            # S3 sink (idempotent)
    # wait until both connectors show RUNNING:
    curl -s localhost:8083/connectors/rewards-cdc/status
    curl -s localhost:8083/connectors/rewards-s3-sink/status
    ./analytics/dremio/provision.sh          # admin + S3 sources + reflections
    # ONE-TIME manual step (cannot be scripted): in the Dremio UI
    # (http://localhost:${DREMIO_UI_HOST_PORT:-9047}) format the 8 silver/gold
    # folders as Iceberg (see Phase 5 step 3), then:
    ./analytics/dremio/provision.sh          # creates the reflections
    ./analytics/superset/provision.sh        # datasets + "Rewards Economy" dashboard
    ./analytics/demo/generate-demo-data.sh   # demo activity (KAN-17, below)
    # open http://localhost:${SUPERSET_HOST_PORT:-8088} — the dashboard renders

**Stop (clean, state kept):**

    docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
      --profile analytics down
    # `down` removes the containers but NOT the named volumes — kafka offsets,
    # MinIO lake/checkpoints, Dremio/Superset state all survive; the next `up`
    # resumes exactly where things stopped (see the restart-resilience check).

**Reset from scratch (explicit, destructive — never a side effect of `up`):**

    docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
      --profile analytics down -v           # wipes ALL analytics + lake state
    # then re-run the full "start from scratch" sequence above (including the
    # one-time plugin/jar downloads, the Dremio UI format step and provisioning).

## Memory budget (KAN-17 AC-6)

Per-service container memory budgets (docker-compose.yml defaults):

| Service       | Budget  | Notes                                            |
|---------------|---------|--------------------------------------------------|
| kafka         | ~1 GB   | KRaft single broker                              |
| kafka-connect | ~1.5 GB | Debezium source + S3 sink plugins                |
| kafka-ui      | ~0.5 GB | optional browse UI                               |
| minio         | ~0.5 GB | lake buckets + Spark checkpoints                 |
| spark         | ~2.4 GB | TWO JVMs: silver (`SPARK_DRIVER_MEMORY`, 1.2 GB) + gold (`SPARK_GOLD_DRIVER_MEMORY`, 1.2 GB) |
| dremio        | ~4 GB   | `-Xmx2g` heap + off-heap                         |
| superset      | ~2 GB   | gunicorn workers                                 |
| catalog-db    | ~0.5 GB | Iceberg JDBC catalog                             |

**Minimum free RAM for the full stack: ~10 GB.** Safe subsets on smaller
machines: kafka + kafka-connect + minio + spark (~5.5 GB, the pipeline core);
dremio alone (~4 GB); superset alone (~2 GB). Avoid dremio + spark + superset
simultaneously (~8.5 GB just for those three). The tuning knobs that already
exist: `SPARK_DRIVER_MEMORY`, `SPARK_GOLD_DRIVER_MEMORY`,
`SPARK_TRIGGER_PROCESSING_TIME`, `GOLD_TRIGGER_PROCESSING_TIME`, and
per-service starts (`docker compose ... --profile analytics up -d kafka
kafka-connect minio spark`). Recommended laptop profile: 16 GB RAM (8 GB works
only with subsets and patience).

## Setup (once)

    cp analytics/.env.example analytics/.env
    # dev defaults are fine; DEBEZIUM_PASSWORD must match the db role
    # (dev default on existing volumes: `debezium`). NEVER commit .env.

Make sure the app DB is up and seeded (it publishes localhost:54329):

    ./scripts/dev-up.sh          # Ctrl+C to stop app servers after boot

## Phase 1 — CDC capture: Kafka + Debezium

1. Start Kafka + Kafka Connect (only those two — laptop-friendly):

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics up -d kafka kafka-connect
       # wait for health: `docker compose -f analytics/docker-compose.yml ps`

2. Register the Debezium source connector (idempotent — 409 = already there):

       ./analytics/connect/register-connector.sh

3. Verify the connector is RUNNING (AC-1):

       curl -s localhost:8083/connectors/rewards-cdc/status
       # connector + single task must both show "state":"RUNNING"
       # fallback: curl -s localhost:8083/connectors/rewards-cdc/topics

4. Initial snapshot (AC-2): with seeded rows in the four published tables,
   the connector emits READ events (`"op":"r"`) into `rewards.public.<table>`:

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         exec kafka kafka-console-consumer.sh \
         --bootstrap-server localhost:9092 --topic rewards.public.users --from-beginning

5. Streaming CDC (AC-3/AC-4): with a consumer running on
   `rewards.public.point_ledger`, make psql changes against the dev DB:

       docker compose -f .devcontainer/docker-compose.yml exec db \
         psql -U postgres -d running_rewards -c "..."
       # INSERT/UPDATE/DELETE appear as "op":"c"/"u"/"d" (+ tombstone) within
       # seconds. `users` UPDATEs carry a full `before` image
       # (REPLICA IDENTITY FULL — analytics/replication/ensure-replica-identity.sql,
       # applied automatically by scripts/dev-up.sh).

## Phase 2 — Bronze landing: MinIO + Kafka Connect S3 sink

Every change event on the four CDC topics lands as a JSON object in the
`lake-bronze` MinIO bucket, partitioned by day:
`lake-bronze/rewards.public.<table>/dt=YYYY-MM-DD/<file>.json` (the Debezium
envelope is written as-is, one record per line).

1. Bring up MinIO + the bucket bootstrap (plus Kafka + Connect if not running):

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics up -d kafka kafka-connect minio minio-init
       # minio-init is a one-shot job: creates the buckets lake-bronze,
       # lake-silver, lake-gold, spark-checkpoints (idempotent, safe to re-run)
       # MinIO console: http://localhost:9001 (MINIO_CONSOLE_HOST_PORT)

2. One-time: make the S3 sink plugin available (the debezium/connect image
   does NOT ship the Confluent S3 sink plugin), then recreate Connect:

       ./analytics/connect/download-s3-sink-plugin.sh
       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics up -d --force-recreate kafka-connect

   The plugin jars live in analytics/connect/plugins/ (gitignored). An empty
   dir is harmless — register-s3-sink.sh fails fast if the plugin is missing.

3. Register the sink (idempotent — 201 = created, 409 = identical config):

       ./analytics/connect/register-s3-sink.sh
       # resolves the MinIO credentials from analytics/.env (fails fast if
       # they are empty). Connector name: rewards-s3-sink.

4. Verify end-to-end (latency bound: rotate every 30 s + flush.size 3):

       docker compose -f .devcontainer/docker-compose.yml exec db \
         psql -U postgres -d running_rewards -c \
         "INSERT INTO point_ledger (user_id, delta, reason)
            SELECT id, 1, 'bronze_test_kan12' FROM users LIMIT 1
            RETURNING id;"
       # within 60 s an object appears under
       # lake-bronze/rewards.public.point_ledger/dt=<UTC-date>/ whose
       # content has "op":"c" and after.reason = bronze_test_kan12

   List/read the objects with mc (one-off container, reuses the minio-init
   credentials from the compose environment):

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics run --rm --entrypoint /bin/sh minio-init \
         -c 'mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD"
             && mc ls --recursive local/lake-bronze
             && mc find local/lake-bronze --name "*.json" --print | tail'

   DELETEs land as "op":"d" envelopes; the accompanying null-value tombstone
   is ignored by the sink (behavior.on.null.values=ignore) and does not fail
   the task. On first start the sink drains the Phase-1 snapshot backlog
   ("op":"r" events) — expected; use the reason marker to find your own test
   event. Clean up test rows afterwards (they are unreferenced).

## Phase 3 — Silver Iceberg tables: PySpark Structured Streaming (KAN-13)

Four independent streaming queries (one per CDC table: `users`,
`point_ledger`, `redemptions`, `reward_items`) read the bronze JSON landing
zone, dedupe per primary key keeping the greatest
`(source.ts_ms, source.lsn)` (bronze is partitioned by wallclock day, so
events for the same PK can arrive out of order), and `MERGE INTO` the Iceberg
tables `silver.users`, `silver.point_ledger`, `silver.redemptions`,
`silver.reward_items` — registered in the JDBC Iceberg catalog backed by
`catalog-db`, data under `s3a://lake-silver/`. Deletes (`"op":"d"`, keyed on
`before.id`) remove the row; snapshot READ events (`"op":"r"`) upsert
idempotently. Pinned end-to-end latency: psql commit → visible in silver
≤ 120 s (bronze ≤ 60 s + 30 s trigger + merge time).

Job source: `analytics/spark/silver_stream.py` (PySpark per plan ADR-5).
The spark container submits it on start; **bronze is read-only** and the job
is the **single silver writer** — run exactly one instance.

1. Prerequisites (Phases 1+2 live): kafka, kafka-connect healthy,
   `rewards-cdc` + `rewards-s3-sink` RUNNING, minio + minio-init done. The
   compose wiring also pulls up `catalog-db` (health-gated).

2. One-time: fetch the pinned jars (Iceberg 1.5.2 runtime, hadoop-aws 3.3.4 +
   matching aws-java-sdk-bundle 1.12.262, postgresql JDBC 42.7.3) into
   `analytics/spark/jars/` (gitignored — no jars in the repo):

       ./analytics/spark/download-spark-jars.sh

   `hadoop-aws` must match the Hadoop 3.3.4 client bundled in
   `apache/spark:3.5.1` — a mismatch is the classic s3a `NoSuchMethodError`.

3. Start the catalog DB and the spark job:

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics up -d catalog-db spark
       # catalog-db first (health-gated); spark submits
       # analytics/spark/silver_stream.py via spark-submit on container start.

   Credentials come from `analytics/.env` only: MinIO keys via
   `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` (mapped onto
   `spark.hadoop.fs.s3a.access.key`/`secret.key`), catalog via
   `CATALOG_DB_PASSWORD` (mapped onto
   `spark.sql.catalog.silver.jdbc.password`). No secrets on the
   spark-submit command line and none committed.

4. Verify silver (AC-5, AC-2):

       # registered Iceberg tables — exactly the 4 expected.
       # NOTE: spark-sql needs --jars (Iceberg/s3a/postgres classes are NOT on
       # the image classpath by default) and the JDBC catalog user/password
       # confs (same values the streaming job gets from its environment).
       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         exec spark /opt/spark/bin/spark-sql \
         --jars /opt/spark/extra-jars/iceberg-spark-runtime-3.5_2.12-1.5.2.jar,/opt/spark/extra-jars/hadoop-aws-3.3.4.jar,/opt/spark/extra-jars/aws-java-sdk-bundle-1.12.262.jar,/opt/spark/extra-jars/postgresql-42.7.3.jar \
         --conf spark.sql.catalog.silver=org.apache.iceberg.spark.SparkCatalog \
         --conf spark.sql.catalog.silver.catalog-impl=org.apache.iceberg.jdbc.JdbcCatalog \
         --conf spark.sql.catalog.silver.uri=jdbc:postgresql://catalog-db:5432/iceberg_catalog \
         --conf spark.sql.catalog.silver.jdbc.user=iceberg \
         --conf spark.sql.catalog.silver.jdbc.password="$CATALOG_DB_PASSWORD" \
         --conf spark.sql.catalog.silver.warehouse=s3a://lake-silver/ \
         --conf spark.hadoop.fs.s3a.endpoint=http://minio:9000 \
         --conf spark.hadoop.fs.s3a.access.key="$AWS_ACCESS_KEY_ID" \
         --conf spark.hadoop.fs.s3a.secret.key="$AWS_SECRET_ACCESS_KEY" \
         --conf spark.hadoop.fs.s3a.path.style.access=true \
         --conf spark.hadoop.fs.s3a.region=us-east-1 \
         -e "SHOW TABLES IN silver; SELECT COUNT(*) FROM silver.users"
       # (export CATALOG_DB_PASSWORD / AWS_* from analytics/.env first —
       #  `set -a; . analytics/.env; set +a` — never commit real values)
       # data physically in the lake + checkpoints
       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics run --rm --entrypoint /bin/sh minio-init \
         -c 'mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD"
             && mc ls --recursive local/lake-silver | head
             && mc ls --recursive local/spark-checkpoints/silver | head'

5. End-to-end CRUD round-trip (AC-1/AC-4, dedicated unreferenced rows — note
   `redemptions.ledger_id → point_ledger(id)` has no cascade, don't touch
   seeded data):

       docker compose -f .devcontainer/docker-compose.yml exec db \
         psql -U postgres -d running_rewards -c "..."
       # INSERT/UPDATE/DELETE test rows (e.g. reason='silver_test_kan13'),
       # then within 120 s re-query the silver tables; a deleted row must
       # disappear (bronze carries only the "d" envelope — the sink ignores
       # null-value tombstones; the job also skips them defensively).

6. Restart semantics (AC-3): each query has its own checkpoint at
   `s3a://spark-checkpoints/silver/<table>/` (independent queries — one
   failure never resets the others).

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics restart spark
       # driver log shows checkpoint restore (not a fresh read); after a
       # further mixed CRUD round, silver matches the source again — no
       # duplicates or losses.

   `spark-submit` runs in the foreground as the container command; if the
   job dies the container exits (stop-all on query failure), and a restart
   resumes losslessly from checkpoints.

Tuning (optional, defaults per the BA spec): `SPARK_TRIGGER_PROCESSING_TIME`
(default `30 seconds`), `SPARK_MAX_FILES_PER_TRIGGER` (default `2`),
`SPARK_DRIVER_MEMORY` (default `1200m` — ~1.5 GB budget). For a bounded
backfill run you may set `SPARK_TRIGGER_PROCESSING_TIME` low or submit with
`Trigger.AvailableNow()` manually (permitted for verification runs).

Offline unit test for the Debezium-value decoding + dedupe logic (no
MinIO/Iceberg/DB needed — fixtures mirror the observed wire format):

    docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
      --profile analytics exec spark env PYTHONPATH=/opt/spark/jobs \
      /opt/spark/bin/spark-submit --master 'local[1]' --driver-memory 512m \
      /opt/spark/jobs/test_silver_decoders.py
    # 21 checks: VariableScaleDecimal decode (incl. negatives), epoch-days
    # date, ISO timestamptz, (ts_ms, lsn) dedupe, delete-from-before-image,
    # null-tombstone skip. Exits non-zero on failure.

## Phase 4 — Gold aggregate Iceberg tables: periodic full-snapshot recompute (KAN-14)

A second PySpark job, `analytics/spark/gold_stream.py` (per plan ADR-5),
refreshes the four gold aggregate Iceberg tables in a NEW JDBC Iceberg
catalog named `gold` (same `catalog-db`, warehouse `s3a://lake-gold/`):

    gold.daily_points        - per UTC day: earned / redeemed / expired / net
                               points (from silver.point_ledger)
    gold.redemption_funnel   - (item, fulfillment, voucher-status) funnel:
                               'used' iff used_at IS NOT NULL, else 'expired'
                               iff created_at + voucher_valid_days < now()
                               (strict), else 'pending'
    gold.expiring_soon       - per user, CUMULATIVE 30/60/90-day windows:
                               points (SUM of positive deltas) with a future
                               expires_at inside the window + earliest date
    gold.top_rewards         - items ranked by redemption count (ties: item_id
                               ASC) with current stock and stock_pressure
                               ('out_of_stock' = 0, 'low' = 1-5, 'healthy' > 5)

Every table carries a `_refreshed_at TIMESTAMP` audit column (excluded from
all value comparisons). Only these 4 tables exist in `gold`.

Architecture (pinned): each refresh cycle (30 s, env-tunable via
`GOLD_TRIGGER_PROCESSING_TIME`) reads the FULL current `silver.point_ledger` /
`silver.redemptions` / `silver.reward_items` batch snapshots, recomputes all
four aggregates and atomically `INSERT OVERWRITE`s each unpartitioned gold
table — gold is a pure function of (silver, now()), so deletes/updates,
time-driven movements (voucher expiry, window rollover) and full rebuilds all
propagate by construction, and re-runs are idempotent (no duplicate rows).
The job is READ-ONLY toward silver/bronze and the single gold writer. It runs
in the same `spark` container as the silver job (second spark-submit); if
either job dies the container exits and a restart resumes both losslessly
from checkpoints (gold checkpoint: `s3a://spark-checkpoints/gold/refresh/`).
Pinned E2E latency: psql commit -> visible in gold <= 180 s.

1. Prerequisites (Phases 1-3 live): kafka/kafka-connect healthy, sink
   RUNNING, minio + minio-init done, silver populated (`SHOW TABLES IN
   silver` = 4 tables). The gold job creates the 4 gold tables empty on
   start and skips each cycle gracefully until silver exists — no manual
   DDL needed.

2. Start (same container as silver; nothing else changes):

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics up -d --force-recreate spark

   The compose command submits BOTH jobs with the same non-secret
   `--jars` / `--conf` flags (Iceberg extensions, both catalogs, s3a);
   credentials come from the container environment only
   (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`,
   `CATALOG_DB_PASSWORD`) — never argv, never committed.

3. Verify the gold catalog (note: BOTH catalogs need their --conf flags, and
   spark-sql needs --jars — the Iceberg/s3a/JDBC classes are NOT on the
   image classpath; export the env from analytics/.env first with
   `set -a; . analytics/.env; set +a`):

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         exec spark /opt/spark/bin/spark-sql \
         --jars /opt/spark/extra-jars/iceberg-spark-runtime-3.5_2.12-1.5.2.jar,/opt/spark/extra-jars/hadoop-aws-3.3.4.jar,/opt/spark/extra-jars/aws-java-sdk-bundle-1.12.262.jar,/opt/spark/extra-jars/postgresql-42.7.3.jar \
         --conf spark.sql.extensions=org.apache.iceberg.spark.extensions.IcebergSparkSessionExtensions \
         --conf spark.sql.catalog.silver=org.apache.iceberg.spark.SparkCatalog \
         --conf spark.sql.catalog.silver.catalog-impl=org.apache.iceberg.jdbc.JdbcCatalog \
         --conf spark.sql.catalog.silver.uri=jdbc:postgresql://catalog-db:5432/iceberg_catalog \
         --conf spark.sql.catalog.silver.warehouse=s3a://lake-silver/ \
         --conf spark.sql.catalog.gold=org.apache.iceberg.spark.SparkCatalog \
         --conf spark.sql.catalog.gold.catalog-impl=org.apache.iceberg.jdbc.JdbcCatalog \
         --conf spark.sql.catalog.gold.uri=jdbc:postgresql://catalog-db:5432/iceberg_catalog \
         --conf spark.sql.catalog.gold.warehouse=s3a://lake-gold/ \
         --conf spark.sql.catalog.gold.jdbc.user=iceberg \
         --conf spark.sql.catalog.gold.jdbc.password="$CATALOG_DB_PASSWORD" \
         --conf spark.hadoop.fs.s3a.endpoint=http://minio:9000 \
         --conf spark.hadoop.fs.s3a.access.key="$AWS_ACCESS_KEY_ID" \
         --conf spark.hadoop.fs.s3a.secret.key="$AWS_SECRET_ACCESS_KEY" \
         --conf spark.hadoop.fs.s3a.path.style.access=true \
         --conf spark.hadoop.fs.s3a.region=us-east-1 \
         -e "SHOW TABLES IN gold; SELECT * FROM gold.daily_points ORDER BY day"

   Data physically under `lake-gold/` + the gold checkpoint:

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics run --rm --entrypoint /bin/sh minio-init \
         -c 'mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD"
             && mc ls --recursive local/lake-gold | head
             && mc ls --recursive local/spark-checkpoints/gold | head'

4. Compare against the source DB (reference SQL in
   .agents/work/KAN-14/handoff.md, AC-2..AC-5; always `SET TIME ZONE 'UTC'`):

       docker exec devcontainer-db-1 psql -U postgres -d running_rewards \
         -c "SET TIME ZONE 'UTC'; SELECT created_at::date AS day, \
             SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS earned_points, \
             SUM(CASE WHEN delta < 0 AND reason LIKE 'redemption%' THEN -delta ELSE 0 END) AS redeemed_points, \
             SUM(CASE WHEN reason = 'expiry_adjustment' THEN -delta ELSE 0 END) AS expired_points, \
             SUM(delta) AS net_points \
        FROM point_ledger GROUP BY 1 ORDER BY 1;"

   Then read `gold.daily_points` (step 3) and diff (all columns but
   `_refreshed_at`). Repeat for funnel / expiring_soon / top_rewards.

5. Incremental refresh (<= 180 s): insert an earn row + a redemption via
   psql (marker reason, dedicated unreferenced rows — never mutate seeded
   data), then within 180 s re-diff. UPDATEs, DELETEs and
   `reward_items.stock` changes propagate the same way (full recompute).

6. Rebuild / restart:

       # rebuild (AC-8): drop gold and let the next cycle self-heal
       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics exec spark /opt/spark/bin/spark-sql <same flags> \
         -e "DROP TABLE gold.daily_points; DROP TABLE gold.redemption_funnel; \
             DROP TABLE gold.expiring_soon; DROP TABLE gold.top_rewards;"
       # the next 30 s cycle re-CREATEs and re-populates them from silver alone

       # restart (AC-9): checkpoint resume, no duplicates (full-overwrite)
       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics restart spark

Tuning: `GOLD_TRIGGER_PROCESSING_TIME` (default `30 seconds`,
`SPARK_TRIGGER_PROCESSING_TIME` fallback), `SPARK_GOLD_DRIVER_MEMORY`
(default `1200m` — the spark container runs silver + gold JVMs, so the
combined budget is ~2.4 GB with both at the default; lower them on tight
machines).

Offline unit test for the aggregate semantics (no MinIO/Iceberg/DB needed —
fixtures are silver-shaped DataFrames with an injected `now`):

    docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
      --profile analytics exec spark env PYTHONPATH=/opt/spark/jobs \
      /opt/spark/bin/spark-submit --master 'local[1]' --driver-memory 512m \
      /opt/spark/jobs/test_gold_aggregates.py
    # 37 checks: UTC-day bucketing + earn/redeem/expired classification,
    # voucher status rule (used / expired strict < / pending, boundary case),
    # cumulative 30/60/90 windows, ranking + stock_pressure enum,
    # recompute determinism + key uniqueness (overwrite idempotency),
    # time-movement of the windows. Exits non-zero on failure.

## Phase 5 — Semantic layer: Dremio datasets + reflections (KAN-15)

Dremio (dremio/dremio-oss:26.0, UI `${DREMIO_UI_HOST_PORT:-9047}`, ODBC 31010)
sits in front of the lake as the SQL/semantic layer. Provisioning is a single
idempotent script, `analytics/dremio/provision.sh` (bash + curl, pattern of
`analytics/connect/register-*.sh`): it bootstraps the first admin account on a
fresh volume (or logs in on an existing one), registers the three scoped
MinIO S3 sources and creates the 3 reflections. Credentials come from
`analytics/.env` only: `DREMIO_ADMIN_USER`/`DREMIO_ADMIN_PASSWORD` (password
policy: >= 8 chars, >= 1 letter AND >= 1 digit), `MINIO_ROOT_USER`/
`MINIO_ROOT_PASSWORD` — no secrets on any command line and none committed.

**Shipped variant (fallback, BA pre-approved):** Dremio 26 OSS has NO
JDBC-catalog Iceberg source (the `icebergcatalog` plugin is REST-catalog
only), so the tables are exposed as filesystem-style Iceberg over three
**scoped S3 sources** instead: `minio_lake` (rootPath `/lake-bronze/`, raw
bronze browse), `silver` (rootPath `/lake-silver/`) and `gold` (rootPath
`/lake-gold/`) — this keeps the `silver.*`/`gold.*` dataset names of ADR-4
intact.

**Version-hint shim (rework loop 1):** the Spark jobs write JDBC-catalog
Iceberg tables, which carry no Hadoop-style pointer files — Dremio's
filesystem-Iceberg reader requires `version-hint.text` + `vN.metadata.json`
under each table's `metadata/`. The tiny `iceberg-fs-shim` compose service
maintains those pointer files additively (it ADDS `vN.metadata.json` copies
of the newest `000NN-*.metadata.json` and `version-hint.text`; it never
modifies any Spark-written object). Without the shim the UI "Format" dialog
rejects the folders; with it, formatting validates. Note for the
non-regression check: the "nothing wrote to `lake-*`" assertion becomes
"**only the pipeline (Spark) + the shim wrote**" — the shim is the lake's
only additional writer, restricted to pointer files under `lake-silver/`
and `lake-gold/`.

**Shim alias pruning (KAN-18):** every gold commit adds one `v<N>.metadata.json`
alias (~380–390 KiB — a copy of the newest `000NN-<uuid>.metadata.json`) and
rewrites `version-hint.text`. With gold recomputing every 30 s that is
~1.5 MB/min/warehouse (~2 GB/day/warehouse) of pure alias growth if left
alone. The shim therefore **prunes** its own obsolete aliases after each
alias write (KAN-18):

- **Retention rule:** per table, the shim keeps the version referenced by
  `version-hint.text` (the only file Dremio ever needs) **plus the last
  K = 10 versions** (K via the `SHIM_KEEP_VERSIONS` env; temporarily
  override with `docker compose --env-file analytics/.env -f
  analytics/docker-compose.yml --profile analytics up -d --force-recreate
  iceberg-fs-shim` after exporting `SHIM_KEEP_VERSIONS` in `analytics/.env`
  — compose itself is untouched). Steady state: ~K aliases/table ≈
  **~31 MB/warehouse** instead of unbounded growth.
- **Safety invariants (race-safe with the Spark single writer by
  construction):** pruning only ever deletes shim-owned
  `v<N>.metadata.json` files under `lake-silver/*/metadata/` and
  `lake-gold/*/metadata/` (never `000NN-<uuid>.metadata.json`, manifests or
  data); never the hint target and never any `v<N>` ≥ Spark's newest
  version; it **skips** the table entirely when `version-hint.text` is
  missing/unreadable or does not equal the newest Spark version; the newest
  alias + hint are always written **before** any deletion, so a crash
  mid-prune can at worst leave too few OLD aliases — never a lost pointer.
- **Dry run (preview, deletes nothing, writes nothing):**

      docker exec analytics-iceberg-fs-shim /iceberg-fs-shim.sh --once --dry-run

  (or `SHIM_DRY_RUN=1` / `--once --dry-run` on a manual run). Each real
  prune logs one line per deleted alias (`prune: deleted v<N>.metadata.json
  (<warehouse>/<table>)`) plus the kept set, for the runbook trail.

**Source metadata refresh (KAN-18):** Dremio OSS 26.0.5 has **no working
source-level metadata-refresh REST endpoint** — `POST
/api/v3/source/{id}/refresh` (and `/refresh/refresh`, catalog-by-source-id
variants, `/apiv2/...`) were probed live and all return 404 on this build.
`provision.sh` therefore uses the **per-dataset** refresh
(`POST /api/v3/catalog/{datasetId}/refresh`, 204) as its scripted freshness
mechanism, and the source-level `DREMIO_SOURCE_REFRESH_MS` metadata policy
(default 60000 ms, KAN-16) bounds automated re-scans between runs. If every
per-dataset refresh fails, `provision.sh` prints a `FALLBACK:` warning
pointing here; manual recovery is either:

- restart Dremio: `docker restart analytics-dremio` (re-reads the live
  metadata tree on startup), or
- refresh from the UI: Dremio → source (`silver`/`gold`) → dataset →
  ⋯ → *Refresh metadata*,

then re-run `./analytics/dremio/provision.sh --verify`.

Memory note: keep the stub's `DREMIO_JAVA_SERVER_EXTRA_PARAMS: "-Xmx2g"`
(~4 GB container budget). **Do not run dremio + spark + superset at the same
time on small machines** (dremio ~2 GB + spark ~2.4 GB + superset would blow
the budget).

1. Prerequisites (Phases 2-4 live): minio (+ buckets created by minio-init)
   and catalog-db healthy, gold populated per KAN-14. Start Dremio:

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics up -d dremio

2. Provision (idempotent — safe to re-run; detects fresh vs initialized
   volume automatically):

       ./analytics/dremio/provision.sh
       # creates admin from .env, sources minio_lake/silver/gold, and the 3
       # reflections for every already-formatted gold dataset (skipped with a
       # warning otherwise); fails fast on empty credentials
       #
       # other modes:
       #   ./analytics/dremio/provision.sh --refresh-reflections  (on-demand refresh)
       #   ./analytics/dremio/provision.sh --verify               (AC-3 SQL smoke)
       #   ./analytics/dremio/provision.sh --require-datasets     (exit != 0 until formatted)

   It also fixes a previously-misconfigured `minio_lake` source (rootPath `/`
   caused multi-minute hangs) by updating it in place to `/lake-bronze/`.

3. One-time UI "Format" step (with the shim running the dialog now
   validates — REST promotion is NOT available in Dremio 26 OSS, this is a
   one-time click path per table; shim cadence `MC_SHIM_INTERVAL`, default
   30 s — gold rewrites every 30 s, so keep it at or below that):

       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
         --profile analytics up -d iceberg-fs-shim
       ./analytics/dremio/provision.sh            # refreshes the sources

   then in the UI (http://localhost:9047, admin from `analytics/.env`), in
   each source's object browser click the folder, `Format Folder`, pick
   Iceberg, confirm:

       gold:   1. daily_points       2. redemption_funnel
               3. expiring_soon      4. top_rewards
       silver: 5. users              6. point_ledger
               7. redemptions        8. reward_items

   Then re-run `./analytics/dremio/provision.sh` to create the reflections
   (they are skipped cleanly until the datasets exist).

4. Verify (AC-3/AC-4): open the Dremio SQL runner and run the KAN-14
   reference queries against the gold tables, e.g.

       SELECT * FROM gold.daily_points ORDER BY day;

   and diff (all columns but `_refreshed_at`, `SET TIME ZONE 'UTC'` on the
   source side) against the KAN-14 AC-2 reference SQL. The same check is
   scriptable:

       ./analytics/dremio/provision.sh --verify
       # runs the AC-3 smoke SELECT over gold.daily_points via REST
       # (POST /api/v3/sql + GET /api/v3/job/{id}/results) and lists
       # sys.reflections (expect exactly 3, on 3 distinct gold datasets)

   Reflection inventory (AC-4):

       SELECT reflection_id, reflection_name, type, refresh_status, status
         FROM sys.reflections;
       # exactly 3 rows (one per gold dataset: daily_points_raw RAW,
       # redemption_funnel_agg AGGREGATION, expiring_soon_raw RAW).
       # NOTE (Dremio 26 OSS quirk, tracked in KAN-18): gold is rewritten every
       # 30 s, and Dremio expires reflection materializations of frequently-
       # rewritten datasets ("Successful materialization already expired" /
       # combinedStatus CANNOT_ACCELERATE_*). The reflections are built and
       # refresh on a PERIODIC policy (DREMIO_REFLECTION_REFRESH_MS, default
       # 5 min; grace DREMIO_REFLECTION_GRACE_MS, default 1 h) but may not
       # ACCELERATE while gold churns — expected for this stack shape; the
       # BASE datasets always serve current data (see AC-7 below). For a
       # stable demo you can temporarily stop the gold job and run
       # ./analytics/dremio/provision.sh --refresh-reflections.

5. Freshness through Dremio (AC-7): the BASE datasets are always current
   within the pinned ~5 min bound (silver <= 120 s + gold <= 180 s): make a
   psql change (marker e.g. `dremio_test_kan15`) and re-run the step-4 query —
   no re-provisioning needed. Dremio is read-only toward the lake: it writes
   nothing under `lake-*` (the only other lake writer is iceberg-fs-shim,
   which only ADDS the version-hint pointer files).

6. Restart persistence (AC-6): sources/reflections live in the `dremio-data`
   volume — `docker restart analytics-dremio` keeps everything; a re-run of
   the script afterwards is a no-op (GET-before-POST/PUT idempotency).

## kafka-ui — browse CDC messages (web UI, port 8085)

Instead of kafka-console-consumer, start the Kafka UI (provectuslabs/kafka-ui):

    docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
      --profile analytics up -d kafka-ui
    # open http://localhost:8085 (override with KAFKA_UI_HOST_PORT)

## Superset — BI dashboards (Phase 6, KAN-16)

Custom Superset image (analytics/superset/Dockerfile, apache/superset:4.1.4
base) with the pinned sqlalchemy-dremio Flight driver over the gold.*
datasets:

    docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
      --profile analytics up -d superset
    # open http://localhost:${SUPERSET_HOST_PORT:-8088} (admin from
    # analytics/.env — DREMIO_ADMIN_USER / DREMIO_ADMIN_PASSWORD), then
    # open the "Rewards Economy" dashboard.

One-time provisioning (idempotent, safe to re-run on an existing volume):

    ./analytics/superset/provision.sh
    # creates the Dremio database connection, the 4 gold.* datasets and the
    # "Rewards Economy" dashboard (line chart on gold.daily_points, the
    # redemption funnel, the top-rewards table and the expiring-soon table).
    # ./analytics/superset/provision.sh --verify smoke-checks the whole
    # chain: login -> the 4 datasets -> the 4 charts.

### End-to-end demo (AC-4, <= ~5 min worst case)

With the full analytics stack up (kafka, kafka-connect, minio, spark, dremio,
superset) and the app running, perform an earn/redeem event in the app; the
event flows Debezium -> Kafka -> S3 sink -> bronze -> Spark -> gold and the
change is visible on the "Rewards Economy" dashboard within the demo latency
target (Spark micro-batch trigger + gold recompute + Dremio reflection
staleness are all bounded by the pinned refresh intervals).

Reset path: the superset-data volume can be wiped + rebuilt explicitly
(docker compose --profile analytics down -v) — never as a silent side
effect of `up`.

From the UI you can:

- browse the cluster `rewards-local`, its topics and per-topic message
  browser — read Debezium change envelopes (`op` r/c/u/d, before/after)
  on the `rewards.public.*` topics;
- inspect message keys/values/schema and filter (e.g. query on `payload.op`);
- check connector status: the registered `kafka-connect` cluster at
  http://kafka-connect:8083 shows `rewards-cdc` and its task state;
- watch consumer lag per consumer group.

## Phase 7 — Hardening: demo data, restart resilience, bronze retention (KAN-17)

### Demo data generator (AC-1/AC-2)

`./analytics/demo/generate-demo-data.sh` seeds scripted, FK-safe, append-only,
idempotent, demo-tagged activity straight into the app DB, so the "Rewards
Economy" charts look alive even with little organic traffic:

    ./analytics/demo/generate-demo-data.sh      # seed (idempotent — re-run is a no-op)
    ./analytics/demo/generate-demo-data.sh --status   # demo row counts
    ./analytics/demo/generate-demo-data.sh --clean    # remove ALL demo rows (FK-safe)

One run inserts 12 demo users (~285 `point_ledger` rows over >= 30 distinct UTC
days incl. 24 "legacy" rows whose 12-month expiry falls inside the 30/60/90-day
expiring-soon windows), 24 redemptions (mixed used/pending, digital/physical)
and 6 `expiry_adjustment` rows. Volumes are tunable: `DEMO_USERS` (1..15) and
`DEMO_DAYS` env knobs; redemptions derive as 2 per user. Safety contract:

- every row is demo-tagged (`demo.kan17-*@demo.invalid` emails, `Demo Runner
  17-*` display names, `(demo:kan17)` reason suffixes, `DEMO17-*` codes) and
  distinguishable from organic data; the reason strings stay compatible with
  the gold job's classification rules (`startswith('redemption')`,
  `== 'expiry_adjustment'`);
- INSERTs only — never an UPDATE/DELETE of pre-existing rows; `redemptions.
  ledger_id` references demo ledger rows only; `welcome_bonus` is never
  emitted (the partial unique index is respected by construction);
- idempotent: the second consecutive run seeds nothing (a guard aborts on any
  existing demo row);
- `--clean` deletes exactly the demo rows in reverse FK order (redemptions ->
  expiry adjustments -> ledger rows -> users) and nothing else.

Dashboard freshness after seeding follows the pinned bounds (silver <= 120 s,
gold <= 180 s, dashboard <= ~5 min).

### Restart resilience check (AC-3/AC-4)

    ./analytics/verify-restart-resilience.sh

Proves a FULL-stack restart is lossless in two passes — a graceful
`compose down` and an abrupt `docker kill` of kafka/kafka-connect/minio/spark
(SIGKILL — Kafka flush and Connect offset-commit behaviour differ; both must
converge). Per pass it waits for convergence, commits an FK-safe marker row
shortly before the stop (data crossing the restart boundary) plus a second
marker row during the analytics downtime, and exits 0 only if:

- silver counts + PK checksums (count/sum/min/max of `id`) equal the source DB
  exactly and no duplicate PKs exist (MERGE dedupe by `(pk, source.ts_ms,
  source.lsn)` held);
- both marker rows appear in silver EXACTLY once (offsets + checkpoints
  resumed; Debezium did NOT re-snapshot — a fresh `initial` snapshot would
  emit a READ event per existing row and blow the tiny Kafka-offset-growth
  budget the script asserts);
- `rewards_slot` is active and the connector is RUNNING after the restart
  (Kafka Connect offset topics persisted);
- the spark logs show both jobs continuing their batch/cycle counters
  (checkpoint restore, not a fresh read);
- gold re-converged to the reference aggregates (spark-sql BASE reads, not
  dashboard reflections).

Manual fallback (documented in the script header): note silver counts, commit a
marker row, `compose down` (or `docker kill` the four stateful services), `up
-d`, re-check counts + marker exactly-once.

The app DB is intentionally NOT bounced by the scripted check (ADR-7
separation); bouncing `.devcontainer` db stays safe by the slot (WAL retained
while the connector is down) — document-only, per the KAN-17 edge cases.

### Bronze retention policy (AC-7/AC-8)

Bronze grows unboundedly by default. `./analytics/bronze-retention.sh` deletes
old `dt=` day partitions:

    ./analytics/bronze-retention.sh                # DRY RUN (default) — prints what it would delete
    BRONZE_RETENTION_DAYS=30 ./analytics/bronze-retention.sh --apply   # REAL deletion

- Horizon: `BRONZE_RETENTION_DAYS` (default 90; documented in
  `analytics/.env.example`). `0` (or `off`) disables deletion entirely —
  bronze is kept forever.
- Dry-run by default; real deletion requires the explicit `--apply` flag.
- Deletes ONLY objects under `lake-bronze/…/dt=<date>/` partitions strictly
  older than the horizon (candidates are derived from object keys and
  hard-asserted to match the `<table>/dt=<date>/` shape — the script aborts
  otherwise and never touches `lake-silver/`, `lake-gold/` or
  `spark-checkpoints/`).
- Pipeline-safe (AC-8): processed bronze files are never re-read (Spark
  checkpoints), Dremio serves silver/gold — old bronze deletion does not
  change silver/gold and ingestion continues normally; the next full-stack
  restart still converges losslessly (re-run the resilience check to confirm).

## Housekeeping

- Re-running `register-connector.sh` never drops `rewards_slot` (the CDC
  resume position). From-scratch recovery (manual): `DELETE
  /connectors/rewards-cdc` + `SELECT pg_drop_replication_slot('rewards_slot');`
- A stopped connector retains WAL via the slot (unbounded). After testing on
  a tight machine, remove the connector + slot or take the stack down.
- Dev/devcontainer boot (`scripts/dev-up.sh`) runs the idempotent replication
  SQL (publication + replica identity) non-fatally; no analytics services
  start unless you ask for them.
