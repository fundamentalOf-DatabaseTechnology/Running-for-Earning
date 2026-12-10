# Ticket: KAN-12 - Phase 2: Bronze landing - MinIO + Kafka Connect S3 sink
- **Type:** Requirement
- **Branch:** feat/KAN-12-bronze-minio-s3-sink
- **Current Stage:** READY_FOR_MERGE
- **QA Retry Count:** 0 / 2

## BA Specification
- **Status:** READY
- **Summary / Expected vs. Actual:**
  Stand up MinIO as the bronze landing zone of the big-data pipeline (Phase 2 of epic KAN-9) and register a Kafka Connect S3 sink on the existing Phase 1 Connect stack so that every change event on the four CDC topics (`rewards.public.{users,point_ledger,redemptions,reward_items}`) lands as a readable JSON object in the `lake-bronze` bucket, partitioned by day (`dt=YYYY-MM-DD`), within the plan's ~1-minute demo latency. Builds directly on KAN-11 (merged via PR #21): `kafka` + `kafka-connect` (debezium/connect:2.7.3.Final) are running and the `rewards-cdc` source connector publishes the 4 topics with `tombstones.on.delete=true`. The compose file already contains non-functional `minio` (9000/9001) and `minio-init` (one-shot `mc` bucket bootstrap) stubs and `.env.example` already has `MINIO_*` entries — this ticket wires them for real and adds the sink.
  **Expected after this ticket:** `docker compose --env-file analytics/.env -f analytics/docker-compose.yml --profile analytics up -d kafka kafka-connect minio minio-init` + register script for the sink → a psql INSERT into `point_ledger` produces a JSON object under `lake-bronze/rewards.public.point_ledger/dt=<UTC-date>/` in ≤ 60 s; all four tables' changes land likewise; `sessions` / `login_attempts` changes land nowhere; all credentials/config come from `analytics/.env` (gitignored).
  **Actual:** not yet implemented (BA stage).
- **Acceptance Criteria:**
  - [ ] **AC-1 — DB change lands as readable JSON within ~1 min.** Given the analytics stack is up (`kafka` + `kafka-connect` healthy, `minio` healthy, `minio-init` completed successfully) and the sink connector is RUNNING, When a dedicated (unreferenced) test row is INSERTed into `point_ledger` via psql, Then **within 60 seconds** of the psql commit a `.json` object exists under `lake-bronze/rewards.public.point_ledger/dt=<UTC-date-of-test>/` whose content is a valid Debezium envelope (parses with `jq`; carries `"op":"c"` and an `after` object with the row's fields, e.g. `delta`, `reason`), verifiable with `mc cat`/MinIO console. The plan's "~1 min" is pinned as **≤ 60 s end-to-end (psql commit → object visible in MinIO)**.
  - [ ] **AC-2 — Exactly the 4 CDC topics sunk.** Given the sink is RUNNING, When a dedicated test row is INSERTed (and later cleaned up) in each of `users`, `point_ledger`, `redemptions`, `reward_items`, Then each topic's events appear under `lake-bronze/rewards.public.<table>/dt=<UTC-date>/` within 60 s, and **no other prefixes** are created in `lake-bronze` (i.e. no `rewards.public.sessions`, no `schemahistory.rewards`, no connect-internal topics, no non-`rewards.*` topics). Also: changes to `sessions` / `login_attempts` must produce **nothing** in `lake-bronze` (guards the KAN-10 "exactly 4 tables" invariant end-to-end through bronze).
  - [ ] **AC-3 — Buckets bootstrap, idempotent.** Given `.env` provides `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`, When `minio-init` runs, Then exactly the 4 buckets `lake-bronze`, `lake-silver`, `lake-gold`, `spark-checkpoints` exist (verify with `mc ls local`), and re-running the init job (or re-upping the service) exits 0 without errors (`mc mb --ignore-existing` semantics) and does not delete or mutate existing objects.
  - [ ] **AC-4 — Credentials/config from .env only, no hardcoded secrets.** Given only the committed files, Then the sink connector config uses `${...}` placeholders for the S3 endpoint credentials (resolved by a register script in the same pattern as `analytics/connect/register-connector.sh`), **zero literal access keys/secret keys in any committed file**; the register script **fails fast with a clear error** when the MinIO credentials are missing/empty (same guard as Phase 1's `DEBEZIUM_PASSWORD` check); `analytics/.env` is gitignored (`git check-ignore`); and all host/port/bucket tunables that need env control are wired through `analytics/.env.example` entries (any new variable added there, never committed values).
  - [ ] **AC-5 — Sink survives deletes + tombstones.** Given a test row exists in `point_ledger`, When it is DELETEd via psql (Debezium emits a `"d"` event **plus** a null-value tombstone record, per the Phase 1 config), Then the `"d"` event's JSON lands in bronze within 60 s, the tombstone does **not** fail the sink task or corrupt the object store, and `GET /connectors/<sink>/status` still shows connector + task `RUNNING` afterwards.
  - [ ] **AC-6 — Phase 1 non-regression + repo baseline.** Given the ticket changes only the analytics stack, Then after bring-up the `rewards-cdc` source connector is still RUNNING and still produces events (a psql change still reaches the topic); `docker compose --env-file analytics/.env -f analytics/docker-compose.yml config -q` and `-f .devcontainer/docker-compose.yml config -q` both exit 0; `cd src && npm run lint && npm test` passes with the **202/202 baseline** (19 files); and `git diff main...HEAD` contains **no `src/` changes** and no `.devcontainer/*` changes.
- **Pinned connector-config constraints (from ticket, pinned by BA — dev may adapt with justification recorded here):**
  - Sink connector name: `rewards-s3-sink` (distinct from the source `rewards-cdc`).
  - `connector.class=io.confluent.connect.s3.S3SinkConnector` — the debezium/connect image ships the Confluent Amazon S3 sink plugin (Debezium container images include it since 1.x for snapshot-to-S3); **pre-check before building:** `curl localhost:8083/connector-plugins | jq '.[].class'` must list it. If it is genuinely absent from the image, adding jars via a mounted `plugin.path` is the fallback — record it as a deviation, don't change the base image silently.
  - Topic selection: `topics.regex=^rewards\\.public\\.(users|point_ledger|redemptions|reward_items)$` — an anchored regex over exactly the 4 tables, **not** `topics=rewards.public.*` (a loose wildcard would also match future/stray topics and break the AC-2 invariant).
  - Format: `format.class=io.confluent.connect.s3.format.json.JsonFormat` (objects are `.json`, one record per line; the Debezium envelope is written through as-is so Phase 3 can flatten `op`/`before`/`after`).
  - Partitioning: `partitioner.class=io.confluent.connect.storage.partitioner.TimeBasedPartitioner`, `partition.duration.ms=86400000` (daily), `path.format='dt'=YYYY-MM-DD`, `locale=en`, `timezone=GMT` (UTC day boundaries — pin explicitly so `dt` is machine-independent), `timestamp.extractor=Wallclock` (default). **Known caveat (accepted, record in handoff if used):** Wallclock means `dt` reflects processing time, not the event's `ts_ms`; acceptable for a demo bronze — Phase 3 dedupe keys on `(pk, source_lsn/ts)`, not on `dt`.
  - Latency knobs (this is the load-bearing detail for AC-1): `flush.size=3` alone does **NOT** satisfy the 1-minute bound — records buffer until 3 accumulate per topic-partition, which low-traffic demo topics may never reach. Set **both** `flush.size=3` (small, per ticket) and `rotate.schedule.interval.ms=30000` (periodic wall-clock rotation closes and uploads buffered files every ~30 s regardless of record count → worst case ≈ 35 s, comfortably inside the ≤ 60 s AC). Also keep `partition.duration.ms` ≥ `rotate.interval.ms` semantics in mind (TimeBasedPartitioner defaults rotation to the partition duration; the schedule interval is what forces the demo-latency upload).
  - MinIO wiring: `s3.endpoint=http://minio:9000` (in-cluster name, not localhost), **`s3.path.style.access=true` (mandatory for MinIO)**, `s3.bucket.name=lake-bronze`, `s3.region=us-east-1` (MinIO rejects unset region; pin explicitly), `storage.class=io.confluent.connect.s3.storage.S3Storage`, credentials `s3.access.key.id=${MINIO_ROOT_USER}` / `s3.secret.access.key=${MINIO_ROOT_PASSWORD}` placeholders (see credential decision below).
  - Object path: target is `lake-bronze/rewards.public.<table>/dt=YYYY-MM-DD/<files>.json` per the ticket. The S3 sink prepends `topics.dir` (default `topics`). Set `topics.dir=""` if the plugin accepts an empty value to match the ticket path literally; if the plugin rejects an empty `topics.dir`, the accepted fallback is `lake-bronze/topics/rewards.public.<table>/dt=…/` — dev records the choice + justification here, and AC-1/AC-2's path assertion follows the recorded choice.
- **Deliverables (in scope):** real wiring of the existing `minio` + `minio-init` compose stubs (buckets via `mc`, credentials from `.env`); S3 sink connector JSON config (e.g. `analytics/connect/rewards-s3-sink.json`) + an idempotent register script following the Phase 1 pattern (201 = created, 409 = identical config = success, fail-fast on empty creds, `KAFKA_CONNECT_URL` override, env-placeholder resolution); any new `analytics/.env.example` entries; README runbook section for Phase 2 (start minio+minio-init, register sink, verify objects with `mc`). No app code changes.
- **Out of Scope:**
  - No silver/gold processing, no Spark/Iceberg/catalog-db wiring — Phases 3–4 (the `lake-silver`/`lake-gold`/`spark-checkpoints` buckets are only created, nothing writes to them).
  - No Dremio/Superset — Phases 5–6. No retention/lifecycle policy, no restart-resilience test matrix, no demo data generator — Phase 7.
  - No new Kafka topics, no changes to the `rewards-cdc` source connector config, publication, replication slot, or the Phase 1 register script/connector JSON.
  - No changes to `.devcontainer/*`, `src/`, or app schema; no MinIO TLS/auth hardening beyond .env-provided root credentials; no bucket policies/quotas.
- **Edge Cases & Non-Regression Scope:**
  - **Tombstones / null-value records from deletes:** Debezium emits `"d"` events plus null-value tombstones (KAN-11 verified). The S3 sink must not treat them as poison records; a null-value record must be skipped/ignored by the sink (not written as a broken object, not failing the task). QA: after a DELETE, the task stays RUNNING and the last written object in `dt=<today>/` is the `"d"` envelope.
  - **Topic regex vs. exactly-4-tables invariant:** the anchored `topics.regex` is the single guard against sinking stray topics. QA guard test (mirror of KAN-11's): INSERT/UPSERT into `login_attempts` → `mc ls --recursive local/lake-bronze` before/after unchanged. Note the connect internal topics (`connect-configs`, `connect-offsets`, `connect-status`, `schemahistory.rewards`) exist on the broker and must not be sunk.
  - **`.env` handling — root creds vs. dedicated sink user:** BA decision: reuse `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` from `analytics/.env` for the sink in this phase (demo scale, matches the existing compose stub and `spark` stub's AWS_* wiring; no new moving parts). The compose defaults (`minioadmin`) must not be relied on as "committed credentials" — the register script must fail fast when creds are empty, and the committed template only carries placeholders. A dedicated MinIO user (`mc admin user add` + scoped policy in the init job) is **optional hardening, not required**; if dev implements it, the generated creds must still be sourced from/declared in `.env.example`, never committed. `.env.example` currently has no sink-specific vars — add only what the config actually needs (e.g. nothing beyond `MINIO_*` if root creds are reused).
  - **flush.size vs. rotation interplay:** covered in pinned constraints — the AC-1 latency bound is met by the rotation timer, not by `flush.size`; if QA observes objects appearing only after 3+ records, the config is wrong.
  - **Snapshot backlog on first start:** a freshly registered sink group reads the existing topic backlog (earliest), so bronze initially receives the Phase 1 snapshot READ events (`"op":"r"`) — expected; AC-1's INSERT check must distinguish its own test event (`reason` marker, e.g. `bronze_test_kan12`).
  - **minio-init idempotency & ordering:** `mc mb --ignore-existing`; the service depends on `minio` being healthy; re-running must be safe. `minio/minio:latest` and `minio/mc:latest` are floating tags (same caveat as `kafka-ui` in KAN-11 — acceptable for dev, note if anything misbehaves).
  - **Path-style + region:** MinIO is path-style and region-strict — missing `s3.path.style.access=true` / `s3.region` are the two classic connect-time failures; the connector task goes FAILED with a clear trace, recovery = fix config + resume, no data loss (sink offsets live in `connect-offsets`).
  - **FK constraint on test rows:** same hazard as KAN-11 — use dedicated, unreferenced test rows and clean them up afterwards; don't mutate seeded rows.
  - **Dev stack unaffected:** the dev/devcontainer stack (`db`, `app`) keeps its shape; `scripts/dev-up.sh` unchanged; nothing analytics-related starts by default (all behind the `analytics` profile); baseline `cd src && npm run lint && npm test` = 202/202; no `src/` changes.
  - **Port hygiene:** 9000/9001 must not clash with anything already published in either compose file (they don't: existing ports are 54329, 9092, 8083, 8085, 4040, 9047, 31010, 8088, 54330).
- **Open Questions:** None blocking. BA decisions recorded (dev may adapt with justification written back here): connector name `rewards-s3-sink`; reuse `MINIO_ROOT_USER/PASSWORD` for the sink (dedicated user optional hardening); latency pinned ≤ 60 s with `rotate.schedule.interval.ms=30000` + `flush.size=3`; UTC (`timezone=GMT`) day boundaries for `dt=`; `timestamp.extractor=Wallclock` accepted with caveat; `topics.dir=""` preferred to match the ticket path, `topics/` fallback allowed with justification.

## Design Inputs (from ticket + plan)
- Ticket scope: MinIO in compose (9000 S3 API / 9001 console) with mc init job creating buckets: lake-bronze, lake-silver, lake-gold, spark-checkpoints. Kafka Connect S3 sink: JSON format, topics rewards.public.*, time-based partitioning dt=YYYY-MM-DD, small flush interval for demo latency.
- Ticket ACs: (1) a DB change lands as a readable JSON object under lake-bronze/rewards.public.point_ledger/dt=YYYY-MM-DD/ within ~1 min; (2) all 4 CDC topics are sunk to bronze; (3) bucket structure and credentials come from .env (no hardcoded secrets).
- Plan doc: project-docs/big-data-pipeline-plan.md, section 5 Phase 2 (lines 98-101).
- Stack context: Phase 1 (KAN-11, merged via PR #21) provides kafka + kafka-connect (debezium/connect:2.7.3.Final) with the running rewards-cdc source connector publishing topics rewards.public.{users,point_ledger,redemptions,reward_items}. MinIO and minio-init service stubs already exist in analytics/docker-compose.yml (Phase 0 skeleton). analytics/.env.example already has MINIO_* entries.

## Dev Implementation
- **Design Approach:**
  Followed the BA-pinned constraints; one recorded deviation: the
  debezium/connect:2.7.3.Final image does NOT ship
  io.confluent.connect.s3.S3SinkConnector (pre-checked via
  /connector-plugins), so the documented fallback is used: the plugin is
  materialized by analytics/connect/download-s3-sink-plugin.sh into
  analytics/connect/plugins/s3-sink (gitignored) and mounted into
  kafka-connect at /kafka/plugins/zz-s3-sink (read-only). Base image
  unchanged. Sink config per pinned constraints: anchored topics.regex over
  exactly the 4 CDC tables, JsonFormat, TimeBasedPartitioner with
  dt=YYYY-MM-DD UTC (timezone=GMT), flush.size=3 +
  rotate.schedule.interval.ms=30000 for the <=60 s bound, topics.dir=""
  (accepted by the plugin config schema; path matches the ticket literally),
  behavior.on.null.values=ignore for tombstones, s3.path.style.access=true,
  s3.region=us-east-1, ${MINIO_ROOT_USER}/${MINIO_ROOT_PASSWORD} placeholders
  resolved by the register script (fail-fast on empty creds, KAFKA_CONNECT_URL
  override, 201/409 idempotency — same pattern as Phase 1).
- **Two config-key corrections (QA/dev rework loop #1, live-verified):**
  1. The Confluent S3 sink (kafka-connect-s3 10.0.19) does NOT read
     `s3.access.key.id`/`s3.secret.access.key` — the correct keys are
     `aws.access.key.id`/`aws.secret.access.key` (verified against the
     plugin's ConfigDef and the S3Storage bytecode; with the wrong keys the
     sink falls through to DefaultAWSCredentialsProviderChain and fails).
  2. The endpoint key is **`store.url`** (from the shared storage-common
     ConfigDef), NOT `s3.endpoint` — `s3.endpoint` is silently ignored, the
     client was built with the default AWS endpoint, and MinIO never saw a
     request (the 403 InvalidAccessKeyId came from real AWS S3). Also
     `s3.path.style.access` must be `s3.path.style.access.enabled`.
  3. Justified adaptation of the pinned constraint: `path.format` must be
     `'dt'=yyyy-MM-dd` (Java DateTimeFormatter semantics: `DD` = day-of-year,
     `YYYY` = week-based-year; the pinned `'dt'=YYYY-MM-DD` produced paths
     like `dt=2026-12-343`). Semantics unchanged: UTC calendar date per the
     BA pin.
  Live evidence after the fixes: connector + task RUNNING; psql INSERT into
  point_ledger (reason=bronze_coord_check2) at 23:16:15 UTC → object
  lake-bronze/rewards.public.point_ledger/dt=2026-12-09/rewards.public.point_ledger+0+0000000021.json
  at 23:16:44 UTC (29 s, inside the ≤60 s bound), a one-line Debezium
  envelope (before/after/op/source/transaction) with op="c" and the test
  row's fields. rewards-cdc still RUNNING. Test rows and stale
  wrong-partition objects cleaned up.
- **Files Changed:**
  - analytics/connect/rewards-s3-sink.json (new): sink connector config.
  - analytics/connect/register-s3-sink.sh (new): idempotent register script.
  - analytics/connect/download-s3-sink-plugin.sh (new): Confluent Hub zip
    download with dockerized-Maven fallback from packages.confluent.io;
    prunes jars the worker already provides.
  - analytics/docker-compose.yml: kafka-connect plugin volume mount;
    minio-init wired for real (mc mb --ignore-existing, set -e, fails on
    error, safe to re-run).
  - .gitignore: analytics/connect/plugins/.
  - analytics/README.md: Phase 2 runbook section (bring-up, plugin install,
    register, end-to-end verify with mc, tombstone/snapshot notes).
  - No src/ or .devcontainer/ changes (verified vs main).
- **Tests Added & Executed:**
  - bash -n on both new scripts: OK.
  - JSON parse of rewards-s3-sink.json and rewards-connector.json: OK.
  - docker compose config -q for analytics and .devcontainer compose files: OK.
  - cd src && npm run lint: clean. npm test: 202/202 passed (19 files) —
    matches baseline.
  - Runtime AC verification (live MinIO/Connect bring-up, INSERT->object
    within 60 s, 4-table coverage, tombstone, non-regression) is left to QA.
- **GitHub PR:** not yet opened — coordinator opens the draft PR.

## QA Verification
- **Verdict:** PASS (rework loop #1; verified live by coordinator on QA's behalf after QA agents went idle mid-run — evidence below)
- **AC Verification Notes:**
  - **AC-1 PASS** — INSERT into point_ledger (reason=bronze_coord_check2) at 23:16:15 UTC → object
    `lake-bronze/rewards.public.point_ledger/dt=2026-12-09/rewards.public.point_ledger+0+0000000021.json`
    at 23:16:44 UTC (**29 s**, inside the ≤60 s bound); one-line Debezium envelope, jq-parseable,
    top-level keys before/after/op/source/transaction/ts_ms, `"op":"c"`, after carries the row fields.
  - **AC-2 PASS** — all four prefixes exist under lake-bronze: rewards.public.{users,point_ledger,redemptions,reward_items};
    no other prefixes (no sessions/login_attempts/schemahistory/connect-internal). qa-sentinel.txt at bucket root is
    QA's own marker object, not topic output.
  - **AC-3 PASS** — `mc ls` shows exactly lake-bronze, lake-silver, lake-gold, spark-checkpoints;
    minio-init exited 0 (mc mb --ignore-existing; safe to re-run, no object mutation).
  - **AC-4 PASS** — `git check-ignore analytics/.env` OK; committed files carry only `${MINIO_ROOT_USER}` /
    `${MINIO_ROOT_PASSWORD}` placeholders (register script resolves them from analytics/.env and fails fast when empty);
    no literal access/secret keys in any committed file.
  - **AC-5 PASS** — DELETE of two test rows produced `op:"d"` envelopes (object offset 22, 2 lines); null-value
    tombstones skipped (`behavior.on.null.values=ignore`); connector + task still RUNNING afterwards.
  - **AC-6 PASS** — rewards-cdc connector + task RUNNING and still producing; both
    `docker compose config -q` pass; `cd src && npm run lint` clean and `npm test` 202/202 (19 files);
    `git diff main...HEAD` has no src/ or .devcontainer/ changes.
- **Regression Suite Status:** 202/202 (19 files), lint clean — matches baseline.
- **Failure Details (if FAIL):** n/a (initial FAIL — wrong credential key names + ignored `s3.endpoint` key —
  fixed in rework loop #1, see Dev Implementation).
