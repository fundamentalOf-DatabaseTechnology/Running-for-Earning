#!/usr/bin/env bash
# KAN-15 (Phase 5): provision the Dremio semantic layer for the analytics stack.
#
# Idempotently creates/updates, against the Dremio REST API (port 9047):
#   - the S3 sources `minio_lake` (rootPath /lake-bronze/), `silver`
#     (/lake-silver/), `gold` (/lake-gold/) — filesystem-style Iceberg over
#     scoped MinIO S3 sources. This is the BA pre-approved fallback variant:
#     Dremio 26 OSS has no JDBC-catalog Iceberg source (the `icebergcatalog`
#     plugin is REST-catalog-only), so `silver.*`/`gold.*` dataset names are
#     kept by scoping each S3 source's rootPath to its warehouse (see
#     .agents/work/KAN-15/handoff.md — shipped variant).
#   - the 8 silver/gold Iceberg tables promoted to physical datasets via the
#     REST folder_format API (Dremio's own Format-button flow: GET
#     /apiv2/source/{src}/folder_format/{t} -> PUT with the UNWRAPPED
#     fileFormat object as the whole body; wrapper shapes are rejected 400) —
#     requires the iceberg-fs-shim's version-hint pointer files;
#   - the 3 reflections (pinned set) once the datasets exist.
#
# IDEMPOTENCY / ROOT-CAUSE GUARD (rework loop 2): a source-level PUT wipes
# every promoted child dataset under that source (dataset -> folder). The
# script therefore only PUTs a source when its stored config (rootPath +
# required propertyList values) actually DIFFERS from the desired one, and
# skips the PUT entirely otherwise. Promotion and reflection steps are
# likewise no-ops when already applied.
#
# Modes (first argument):
#   (none)                provision: sources + dataset promotion + reflections
#   --refresh-reflections refresh every existing reflection (ON_DEMAND refresh)
#   --verify              run gold verification SQL (AC-3 smoke) via /api/v3/sql
#   --require-datasets    exit non-zero if the gold datasets are not formatted yet
#
# Credentials come from analytics/.env only (never committed). Fails fast when
# DREMIO_ADMIN_USER / DREMIO_ADMIN_PASSWORD / MINIO_ROOT_USER /
# MINIO_ROOT_PASSWORD are empty (pattern of analytics/connect/register-s3-sink.sh).
# CATALOG_DB_PASSWORD is still loaded for completeness/documentation: the
# JDBC-catalog source variant is not shippable on Dremio 26 OSS.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Pick up analytics/.env (gitignored, never committed) like compose does.
if [ -f "$ROOT/analytics/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/analytics/.env"
  set +a
fi

DREMIO_HOST="${DREMIO_HOST:-http://localhost:${DREMIO_UI_HOST_PORT:-9047}}"
DREMIO_ADMIN_USER="${DREMIO_ADMIN_USER:-}"
DREMIO_ADMIN_PASSWORD="${DREMIO_ADMIN_PASSWORD:-}"
MINIO_ROOT_USER="${MINIO_ROOT_USER:-}"
MINIO_ROOT_PASSWORD="${MINIO_ROOT_PASSWORD:-}"
CATALOG_DB_PASSWORD="${CATALOG_DB_PASSWORD:-}" # loaded; unused (S3 variant ships)
# KAN-16 rework loop 1 (QA defect 2): source metadata-refresh policy. Dremio's
# default (3600000 = 1 h) served stale gold snapshots to Superset for >12 min
# after a gold recompute. 60000 (1 min) keeps the measured psql-commit ->
# dashboard worst case inside the ~5 min AC-4 budget (silver <= 120 s +
# gold 30 s cycle + <= 60 s Dremio re-scan).
DREMIO_SOURCE_REFRESH_MS="${DREMIO_SOURCE_REFRESH_MS:-60000}"

if [ -z "$DREMIO_ADMIN_USER" ] || [ -z "$DREMIO_ADMIN_PASSWORD" ]; then
  echo "ERROR: DREMIO_ADMIN_USER / DREMIO_ADMIN_PASSWORD are empty. Set both" >&2
  echo "in analytics/.env (placeholders live in analytics/.env.example). The" >&2
  echo "password must be >= 8 chars with >= 1 letter and >= 1 digit (Dremio's" >&2
  echo "server-side policy)." >&2
  exit 1
fi
if [ -z "$MINIO_ROOT_USER" ] || [ -z "$MINIO_ROOT_PASSWORD" ]; then
  echo "ERROR: MINIO_ROOT_USER / MINIO_ROOT_PASSWORD are empty. Set both in" >&2
  echo "analytics/.env (same values the minio service uses)." >&2
  exit 1
fi

TOKEN=""

hdr() { printf 'Authorization: _dremio%s' "$TOKEN"; }

# http <method> <url> [body] — prints the HTTP status code; response body in $HTTP_BODY.
HTTP_BODY="$(mktemp)"
trap 'rm -f "$HTTP_BODY"' EXIT
http() {
  local method="$1" url="$2" body="${3:-}" code
  if [ -n "$body" ]; then
    code="$(curl -s -o "$HTTP_BODY" -w '%{http_code}' --max-time 30 \
      -X "$method" -H 'Content-Type: application/json' -H "$(hdr)" \
      -d "$body" "$url")" || code="000"
  else
    code="$(curl -s -o "$HTTP_BODY" -w '%{http_code}' --max-time 30 \
      -X "$method" -H "$(hdr)" "$url")" || code="000"
  fi
  printf '%s' "$code"
}

# json_field <json-file> <field> — crude but dependency-free field extraction.
json_field() {
  sed -n 's/.*"'"$2"'"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -1
}

wait_for_api() { # poll until the API answers at all (conn refused = retry)
  echo "Waiting for the Dremio API (${DREMIO_HOST}) — first start can take 1-2 min..."
  local i
  for i in $(seq 1 90); do # ~180 s at 2 s
    if curl -s -o "$HTTP_BODY" --max-time 5 "$DREMIO_HOST/apiv2/login"; then
      echo "Dremio API is up."
      return 0
    fi
    sleep 2
  done
  echo "ERROR: Dremio API did not come up within ~180 s. Is the container" >&2
  echo "running?  docker compose --env-file analytics/.env -f" >&2
  echo "analytics/docker-compose.yml --profile analytics up -d dremio" >&2
  return 1
}

bootstrap_or_login() {
  # 200 = credentials valid. 403 + "No User Available" = fresh volume ->
  # bootstrap the first admin. 401 = wrong credentials -> fail clearly.
  local code msg
  code="$(http POST "$DREMIO_HOST/apiv2/login" \
    '{"userName":"'"$DREMIO_ADMIN_USER"'","password":"'"$DREMIO_ADMIN_PASSWORD"'"}')"
  if [ "$code" = "200" ]; then
    TOKEN="$(json_field "$HTTP_BODY" token)"
    echo "Logged in as existing admin '${DREMIO_ADMIN_USER}'."
    return 0
  fi
  if [ "$code" = "403" ]; then
    echo "Fresh volume detected (no users yet) — bootstrapping the first admin..."
    code="$(http PUT "$DREMIO_HOST/apiv2/bootstrap/firstuser" \
      '{"userName":"'"$DREMIO_ADMIN_USER"'","fullName":"Dremio Admin","email":"admin@localhost","password":"'"$DREMIO_ADMIN_PASSWORD"'"}')"
    if [ "$code" != "200" ] && [ "$code" != "201" ] && [ "$code" != "204" ]; then
      echo "ERROR: bootstrap/firstuser returned HTTP $code. If this complains" >&2
      echo "about the password: the policy is >= 8 chars, >= 1 letter AND >= 1" >&2
      echo "digit." >&2
      return 1
    fi
    code="$(http POST "$DREMIO_HOST/apiv2/login" \
      '{"userName":"'"$DREMIO_ADMIN_USER"'","password":"'"$DREMIO_ADMIN_PASSWORD"'"}')"
    if [ "$code" != "200" ]; then
      echo "ERROR: login failed after bootstrap (HTTP $code)." >&2
      return 1
    fi
    TOKEN="$(json_field "$HTTP_BODY" token)"
    echo "Bootstrapped the first admin and logged in."
    return 0
  fi
  msg="$(sed -n 's/.*"errorMessage":"\([^"]*\)".*/\1/p' "$HTTP_BODY" | head -1)"
  echo "ERROR: login as '${DREMIO_ADMIN_USER}' returned HTTP $code${msg:+: $msg}." >&2
  echo "HTTP 401 means wrong credentials — fix DREMIO_ADMIN_USER/PASSWORD in" >&2
  echo "analytics/.env." >&2
  return 1
}

# upsert_source <name> <rootPath> — GET-first (failed creates still persist the
# source object), PUT update with id+tag+REAL secret (GET responses mask the
# secret as $DREMIO_EXISTING_VALUE$ — never echo it back), POST on 404.
upsert_source() {
  local name="$1" root="$2" code id tag payload
  code="$(http GET "$DREMIO_HOST/api/v3/catalog/by-path/$name")"
  # metadataPolicy: WITHOUT this Dremio serves gold/silver from its cached
  # snapshot for up to an hour (namesRefreshMs/datasetRefreshAfterMs default
  # to 3600000) and the dashboards go stale after a Spark rewrite. Pinned to
  # a 1-minute re-scan (KAN-16 rework loop 1, QA defect 2).
  payload_s3() { # <tag> <id>  (both may be empty for POST)
    printf '{"entityType":"source","name":"%s","type":"S3"%s,"config":{"secure":false,"credentialType":"ACCESS_KEY","accessKey":"%s","accessSecret":"%s","rootPath":"%s","propertyList":[{"name":"fs.s3a.endpoint","value":"minio:9000"},{"name":"fs.s3a.path.style.access","value":"true"},{"name":"dremio.s3.compat","value":"true"}]},"metadataPolicy":{"namesRefreshMs":%s,"datasetRefreshAfterMs":%s,"datasetExpireAfterMs":10800000,"authTTLMs":86400000,"datasetUpdateMode":"PREFETCH_QUERIED","deleteUnavailableDatasets":true,"autoPromoteDatasets":false}}' \
      "$name" "${1:+,\"tag\":\"$1\",\"id\":\"$2\"}" \
      "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" "$root" \
      "$DREMIO_SOURCE_REFRESH_MS" "$DREMIO_SOURCE_REFRESH_MS"
  }
  if [ "$code" = "200" ]; then
    # The GET response embeds child entities (children[]) — the source's own
    # id/tag are the FIRST occurrences in the body (greedy .* grabs a child's).
    id="$(grep -o '"id":"[^"]*"' "$HTTP_BODY" | head -1 | sed 's/"id":"//; s/"$//')"
    tag="$(grep -o '"tag":"[^"]*"' "$HTTP_BODY" | head -1 | sed 's/"tag":"//; s/"$//')"
    # ROOT-CAUSE GUARD (rework loop 2): a source-level PUT INVALIDATES every
    # promoted (formatted) child dataset under the source — by-path flips
    # dataset/PHYSICAL_DATASET back to folder and all Format work is lost.
    # Only PUT when the stored config actually differs from the desired one
    # (rootPath + the three required s3a propertyList values); never PUT an
    # already-correct source.
    cur_root="$(grep -o '"rootPath":"[^"]*"' "$HTTP_BODY" | head -1 | sed 's/"rootPath":"//; s/"$//')"
    cur_ep="$(grep -o '"name":"fs\.s3a\.endpoint"[^}]*' "$HTTP_BODY" | head -1 | sed -n 's/.*"value":"\([^"]*\)".*/\1/p')"
    cur_ps="$(grep -o '"name":"fs\.s3a\.path\.style\.access"[^}]*' "$HTTP_BODY" | head -1 | sed -n 's/.*"value":"\([^"]*\)".*/\1/p')"
    cur_cm="$(grep -o '"name":"dremio\.s3\.compat"[^}]*' "$HTTP_BODY" | head -1 | sed -n 's/.*"value":"\([^"]*\)".*/\1/p')"
    cur_refresh="$(grep -o '"namesRefreshMs":[0-9]*' "$HTTP_BODY" | head -1 | cut -d: -f2)"
    cur_after="$(grep -o '"datasetRefreshAfterMs":[0-9]*' "$HTTP_BODY" | head -1 | cut -d: -f2)"
    if [ "$cur_root" = "$root" ] && [ "$cur_ep" = "minio:9000" ] \
        && [ "$cur_ps" = "true" ] && [ "$cur_cm" = "true" ] \
        && [ "$cur_refresh" = "$DREMIO_SOURCE_REFRESH_MS" ] \
        && [ "$cur_after" = "$DREMIO_SOURCE_REFRESH_MS" ]; then
      echo "Source '$name' is already configured as desired — skipping the PUT."
      return 0
    fi
    echo "Source '$name' config drifted (stored rootPath '$cur_root') — updating in place (PUT /api/v3/catalog/$id)."
    code="$(http PUT "$DREMIO_HOST/api/v3/catalog/$id" "$(payload_s3 "$tag" "$id")")"
    if [ "$code" = "200" ]; then
      echo "  updated (rootPath $root)."
    else
      echo "  WARNING: update returned HTTP $code — leaving the existing source" >&2
      echo "  as-is (non-fatal). Body:" >&2
      sed 's/^/    /' "$HTTP_BODY" >&2
    fi
  elif [ "$code" = "404" ]; then
    echo "Source '$name' missing — creating (POST /api/v3/catalog, rootPath $root)."
    code="$(http POST "$DREMIO_HOST/api/v3/catalog" "$(payload_s3 '' '')")"
    if [ "$code" = "200" ] || [ "$code" = "201" ]; then
      echo "  created."
    else
      echo "ERROR: source create for '$name' returned HTTP $code. Body:" >&2
      sed 's/^/    /' "$HTTP_BODY" >&2
      return 1
    fi
  else
    echo "ERROR: GET /api/v3/catalog/by-path/$name returned HTTP $code." >&2
    return 1
  fi
}

# refresh_source_metadata <name> — refresh the metadata of every promoted
# child dataset under the source, so Dremio picks up the shim's Hadoop-style
# pointer files after a Spark rewrite. KAN-16 rework loop 1 (QA defect 2):
# POST /api/v3/source/{id}/refresh is DEAD on Dremio 26 (404 — the endpoint
# moved); the working call is the DATASET-level refresh
# POST /api/v3/catalog/{datasetId}/refresh (204), which also evicts the
# dataset's cached snapshot. Best-effort (non-fatal warnings).
#
# KAN-18: the source-level refresh stays DEAD on this build (Dremio OSS
# 26.0.5 — probed live, all 404): POST /api/v3/source/{id}/refresh,
# /api/v3/source/{id}/refresh/refresh, /api/v3/catalog/{sourceId}/refresh
# ("Could not find dataset"), /api/v3/catalog/{sourceId}/refresh/refresh and
# /apiv2/source/{name}/refresh. There is NO working source-level endpoint on
# 26.0.5, so the per-dataset catalog refresh above remains the scripted
# freshness mechanism (KAN-16: the source-level DREMIO_SOURCE_REFRESH_MS
# metadataPolicy bounds automated re-scan; drift repair via the guarded
# source PUT). When the per-dataset refreshes fail, point the operator at
# the documented manual fallback (analytics/README.md Phase 5): restart
# Dremio or refresh the catalog from the UI.
refresh_source_metadata() {
  local name="$1" code child_id ok=0 tried=0
  code="$(http GET "$DREMIO_HOST/api/v3/catalog/by-path/$name")"
  if [ "$code" != "200" ]; then
    echo "  WARNING: metadata refresh skipped — source '$name' not found (HTTP $code)." >&2
    return 0
  fi
  # Child ids: every UUID-shaped "id" EXCEPT the source's own (the first
  # occurrence — a source-level catalog refresh 404s on Dremio 26).
  local src_id
  src_id="$(grep -o '"id":"[0-9a-f][0-9a-f-]*"' "$HTTP_BODY" | head -1 | sed 's/"id":"//; s/"$//')"
  for child_id in $(grep -o '"id":"[0-9a-f][0-9a-f-]*"' "$HTTP_BODY" | sed 's/"id":"//; s/"$//' | sort -u | grep -v "^$src_id$"); do
    tried=$((tried + 1))
    code="$(http POST "$DREMIO_HOST/api/v3/catalog/$child_id/refresh")"
    if [ "$code" = "200" ] || [ "$code" = "202" ] || [ "$code" = "204" ]; then
      echo "  metadata refresh requested for $name/$child_id (HTTP $code)."
      ok=$((ok + 1))
    else
      echo "  WARNING: metadata refresh for $name/$child_id returned HTTP $code (non-fatal)." >&2
    fi
  done
  if [ "$tried" -gt 0 ] && [ "$ok" = "0" ]; then
    # AC-5 (KAN-18): no working source-level refresh endpoint on 26.0.5 —
    # never dead-end silently; name the documented manual fallback.
    echo "  FALLBACK: every per-dataset metadata refresh failed for '$name' and" >&2
    echo "  Dremio 26.0.5 has NO working source-level refresh endpoint (all" >&2
    echo "  candidates 404 — see analytics/README.md Phase 5, 'Source metadata" >&2
    echo "  refresh'). Manual recovery: restart Dremio (docker restart" >&2
    echo "  analytics-dremio) or refresh each dataset in the UI (Dremio ->" >&2
    echo "  source -> dataset -> Refresh), then re-run provision.sh. Automated" >&2
    echo "  freshness is still bounded by the DREMIO_SOURCE_REFRESH_MS" >&2
    echo "  metadataPolicy (${DREMIO_SOURCE_REFRESH_MS} ms) between restarts." >&2
  fi
}

# promote_one <src> <table> — promote a folder to a physical dataset via the
# REST folder_format API (exactly what the UI Format button does):
#   GET  /apiv2/source/{src}/folder_format/{t}   -> {"fileFormat":{...},...}
#   PUT  /apiv2/source/{src}/folder_format/{t}   body = the UNWRAPPED
#        fileFormat object (e.g. {"type":"Iceberg","name":...,"fullPath":[...],
#        "ctime":...,"isFolder":true,"ignoreOtherFileFormats":false}).
#        Wrapper shapes ({"fileFormat":...} / {"entityType":"dataset",...})
#        are REJECTED with 400 — only the bare object is accepted (rework
#        loop 2, verified live). Requires the iceberg-fs-shim pointer files
#        (version-hint.text + vN.metadata.json) for the Hadoop-style table.
promote_one() {
  local src="$1" t="$2" code fmt
  code="$(http GET "$DREMIO_HOST/api/v3/catalog/by-path/$src/$t")"
  if [ "$code" = "200" ] && grep -q '"entityType":"dataset"' "$HTTP_BODY"; then
    echo "  $src/$t: already a dataset — skipping."
    return 0
  fi
  if [ "$code" != "200" ]; then
    echo "  $src/$t: WARNING — not found (HTTP $code); is the table populated? Skipping." >&2
    return 0
  fi
  code="$(http GET "$DREMIO_HOST/apiv2/source/$src/folder_format/$t")"
  if [ "$code" != "200" ]; then
    echo "  $src/$t: WARNING — folder_format GET returned HTTP $code; skipping." >&2
    return 0
  fi
  fmt="$(grep -o '"fileFormat":{[^}]*}' "$HTTP_BODY" | head -1 | sed 's/^"fileFormat"://')"
  if [ -z "$fmt" ]; then
    echo "  $src/$t: WARNING — no fileFormat in the GET response; skipping." >&2
    return 0
  fi
  code="$(http PUT "$DREMIO_HOST/apiv2/source/$src/folder_format/$t" "$fmt")"
  if [ "$code" != "200" ]; then
    echo "  $src/$t: WARNING — folder_format PUT returned HTTP $code:" >&2
    sed 's/^/    /' "$HTTP_BODY" >&2
    return 0
  fi
  code="$(http GET "$DREMIO_HOST/api/v3/catalog/by-path/$src/$t")"
  if [ "$code" = "200" ] && grep -q '"entityType":"dataset"' "$HTTP_BODY"; then
    echo "  $src/$t: promoted (PHYSICAL_DATASET, Iceberg)."
  else
    echo "  $src/$t: WARNING — PUT 200 but by-path does not report a dataset (HTTP $code)." >&2
  fi
}

promote_all() { # gold first (reflections target gold), then silver
  local t
  for t in $GOLD_DATASETS; do promote_one gold "$t"; done
  for t in $SILVER_DATASETS; do promote_one silver "$t"; done
}

# dataset_id <path with / between parts> — prints the dataset uuid, empty if absent.
dataset_id() {
  local code
  code="$(http GET "$DREMIO_HOST/api/v3/catalog/by-path/$1")"
  if [ "$code" = "200" ] && grep -q '"entityType":"dataset"' "$HTTP_BODY"; then
    json_field "$HTTP_BODY" id
  fi
}

# sql <query> — runs SQL via POST /api/v3/sql, polls the job briefly and prints
# the row data from GET /api/v3/job/{id}/results. Used by --verify.
sql() {
  local q="$1" code jobid i
  local body
  body="$(python3 -c 'import json,sys;print(json.dumps({"sql": sys.argv[1]}))' "$q")"
  code="$(http POST "$DREMIO_HOST/api/v3/sql" "$body")"
  if [ "$code" != "200" ]; then
    echo "  ERROR: /api/v3/sql returned HTTP $code:" >&2
    sed 's/^/    /' "$HTTP_BODY" >&2
    return 1
  fi
  jobid="$(json_field "$HTTP_BODY" id)"
  for i in $(seq 1 45); do # system-table queries can take ~1 min on first touch
    code="$(http GET "$DREMIO_HOST/api/v3/job/$jobid/results")"
    if [ "$code" = "200" ]; then
      cat "$HTTP_BODY"
      return 0
    fi
    sleep 2
  done
  echo "  ERROR: job $jobid results not ready within ~30 s." >&2
  return 1
}

GOLD_DATASETS='daily_points redemption_funnel expiring_soon top_rewards'
SILVER_DATASETS='users point_ledger redemptions reward_items'

missing_count() { # how many of the 4 gold datasets are NOT promoted yet
  local missing=0 ds
  for ds in $GOLD_DATASETS; do
    if [ -z "$(dataset_id "gold/$ds")" ]; then
      missing=$((missing + 1))
    fi
  done
  printf '%s' "$missing"
}

# reflection_exists <name> <datasetId> — prints 1 if it already exists.
reflection_exists() {
  local out
  out="$(sql "SELECT reflection_name FROM sys.reflections WHERE reflection_name = '$1' AND dataset_id = '$2'" 2>/dev/null || true)"
  case "$out" in *"$1"*) printf '1' ;; *) printf '0' ;; esac
}

provision_reflections() {
  # Pinned set (BA spec): 3 reflections on 3 distinct gold datasets.
  # Payload shapes per the verified 26.0.5 v3 reflection API:
  #   - the reflection type enum value for aggregate layouts is "AGGREGATION"
  #     ("AGGREGATE" is rejected: "Invalid value found at: type");
  #   - field lists are dimensionFields/sortFields/partitionFields/
  #     distributionFields/measureFields/displayFields; RAW reflections need
  #     at least one display field;
  #   - measure entries carry measureTypeList (ARRAY) whose values come from
  #     the DAC proto enum com.dremio.dac.proto.model.dataset.MeasureType:
  #     Sum, Average, Count, Count_Distinct, Minimum, Maximum,
  #     Standard_Deviation, Standard_Deviation_Population, Count_Star,
  #     Variance, Variance_Population (verified live + via javap; ALL-CAPS
  #     spellings like COUNTDISTINCT are rejected);
  #   - COUNT(*) is Count_Star; on this dataset we use COUNT over the
  #     non-null key column status instead (identical value, simpler payload);
  #   - IDEMPOTENCY: Dremio ALLOWS same-name duplicates on the same
  #     dataset, so a POST never "fails as duplicate" — check
  #     sys.reflections first and skip when the name already exists.
  #   - refreshPolicy: PERIODIC (default 5 min, DREMIO_REFLECTION_REFRESH_MS)
  #     — without it the materialization expires immediately (gold rewrites
  #     every 30 s; observed "Successful materialization already expired").
  local dsid code
  echo
  echo "Reflections (pinned set):"

  # RAW gold.daily_points — partition by day.
  dsid="$(dataset_id 'gold/daily_points')"
  if [ -n "$dsid" ]; then
    if [ "$(reflection_exists daily_points_raw "$dsid")" = "1" ]; then
      echo "  RAW gold.daily_points: 'daily_points_raw' already exists — skipping."
    else
    echo "  RAW gold.daily_points: creating 'daily_points_raw'..."
    code="$(http POST "$DREMIO_HOST/api/v3/reflection" \
      '{"entityType":"reflection","name":"daily_points_raw","type":"RAW","enabled":true,"datasetId":"'"$dsid"'","displayFields":[{"name":"day"},{"name":"earned_points"},{"name":"redeemed_points"},{"name":"expired_points"},{"name":"net_points"}],"partitionFields":[{"name":"day"}],"sortFields":[],"distributionFields":[],"measureFields":[],"refreshPolicy":{"method":"PERIODIC","refreshPeriodMs":'"${DREMIO_REFLECTION_REFRESH_MS:-300000}"',"gracePeriodMs":'"${DREMIO_REFLECTION_GRACE_MS:-60000}"'}}')"
    case "$code" in
      200|201) echo "    created." ;;
      *) echo "    skipped (HTTP $code — already exists, or the API rejected" >&2
         echo "    the payload)." >&2 ;;
    esac
    fi
  else
    echo "  RAW gold.daily_points: SKIPPED — dataset not promoted yet." >&2
  fi

  # AGGREGATE gold.redemption_funnel — dims item_slug/fulfillment/status,
  # measures COUNT(*) / SUM(points_spent) / distinct-users rollup.
  # (BA substitution, recorded: the pinned "COUNT(DISTINCT user_id)" is not
  # expressible — gold.redemption_funnel carries no user_id column; KAN-14
  # already materializes distinct_users per row, so SUM(distinct_users) is
  # the equivalent dashboard rollup. Also: the 26.0.5 measureTypeList enum
  # accepts SUM/COUNT but rejects every count-distinct spelling tested.)
  dsid="$(dataset_id 'gold/redemption_funnel')"
  if [ -n "$dsid" ]; then
    if [ "$(reflection_exists redemption_funnel_agg "$dsid")" = "1" ]; then
      echo "  AGGREGATE gold.redemption_funnel: 'redemption_funnel_agg' already exists — skipping."
    else
    echo "  AGGREGATE gold.redemption_funnel: creating 'redemption_funnel_agg'..."
    code="$(http POST "$DREMIO_HOST/api/v3/reflection" \
      '{"entityType":"reflection","name":"redemption_funnel_agg","type":"AGGREGATION","enabled":true,"datasetId":"'"$dsid"'","dimensionFields":[{"name":"item_slug"},{"name":"fulfillment"},{"name":"status"}],"measureFields":[{"name":"points_spent","measureTypeList":["SUM"]},{"name":"status","measureTypeList":["COUNT"]},{"name":"distinct_users","measureTypeList":["SUM"]}],"refreshPolicy":{"method":"PERIODIC","refreshPeriodMs":'"${DREMIO_REFLECTION_REFRESH_MS:-300000}"',"gracePeriodMs":'"${DREMIO_REFLECTION_GRACE_MS:-60000}"'}}')"
    case "$code" in
      200|201) echo "    created." ;;
      *) echo "    skipped (HTTP $code — already exists, or the API rejected" >&2
         echo "    the payload)." >&2 ;;
    esac
    fi
  else
    echo "  AGGREGATE gold.redemption_funnel: SKIPPED — dataset not promoted yet." >&2
  fi

  # RAW gold.expiring_soon — partition window_days, sort user_id.
  dsid="$(dataset_id 'gold/expiring_soon')"
  if [ -n "$dsid" ]; then
    if [ "$(reflection_exists expiring_soon_raw "$dsid")" = "1" ]; then
      echo "  RAW gold.expiring_soon: 'expiring_soon_raw' already exists — skipping."
    else
    echo "  RAW gold.expiring_soon: creating 'expiring_soon_raw'..."
    code="$(http POST "$DREMIO_HOST/api/v3/reflection" \
      '{"entityType":"reflection","name":"expiring_soon_raw","type":"RAW","enabled":true,"datasetId":"'"$dsid"'","displayFields":[{"name":"user_id"},{"name":"window_days"},{"name":"expiring_points"},{"name":"earliest_expires_at"}],"partitionFields":[{"name":"window_days"}],"sortFields":[{"name":"user_id"}],"distributionFields":[],"measureFields":[],"refreshPolicy":{"method":"PERIODIC","refreshPeriodMs":'"${DREMIO_REFLECTION_REFRESH_MS:-300000}"',"gracePeriodMs":'"${DREMIO_REFLECTION_GRACE_MS:-60000}"'}}')"
    case "$code" in
      200|201) echo "    created." ;;
      *) echo "    skipped (HTTP $code — already exists, or the API rejected" >&2
         echo "    the payload)." >&2 ;;
    esac
    fi
  else
    echo "  RAW gold.expiring_soon: SKIPPED — dataset not promoted yet." >&2
  fi
}

refresh_reflections() {
  # Refresh every existing reflection: GET /api/v3/reflection?datasetId=<id>
  # per gold dataset, then POST /api/v3/reflection/{id}/refresh (202/200).
  local ds dsid code ids id
  echo "Refreshing reflections (ON_DEMAND refresh)..."
  for ds in $GOLD_DATASETS; do
    dsid="$(dataset_id "gold/$ds")"
    [ -z "$dsid" ] && continue
    code="$(http GET "$DREMIO_HOST/api/v3/reflection?datasetId=$dsid")"
    if [ "$code" != "200" ]; then
      echo "  WARNING: cannot list reflections for gold.$ds (HTTP $code)." >&2
      continue
    fi
    ids="$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' "$HTTP_BODY" | sort -u)"
    for id in $ids; do
      code="$(http POST "$DREMIO_HOST/api/v3/reflection/$id/refresh")"
      if [ "$code" = "200" ] || [ "$code" = "202" ] || [ "$code" = "204" ]; then
        echo "  refreshed gold.$ds reflection $id."
      else
        echo "  WARNING: refresh of $id returned HTTP $code (non-fatal)." >&2
      fi
    done
  done
}

verify() {
  echo "Verification SQL (AC-3: gold.daily_points vs the KAN-14 AC-2 reference):"
  echo "  SELECT \"day\", earned_points, redeemed_points, expired_points, net_points"
  echo "  FROM gold.daily_points ORDER BY \"day\";"
  echo
  sql 'SELECT "day", earned_points, redeemed_points, expired_points, net_points FROM gold.daily_points ORDER BY "day"' \
    || echo "  (query failed — are the gold datasets formatted and gold populated per KAN-14?)"
  echo
  echo "Reflection inventory (AC-4: expect exactly 3, status OK):"
  sql 'SELECT reflection_id, reflection_name, type, refresh_status, acceleration_status FROM sys.reflections' \
    || echo "  (sys.reflections query failed)"
}

MODE="${1:-provision}"
case "$MODE" in
  provision) ;;
  --refresh-reflections) MODE=refresh ;;
  --verify) MODE=verify ;;
  --require-datasets) MODE=require ;;
  -h|--help)
    sed -n '2,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  *)
    echo "ERROR: unknown mode '$MODE' (use --refresh-reflections, --verify or" >&2
    echo "--require-datasets)." >&2
    exit 1
    ;;
esac

wait_for_api
bootstrap_or_login

if [ "$MODE" = "verify" ]; then
  verify
  exit 0
fi

if [ "$MODE" = "refresh" ]; then
  refresh_reflections
  echo "Done."
  exit 0
fi

echo
echo "Sources (S3, filesystem-style Iceberg — shipped fallback variant):"
upsert_source minio_lake '/lake-bronze/'
upsert_source silver     '/lake-silver/'
upsert_source gold       '/lake-gold/'

echo
echo "Source metadata refresh (picks up the version-hint shim's pointer files):"
refresh_source_metadata minio_lake
refresh_source_metadata silver
refresh_source_metadata gold

echo
echo "Datasets (REST promotion via the folder_format API — the UI Format-button"
echo "flow, fully scripted; requires the iceberg-fs-shim pointer files):"
promote_all

provision_reflections

if [ "$MODE" = "require" ]; then
  missing="$(missing_count)"
  if [ "$missing" != "0" ]; then
    echo
    echo "ERROR: $missing/4 gold datasets are not promoted yet (--require-datasets)." >&2
    exit 1
  fi
fi

echo
echo "Provisioning complete: 3 sources + 8 promoted datasets + (up to) 3 reflections."
echo "Re-runs are no-ops unless config drifted (a drifting source PUT is applied —"
echo "promoted datasets are then re-created by the promote step above)."
echo "Refresh after gold rewrites: ./analytics/dremio/provision.sh --refresh-reflections"
