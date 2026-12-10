# Analytics stack (big-data pipeline, epic KAN-9)

Everything in this directory is behind the compose profile `analytics` in
`docker-compose.yml`, so the dev/devcontainer stack is unaffected. Memory
budget and phase overview: `project-docs/big-data-pipeline-plan.md`.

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

## kafka-ui — browse CDC messages (web UI, port 8085)

Instead of kafka-console-consumer, start the Kafka UI (provectuslabs/kafka-ui):

    docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
      --profile analytics up -d kafka-ui
    # open http://localhost:8085 (override with KAFKA_UI_HOST_PORT)

From the UI you can:

- browse the cluster `rewards-local`, its topics and per-topic message
  browser — read Debezium change envelopes (`op` r/c/u/d, before/after)
  on the `rewards.public.*` topics;
- inspect message keys/values/schema and filter (e.g. query on `payload.op`);
- check connector status: the registered `kafka-connect` cluster at
  http://kafka-connect:8083 shows `rewards-cdc` and its task state;
- watch consumer lag per consumer group.

## Housekeeping

- Re-running `register-connector.sh` never drops `rewards_slot` (the CDC
  resume position). From-scratch recovery (manual): `DELETE
  /connectors/rewards-cdc` + `SELECT pg_drop_replication_slot('rewards_slot');`
- A stopped connector retains WAL via the slot (unbounded). After testing on
  a tight machine, remove the connector + slot or take the stack down.
- Dev/devcontainer boot (`scripts/dev-up.sh`) runs the idempotent replication
  SQL (publication + replica identity) non-fatally; no analytics services
  start unless you ask for them.
