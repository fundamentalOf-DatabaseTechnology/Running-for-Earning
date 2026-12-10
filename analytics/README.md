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
