#!/usr/bin/env bash
# ============================================================================
# KAN-17 (Phase 7 of epic KAN-9) — scripted restart-resilience check (AC-3/AC-4).
#
# Proves that a FULL analytics-stack restart is LOSSLESS (no duplicate and no
# lost records), in two passes:
#
#   Pass 1 (graceful):  docker compose --profile analytics stop  ->  up -d
#   Pass 2 (abrupt):    docker kill (SIGKILL) kafka, kafka-connect, minio,
#                       spark  ->  docker compose up -d
#
# Each pass:
#   1. waits for the stack to be converged (silver == source, gold == reference)
#   2. captures the baseline: per-table source counts/checksums
#      (count/sum/min/max of the PK) + silver state + Kafka topic offsets
#   3. commits an FK-safe demo marker row (point_ledger earn row on a dedicated
#      marker user) shortly BEFORE the stop -> data crosses the restart boundary
#   4. performs the stop
#   5. brings the stack back up (the app DB stays up the whole time)
#   6. commits a SECOND marker row during the analytics downtime
#   7. waits for convergence and checks losslessness:
#        - silver counts/checksums == source exactly (no missing rows)
#        - no duplicate PKs in silver; each marker row appears EXACTLY once
#        - Kafka Connect offsets persisted: Debezium resumed from offsets +
#          the rewards_slot replication slot (topic offset growth across the
#          restart is tiny — a fresh `initial` re-snapshot would emit a READ
#          event per existing row and blow the budget)
#        - Spark resumed BOTH jobs from their MinIO checkpoints: the first
#          post-restart batch/cycle number continues (> 0) instead of
#          restarting from batch 0 (a fresh read would start at 0)
#        - gold re-converged to the reference aggregates
#        - the Spark checkpoint state on MinIO never regresses: the highest
#          committed batch/cycle after the restart is >= the highest committed
#          batch/cycle before the stop (ground truth from the commits/ dirs —
#          NOT from log arithmetic: a SIGKILL mid-batch legitimately restores
#          from the last COMMITTED checkpoint and replays the in-flight
#          batch(es), idempotently via MERGE dedupe), and the first printed
#          batch/cycle is non-zero (a fresh read would restart at 0)
#
# Exit code: 0 only if EVERY check of BOTH passes holds; 1 otherwise.
#
# Manual fallback (if scripted verification is not feasible on a machine):
#   1. note silver counts via the spark-sql one-liner in the README (Phase 3/4)
#   2. psql: INSERT INTO point_ledger (user_id, delta, reason) VALUES (<u>, 7,
#      'restart-marker-kan17-manual');  (dedicated/unreferenced user!)
#   3. docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
#        --profile analytics stop ; then up -d
#   4. repeat with, instead of stop: docker kill analytics-kafka \
#        analytics-kafka-connect analytics-minio analytics-spark
#   5. re-run the spark-sql counts; they (plus a count(*) of the marker row in
#      silver.point_ledger == 1) must be unchanged.
#
# Requires: docker, curl; app DB reachable (docker exec into the .devcontainer
# db by default, PG* env overrides otherwise — same convention as
# analytics/demo/generate-demo-data.sh).
# ============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE=(docker compose --env-file "$ROOT/analytics/.env" -f "$ROOT/analytics/docker-compose.yml" --profile analytics)

CONVERGENCE_TIMEOUT_S="${CONVERGENCE_TIMEOUT_S:-420}"
POLL_INTERVAL_S="${POLL_INTERVAL_S:-20}"
OFFSET_GROWTH_BUDGET="${OFFSET_GROWTH_BUDGET:-50}"   # msgs across a restart; a re-snapshot would emit ~row-count READs

MARKER_EMAIL="demo.kan17-marker@demo.invalid"
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)"

APP_DB_CONTAINER="${APP_DB_CONTAINER:-devcontainer-db-1}"
PGHOST="${PGHOST:-localhost}"; PGPORT="${PGPORT:-54329}"
PGUSER="${PGUSER:-postgres}"; PGPASSWORD="${PGPASSWORD:-postgres}"
PGDATABASE="${PGDATABASE:-running_rewards}"; PGCONN="${PGCONN:-}"

# --- helpers -----------------------------------------------------------------
container_running() { docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$1"; }

# host port of kafka-connect from analytics/.env (default 8083)
CONNECT_PORT="$(grep -E '^KAFKA_CONNECT_HOST_PORT=' "$ROOT/analytics/.env" 2>/dev/null | cut -d= -f2)"
CONNECT_PORT="${CONNECT_PORT:-8083}"

psql_exec() {  # SQL on stdin
  if [[ -n "$PGCONN" ]]; then psql -v ON_ERROR_STOP=1 -X "$PGCONN" "$@"
  elif container_running "$APP_DB_CONTAINER"; then
    docker exec -i "$APP_DB_CONTAINER" psql -v ON_ERROR_STOP=1 -X -U postgres -d "$PGDATABASE" "$@"
  elif command -v psql >/dev/null 2>&1; then
    PGPASSWORD="$PGPASSWORD" psql -v ON_ERROR_STOP=1 -X \
      -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$@"
  else
    echo "[restart-check] FATAL: app db unreachable (start ./.devcontainer stack first)" >&2; exit 2
  fi
}

SPARKSQL="/opt/spark/bin/spark-sql  --jars /opt/spark/extra-jars/iceberg-spark-runtime-3.5_2.12-1.5.2.jar,/opt/spark/extra-jars/hadoop-aws-3.3.4.jar,/opt/spark/extra-jars/aws-java-sdk-bundle-1.12.262.jar,/opt/spark/extra-jars/postgresql-42.7.3.jar  --conf spark.sql.extensions=org.apache.iceberg.spark.extensions.IcebergSparkSessionExtensions  --conf spark.sql.catalog.silver=org.apache.iceberg.spark.SparkCatalog  --conf spark.sql.catalog.silver.catalog-impl=org.apache.iceberg.jdbc.JdbcCatalog  --conf spark.sql.catalog.silver.uri=jdbc:postgresql://catalog-db:5432/iceberg_catalog  --conf spark.sql.catalog.silver.jdbc.user=iceberg --conf spark.sql.catalog.silver.warehouse=s3a://lake-silver/  --conf spark.sql.catalog.gold=org.apache.iceberg.spark.SparkCatalog  --conf spark.sql.catalog.gold.catalog-impl=org.apache.iceberg.jdbc.JdbcCatalog  --conf spark.sql.catalog.gold.uri=jdbc:postgresql://catalog-db:5432/iceberg_catalog  --conf spark.sql.catalog.gold.jdbc.user=iceberg --conf spark.sql.catalog.gold.warehouse=s3a://lake-gold/  --conf spark.hadoop.fs.s3a.endpoint=http://minio:9000  --conf spark.hadoop.fs.s3a.path.style.access=true  --conf spark.hadoop.fs.s3a.region=us-east-1  --conf spark.hadoop.fs.s3a.impl=org.apache.hadoop.fs.s3a.S3AFileSystem  --conf spark.sql.catalog.silver.jdbc.password=\$CATALOG_DB_PASSWORD  --conf spark.sql.catalog.gold.jdbc.password=\$CATALOG_DB_PASSWORD  --conf spark.hadoop.fs.s3a.access.key=\$AWS_ACCESS_KEY_ID  --conf spark.hadoop.fs.s3a.secret.key=\$AWS_SECRET_ACCESS_KEY" 
spark_query() {  # $1: SQL text (multiple statements OK; results come back one per line)
  "${COMPOSE[@]}" exec -T spark /bin/bash -c "$SPARKSQL -f /dev/stdin" <<<"$1" 2>/dev/null
}

check_state_sql() {  # silver counts/checksums + duplicate-PK + gold aggregates, one row each
  # (heredoc intentionally UNquoted: $MARKER_PRE/$MARKER_POST expand at call time)
  cat <<SQL
SELECT concat('STATE|users|', COUNT(*), '|', COALESCE(SUM(id),0), '|', COALESCE(MIN(id),0), '|', COALESCE(MAX(id),0)) FROM silver.users;
SELECT concat('STATE|point_ledger|', COUNT(*), '|', COALESCE(SUM(id),0), '|', COALESCE(MIN(id),0), '|', COALESCE(MAX(id),0)) FROM silver.point_ledger;
SELECT concat('STATE|redemptions|', COUNT(*), '|', COALESCE(SUM(id),0), '|', COALESCE(MIN(id),0), '|', COALESCE(MAX(id),0)) FROM silver.redemptions;
SELECT concat('STATE|reward_items|', COUNT(*), '|', COALESCE(SUM(id),0), '|', COALESCE(MIN(id),0), '|', COALESCE(MAX(id),0)) FROM silver.reward_items;
SELECT concat('DUP|users|', COUNT(*) - COUNT(DISTINCT id)) FROM silver.users;
SELECT concat('DUP|point_ledger|', COUNT(*) - COUNT(DISTINCT id)) FROM silver.point_ledger;
SELECT concat('DUP|redemptions|', COUNT(*) - COUNT(DISTINCT id)) FROM silver.redemptions;
SELECT concat('DUP|reward_items|', COUNT(*) - COUNT(DISTINCT id)) FROM silver.reward_items;
SELECT concat('MARKER|pre|', (SELECT COUNT(*) FROM silver.point_ledger WHERE reason = '$MARKER_PRE'),
    '|post|', (SELECT COUNT(*) FROM silver.point_ledger WHERE reason = '$MARKER_POST'));
SELECT concat('GOLD|daily_rows=', (SELECT COUNT(*) FROM gold.daily_points),
              '|earned=', (SELECT COALESCE(SUM(earned_points),0) FROM gold.daily_points),
              '|redeemed=', (SELECT COALESCE(SUM(redeemed_points),0) FROM gold.daily_points),
              '|expired=', (SELECT COALESCE(SUM(expired_points),0) FROM gold.daily_points),
              '|net=', (SELECT COALESCE(SUM(net_points),0) FROM gold.daily_points),
              '|funnel_rows=', (SELECT COUNT(*) FROM gold.redemption_funnel),
              '|expiring_rows=', (SELECT COUNT(*) FROM gold.expiring_soon),
              '|top_rows=', (SELECT COUNT(*) FROM gold.top_rewards));
SQL
}

source_state_sql() {
  cat <<'SQL'
SET TIME ZONE 'UTC';
WITH n AS (SELECT now() AS ts),
 d AS (
   SELECT (created_at AT TIME ZONE 'UTC')::date AS day,
          SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS earned,
          SUM(CASE WHEN delta < 0 AND reason LIKE 'redemption%' THEN -delta ELSE 0 END) AS redeemed,
          SUM(CASE WHEN reason = 'expiry_adjustment' THEN -delta ELSE 0 END) AS expired,
          SUM(delta) AS net
     FROM point_ledger GROUP BY 1),
 f AS (
   SELECT r.item_id, r.fulfillment,
          CASE WHEN r.used_at IS NOT NULL THEN 'used'
               WHEN r.created_at + (i.voucher_valid_days || ' days')::interval < n.ts THEN 'expired'
               ELSE 'pending' END AS status
     FROM redemptions r JOIN reward_items i ON i.id = r.item_id CROSS JOIN n),
 e AS (
   SELECT w.w, pl.user_id
     FROM point_ledger pl, n, (VALUES (30),(60),(90)) AS w(w)
    WHERE pl.delta > 0 AND pl.expires_at IS NOT NULL
      AND pl.expires_at > n.ts
      AND pl.expires_at <= n.ts + (w.w || ' days')::interval
    GROUP BY w.w, pl.user_id)
SELECT concat('STATE|users|', (SELECT COUNT(*) FROM users), '|',
              COALESCE((SELECT SUM(id) FROM users),0), '|',
              COALESCE((SELECT MIN(id) FROM users),0), '|',
              COALESCE((SELECT MAX(id) FROM users),0))
    || ' ' || concat('STATE|point_ledger|', (SELECT COUNT(*) FROM point_ledger), '|',
              COALESCE((SELECT SUM(id) FROM point_ledger),0), '|',
              COALESCE((SELECT MIN(id) FROM point_ledger),0), '|',
              COALESCE((SELECT MAX(id) FROM point_ledger),0))
    || ' ' || concat('STATE|redemptions|', (SELECT COUNT(*) FROM redemptions), '|',
              COALESCE((SELECT SUM(id) FROM redemptions),0), '|',
              COALESCE((SELECT MIN(id) FROM redemptions),0), '|',
              COALESCE((SELECT MAX(id) FROM redemptions),0))
    || ' ' || concat('STATE|reward_items|', (SELECT COUNT(*) FROM reward_items), '|',
              COALESCE((SELECT SUM(id) FROM reward_items),0), '|',
              COALESCE((SELECT MIN(id) FROM reward_items),0), '|',
              COALESCE((SELECT MAX(id) FROM reward_items),0))
    || ' GOLD|daily_rows=' || (SELECT COUNT(*) FROM d)
    || '|earned='    || COALESCE((SELECT SUM(earned) FROM d),0)
    || '|redeemed='  || COALESCE((SELECT SUM(redeemed) FROM d),0)
    || '|expired='   || COALESCE((SELECT SUM(expired) FROM d),0)
    || '|net='       || COALESCE((SELECT SUM(net) FROM d),0)
    || '|funnel_rows='    || (SELECT COUNT(*) FROM (SELECT DISTINCT item_id, fulfillment, status FROM f) x)
    || '|expiring_rows='  || (SELECT COUNT(*) FROM e)
    || '|top_rows='       || (SELECT COUNT(*) FROM (SELECT DISTINCT item_id FROM redemptions) t);
SQL
}

kafka_latest_offset() {
  "${COMPOSE[@]}" exec -T kafka /opt/kafka/bin/kafka-get-offsets.sh \
    --bootstrap-server localhost:9092 --topic rewards.public.point_ledger --time latest 2>/dev/null \
    | tail -1 | awk -F: '{print $NF}'
}

connector_running() {
  curl -sf "http://localhost:${CONNECT_PORT}/connectors/rewards-cdc/status" 2>/dev/null \
    | grep -q '"state":"RUNNING"'
}

connector_state() { curl -sf "http://localhost:${CONNECT_PORT}/connectors/rewards-cdc/status" 2>/dev/null || true; }

slot_active() {
  psql_exec -tA -c "SELECT active FROM pg_replication_slots WHERE slot_name = 'rewards_slot'" | head -1
}

# extract the post-restart first batch/cycle number from the fresh container logs
# max committed batch/cycle from the checkpoint state on MinIO (ground truth)
mc_max_commit() {  # $1: checkpoint path below spark-checkpoints, e.g. silver/point_ledger
  # credentials reach the minio-init container via compose interpolation of
  # analytics/.env (service definition) — never via -e from the shell
  docker compose --env-file "$ROOT/analytics/.env" -f "$ROOT/analytics/docker-compose.yml" \
    --profile analytics run --rm \
    --entrypoint /bin/bash minio-init -c '
      mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
      mc ls "local/spark-checkpoints/'"$1"'/commits/" 2>/dev/null | awk "{print \$NF}" | grep -oE "[0-9]+" | sort -n | tail -1'
}

first_post_restart_batch() {  # $1: grep pattern (e.g. '\[point_ledger\] batch' or '\[gold\] cycle')
  docker logs --since "${RESTART_TS}" analytics-spark 2>&1 \
    | grep -o "$1 [0-9]*" | grep -o '[0-9]*$' | head -1
}

declare -a FAILURES
fail() { echo "[restart-check] FAIL: $*"; FAILURES+=("$*"); }
ok()   { echo "[restart-check] ok:   $*"; }

# --- cleanup trap: leave no marker rows behind --------------------------------
cleanup() {
  psql_exec >/dev/null 2>&1 <<'SQL' || true
DELETE FROM point_ledger WHERE reason LIKE 'restart-marker-kan17-%';
DELETE FROM users WHERE email = 'demo.kan17-marker@demo.invalid';
SQL
}
trap cleanup EXIT

# --- 0. preconditions ---------------------------------------------------------
echo "[restart-check] run id: $RUN_ID"
for svc in kafka kafka-connect minio spark; do
  if ! "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -qx "$svc"; then
    echo "[restart-check] FATAL: analytics service '$svc' is not running —" \
         "bring the full stack up first (see analytics/README.md)." >&2
    exit 2
  fi
done
if ! connector_state | grep -q rewards-cdc; then
  echo "[restart-check] FATAL: rewards-cdc connector not registered — run" \
       "./analytics/connect/register-connector.sh first." >&2
  exit 2
fi

# marker user (dedicated, demo-namespace; removed again by the EXIT trap)
psql_exec -q -c "
INSERT INTO users (display_name, gender, date_of_birth, is_onboarded, email)
VALUES ('Restart Check Marker (KAN-17)', 'prefer not to say', DATE '1990-01-01', true, '$MARKER_EMAIL')
ON CONFLICT (lower(email)) DO NOTHING;"

MARKER_PRE="restart-marker-kan17-$RUN_ID-pre"       # (placeholders; each pass overrides)
MARKER_POST="restart-marker-kan17-$RUN_ID-post"

overall_rc=0

run_pass() {  # $1: graceful | abrupt
  local mode="$1"
  # marker reasons are unique per PASS (and per run) — each pass asserts its
  # own exactly-once rows without colliding with earlier passes' markers
  local MARKER_PRE="restart-marker-kan17-$RUN_ID-${mode}-pre"
  local MARKER_POST="restart-marker-kan17-$RUN_ID-${mode}-post"
  echo "==================================================================="
  echo "[restart-check] PASS '$mode': baseline -> stop -> restart -> verify"
  echo "==================================================================="

  # -- wait for a converged starting point ------------------------------------
  local deadline=$((SECONDS + CONVERGENCE_TIMEOUT_S)) src sil ok=1
  while :; do
    src="$(source_state_sql | psql_exec -tA | tr '\n' ' ' | xargs)" || src=""
    sil="$(spark_query "$(check_state_sql)" | grep -E '^(STATE|GOLD)' | tr '\n' ' ' | xargs)" || sil=""
    if [[ -n "$src" && -n "$sil" ]]; then
      local src_state sil_state src_gold sil_gold
      src_state="$(grep -o 'STATE|[^ ]*' <<<"$src" | sort | tr '\n' ' ' | xargs)"
      src_gold="$(grep -o 'GOLD|[^ ]*' <<<"$src" | head -1)"
      sil_state="$(grep -o 'STATE|[^ ]*' <<<"$sil" | sort | tr '\n' ' ' | xargs)"
      sil_gold="$(grep -o 'GOLD|[^ ]*' <<<"$sil" | head -1)"
      if [[ -n "$src_state" && "$src_state" == "$sil_state" && "$src_gold" == "$sil_gold" ]]; then
        break
      fi
    fi
    if (( SECONDS > deadline )); then
      echo "[restart-check] stack did not converge before the '$mode' pass —" >&2
      echo "  source : $src" >&2; echo "  silver : $sil" >&2
      fail "[$mode] stack not converged at baseline"
      ok=0; break
    fi
    sleep "$POLL_INTERVAL_S"
  done
  ((ok)) || return 0

  # -- baseline ---------------------------------------------------------------
  local offset_before batch_pat_ledger batch_gold
  offset_before="$(kafka_latest_offset)"
  batch_pat_ledger="$(docker logs analytics-spark 2>&1 | grep -o '\[point_ledger\] batch [0-9]*' | grep -o '[0-9]*$' | sort -n | tail -1)"
  batch_gold="$(docker logs analytics-spark 2>&1 | grep -o '\[gold\] cycle [0-9]*' | grep -o '[0-9]*$' | sort -n | tail -1)"
  # ground truth: last COMMITTED batch/cycle per checkpoint (MinIO state)
  pre_silver_commit="$(mc_max_commit silver/point_ledger)"
  pre_gold_commit="$(mc_max_commit gold/refresh)"
  echo "[restart-check] baseline: source/silver states equal; kafka offset(point_ledger)=$offset_before; silver last batch=${batch_pat_ledger:-none}; gold last cycle=${batch_gold:-none}"

  # -- in-flight event, committed moments BEFORE the stop ----------------------
  psql_exec -q -c "INSERT INTO point_ledger (user_id, delta, reason) \
     SELECT id, 7, '$MARKER_PRE' FROM users WHERE email = '$MARKER_EMAIL';"
  echo "[restart-check] committed in-flight marker '$MARKER_PRE'"

  # -- stop -------------------------------------------------------------------
  RESTART_TS="$(date -u +%Y-%m-%dT%H:%M:%S)"
  if [[ "$mode" == "graceful" ]]; then
    # AC-3 pins `down` (NOT -v — that would wipe state; reset is a separate,
    # explicit runbook action). Named volumes keep kafka offsets, MinIO
    # checkpoints/lake and connector state across the container removal.
    "${COMPOSE[@]}" down >/dev/null 2>&1 || "${COMPOSE[@]}" down >/dev/null
    echo "[restart-check] graceful 'compose down' done (volumes kept)"
  else
    docker kill analytics-kafka analytics-kafka-connect analytics-minio analytics-spark >/dev/null
    echo "[restart-check] SIGKILLed kafka, kafka-connect, minio, spark"
  fi

  # -- app-DB activity during analytics downtime (must appear exactly once) ----
  psql_exec -q -c "INSERT INTO point_ledger (user_id, delta, reason) \
     SELECT id, 11, '$MARKER_POST' FROM users WHERE email = '$MARKER_EMAIL';"
  echo "[restart-check] committed downtime marker '$MARKER_POST'"

  # -- restart ----------------------------------------------------------------
  "${COMPOSE[@]}" up -d >/dev/null 2>&1 || "${COMPOSE[@]}" up -d

  local waited=0
  while (( waited < 300 )); do
    if connector_running; then break; fi
    sleep 5; waited=$((waited + 5))
  done
  if ! connector_running; then
    fail "[$mode] rewards-cdc connector not RUNNING within 300 s of restart"
    return 0
  fi
  ok "[$mode] rewards-cdc connector RUNNING after restart (offsets persisted, task resumed)"
  # poll the slot briefly: Debezium acquires it during task startup, which can
  # lag the RUNNING status flip by a few seconds (same flakiness class as the
  # checkpoint assertion — rework loop 2 self-review)
  local slot_ok=0 waited2=0
  while (( waited2 < 60 )); do
    if [[ "$(slot_active)" == "t" ]]; then slot_ok=1; break; fi
    sleep 5; waited2=$((waited2 + 5))
  done
  if [[ "$slot_ok" == 1 ]]; then
    ok "[$mode] rewards_slot replication slot active (Debezium resumed, not re-created)"
  else
    fail "[$mode] rewards_slot not active within 60 s of restart"
  fi

  # -- wait for convergence ----------------------------------------------------
  deadline=$((SECONDS + CONVERGENCE_TIMEOUT_S))
  sil=""
  while :; do
    src="$(source_state_sql | psql_exec -tA | tr '\n' ' ' | xargs)" || src=""
    sil="$(spark_query "$(check_state_sql)" | grep -E '^(STATE|GOLD|MARKER|DUP)' | tr '\n' ' ' | xargs)" || sil=""
    if [[ -n "$src" && -n "$sil" ]]; then
      local src_state src_gold sil_state sil_gold
      src_state="$(grep -o 'STATE|[^ ]*' <<<"$src" | sort | tr '\n' ' ' | xargs)"
      src_gold="$(grep -o 'GOLD|[^ ]*' <<<"$src" | head -1)"
      sil_state="$(grep -o 'STATE|[^ ]*' <<<"$sil" | sort | tr '\n' ' ' | xargs)"
      sil_gold="$(grep -o 'GOLD|[^ ]*' <<<"$sil" | head -1)"
      if [[ "$src_state" == "$sil_state" && "$src_gold" == "$sil_gold" ]]; then
        ok "[$mode] silver counts/checksums == source exactly; gold == reference aggregates"
        break
      fi
    fi
    if (( SECONDS > deadline )); then
      echo "  source: $src" >&2; echo "  silver: $sil" >&2
      fail "[$mode] silver/gold did not converge to the source state within ${CONVERGENCE_TIMEOUT_S}s"
      break
    fi
    sleep "$POLL_INTERVAL_S"
  done

  # -- duplicate-PK + exactly-once marker checks -------------------------------
  for d in $(grep -o 'DUP|[^ ]*' <<<"$sil"); do
    [[ "$(cut -d'|' -f3 <<<"$d")" == "0" ]] || fail "[$mode] duplicate PKs in silver: $d"
  done
  grep -q "MARKER|pre|1|post|1" <<<"$sil" \
    && ok "[$mode] in-flight + downtime markers each appear EXACTLY once in silver (MERGE dedupe held)" \
    || fail "[$mode] marker rows not exactly-once in silver (expected MARKER|pre|1|post|1, got: $(grep -o 'MARKER|[^ ]*' <<<"$sil" | head -1))"

  # -- no fresh re-snapshot: topic offset growth must stay tiny ----------------
  local offset_after growth
  offset_after="$(kafka_latest_offset)"
  if [[ -n "$offset_before" && -n "$offset_after" ]]; then
    growth=$((offset_after - offset_before))
    if (( growth >= 0 && growth < OFFSET_GROWTH_BUDGET )); then
      ok "[$mode] Kafka offsets resumed (topic growth across restart: $growth messages << re-snapshot budget)"
    else
      fail "[$mode] Kafka offset growth $growth >= budget $OFFSET_GROWTH_BUDGET — looks like a fresh re-snapshot"
    fi
  else
    fail "[$mode] could not read Kafka offsets (before='$offset_before' after='$offset_after')"
  fi

  # -- Spark resumed from checkpoints, not a fresh read -------------------------
  # Invariant (KAN-17 rework loop 2): the checkpoint state on MinIO is the
  # ground truth. A SIGKILL can kill a batch mid-flight: Spark legitimately
  # restores from the last COMMITTED checkpoint and REPLAYS the in-flight
  # batch(es) (idempotent - MERGE dedupe by (pk, source.ts_ms, source.lsn),
  # proven by the exactly-once and silver==source checks above), so the first
  # PRINTED post-restart batch/cycle may be below the last printed baseline
  # number and log arithmetic is not a reliable window. Robust checks:
  #   (1) the highest COMMITTED batch/cycle on MinIO after the restart is
  #       >= the highest committed before the stop (checkpoint never lost);
  #   (2) the first PRINTED post-restart batch/cycle is non-zero (a fresh
  #       read would restart the numbering at 0).
  local nb ng post_silver_commit post_gold_commit
  nb="$(first_post_restart_batch '\[point_ledger\] batch')"
  ng="$(first_post_restart_batch '\[gold\] cycle')"
  post_silver_commit="$(mc_max_commit silver/point_ledger)"
  post_gold_commit="$(mc_max_commit gold/refresh)"
  if [[ -n "$post_silver_commit" && -n "$pre_silver_commit" \
        && "$post_silver_commit" -ge "$pre_silver_commit" && "$nb" =~ ^[0-9]+$ && "$nb" -gt 0 ]]; then
    ok "[$mode] silver job resumed from checkpoint (committed $pre_silver_commit -> $post_silver_commit; first printed batch: $nb)"
  else
    fail "[$mode] no evidence of silver checkpoint restore (committed before=$pre_silver_commit after=$post_silver_commit; first printed batch='$nb')"
  fi
  if [[ -n "$post_gold_commit" && -n "$pre_gold_commit" \
        && "$post_gold_commit" -ge "$pre_gold_commit" && "$ng" =~ ^[0-9]+$ && "$ng" -gt 0 ]]; then
    ok "[$mode] gold job resumed from checkpoint (committed $pre_gold_commit -> $post_gold_commit; first printed cycle: $ng)"
  else
    fail "[$mode] no evidence of gold checkpoint restore (committed before=$pre_gold_commit after=$post_gold_commit; first printed cycle='$ng')"
  fi
}

run_pass graceful
run_pass abrupt

echo "==================================================================="
if (( ${#FAILURES[@]} == 0 )); then
  echo "[restart-check] ALL CHECKS PASSED — the full analytics-stack restart is lossless"
  echo "                (graceful + abrupt SIGKILL), in-flight and downtime events"
  echo "                appear exactly once, offsets/checkpoints resumed."
  exit 0
else
  echo "[restart-check] ${#FAILURES[@]} check(s) FAILED:"
  printf '  - %s\n' "${FAILURES[@]}"
  exit 1
fi
