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
#   - the 3 reflections (pinned set) — for every gold dataset that already
#     exists (is formatted); missing datasets are skipped with a warning.
#
# The folder -> physical-dataset ("Format") step itself has NO working REST
# endpoint in Dremio 26 OSS (POST PHYSICAL_DATASET hits the promote guard,
# PUT on the folder id 404s — verified in KAN-15 live research). The script
# therefore prints the exact 8 UI "Format" click paths and exits 0 (non-zero
# only with --require-datasets) until the datasets are formatted once.
#
# Modes (first argument):
#   (none)                provision: sources + reflections for existing datasets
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
  payload_s3() { # <tag> <id>  (both may be empty for POST)
    printf '{"entityType":"source","name":"%s","type":"S3"%s,"config":{"secure":false,"credentialType":"ACCESS_KEY","accessKey":"%s","accessSecret":"%s","rootPath":"%s","propertyList":[{"name":"fs.s3a.endpoint","value":"minio:9000"},{"name":"fs.s3a.path.style.access","value":"true"},{"name":"dremio.s3.compat","value":"true"}]}}' \
      "$name" "${1:+,\"tag\":\"$1\",\"id\":\"$2\"}" \
      "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" "$root"
  }
  if [ "$code" = "200" ]; then
    # The GET response embeds child entities (children[]) — the source's own
    # id/tag are the FIRST occurrences in the body (greedy .* grabs a child's).
    id="$(grep -o '"id":"[^"]*"' "$HTTP_BODY" | head -1 | sed 's/"id":"//; s/"$//')"
    tag="$(grep -o '"tag":"[^"]*"' "$HTTP_BODY" | head -1 | sed 's/"tag":"//; s/"$//')"
    echo "Source '$name' exists — updating in place (PUT /api/v3/catalog/$id)."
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

# refresh_source_metadata <name> — POST /api/v3/source/{id}/refresh after the
# shim has added Hadoop-style pointer files; best-effort (non-fatal warning).
refresh_source_metadata() {
  local name="$1" id code
  code="$(http GET "$DREMIO_HOST/api/v3/catalog/by-path/$name")"
  if [ "$code" != "200" ]; then
    echo "  WARNING: metadata refresh skipped — source '$name' not found (HTTP $code)." >&2
    return 0
  fi
  id="$(grep -o '"id":"[^"]*"' "$HTTP_BODY" | head -1 | sed 's/"id":"//; s/"$//')"
  code="$(http POST "$DREMIO_HOST/api/v3/source/$id/refresh")"
  if [ "$code" = "200" ] || [ "$code" = "202" ] || [ "$code" = "204" ]; then
    echo "  metadata refresh requested for '$name' (HTTP $code)."
  else
    echo "  WARNING: metadata refresh for '$name' returned HTTP $code (non-fatal)." >&2
  fi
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
  code="$(http POST "$DREMIO_HOST/api/v3/sql" '{"sql":"'"$q"'"}')"
  if [ "$code" != "200" ]; then
    echo "  ERROR: /api/v3/sql returned HTTP $code:" >&2
    sed 's/^/    /' "$HTTP_BODY" >&2
    return 1
  fi
  jobid="$(json_field "$HTTP_BODY" id)"
  for i in $(seq 1 15); do # job completes in seconds for these small queries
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

print_format_instructions() {
  echo
  echo "======================================================================="
  echo "FALLBACK STEP (one-time, UI only): Dremio 26 OSS has no REST endpoint"
  echo "to promote a folder into a physical dataset. Two prerequisites first:"
  echo
  echo "  1. Start the version-hint shim (JDBC-catalog Iceberg tables carry no"
  echo "     version-hint.text/vN.metadata.json — without them Dremio's Format"
  echo "     dialog rejects the folder):"
  echo "       docker compose --env-file analytics/.env -f analytics/docker-compose.yml \\"
  echo "         --profile analytics up -d iceberg-fs-shim"
  echo "     (it ADDS version-hint.text + vN.metadata.json under each table's"
  echo "     metadata/ — the Spark tables stay untouched)"
  echo "  2. Run this script again so the sources are refreshed."
  echo
  echo "Then format each table once in the UI"
  echo "(http://localhost:${DREMIO_UI_HOST_PORT:-9047}):"
  echo
  echo "  gold source (rootPath /lake-gold/):"
  echo "    1. gold/daily_points       -> Format Folder -> format as Iceberg"
  echo "    2. gold/redemption_funnel  -> Format Folder -> format as Iceberg"
  echo "    3. gold/expiring_soon      -> Format Folder -> format as Iceberg"
  echo "    4. gold/top_rewards        -> Format Folder -> format as Iceberg"
  echo "  silver source (rootPath /lake-silver/):"
  echo "    5. silver/users            -> Format Folder -> format as Iceberg"
  echo "    6. silver/point_ledger     -> Format Folder -> format as Iceberg"
  echo "    7. silver/redemptions      -> Format Folder -> format as Iceberg"
  echo "    8. silver/reward_items     -> Format Folder -> format as Iceberg"
  echo
  echo "In each source's object browser: click the folder (e.g. daily_points),"
  echo "click 'Format Folder', select Iceberg, confirm. Spark's"
  echo "data/ + metadata/ layout under each folder is detected automatically."
  echo "======================================================================="
}

missing_count() { # how many of the 4 gold datasets are NOT formatted yet
  local missing=0 ds
  for ds in $GOLD_DATASETS; do
    if [ -z "$(dataset_id "gold/$ds")" ]; then
      missing=$((missing + 1))
    fi
  done
  printf '%s' "$missing"
}

provision_reflections() {
  # Pinned set (BA spec): 3 reflections on 3 distinct gold datasets.
  local dsid code
  echo
  echo "Reflections (pinned set):"

  # RAW gold.daily_points — partition by day.
  dsid="$(dataset_id 'gold/daily_points')"
  if [ -n "$dsid" ]; then
    echo "  RAW gold.daily_points: creating 'daily_points_raw'..."
    code="$(http POST "$DREMIO_HOST/api/v3/reflection" \
      '{"entityType":"reflection","name":"daily_points_raw","type":"RAW","enabled":true,"datasetId":"'"$dsid"'","dimensionList":[{"name":"day"}]}')"
    # A dataset can carry only one reflection with the same name — 400 here
    # means it already exists (idempotent re-run).
    case "$code" in
      200|201) echo "    created." ;;
      *) echo "    skipped (HTTP $code — already exists, or the API rejected" >&2
         echo "    the payload; check the UI)." >&2 ;;
    esac
  else
    echo "  RAW gold.daily_points: SKIPPED — dataset not formatted yet." >&2
  fi

  # AGGREGATE gold.redemption_funnel — dims item_slug/fulfillment/status,
  # measures COUNT(*) / SUM(points_spent) / COUNT(DISTINCT user_id).
  dsid="$(dataset_id 'gold/redemption_funnel')"
  if [ -n "$dsid" ]; then
    echo "  AGGREGATE gold.redemption_funnel: creating 'redemption_funnel_agg'..."
    code="$(http POST "$DREMIO_HOST/api/v3/reflection" \
      '{"entityType":"reflection","name":"redemption_funnel_agg","type":"AGGREGATE","enabled":true,"datasetId":"'"$dsid"'","dimensionList":[{"name":"item_slug"},{"name":"fulfillment"},{"name":"status"}],"measureList":[{"name":"*","measureType":["COUNT"]},{"name":"points_spent","measureType":["SUM"]},{"name":"user_id","measureType":["COUNTDISTINCT"]}]}')"
    case "$code" in
      200|201) echo "    created." ;;
      *) echo "    skipped (HTTP $code — already exists, or the API rejected" >&2
         echo "    the payload; check the UI)." >&2 ;;
    esac
  else
    echo "  AGGREGATE gold.redemption_funnel: SKIPPED — dataset not formatted yet." >&2
  fi

  # RAW gold.expiring_soon — partition window_days, sort user_id.
  dsid="$(dataset_id 'gold/expiring_soon')"
  if [ -n "$dsid" ]; then
    echo "  RAW gold.expiring_soon: creating 'expiring_soon_raw'..."
    code="$(http POST "$DREMIO_HOST/api/v3/reflection" \
      '{"entityType":"reflection","name":"expiring_soon_raw","type":"RAW","enabled":true,"datasetId":"'"$dsid"'","partitionList":[{"name":"window_days"}],"sortList":[{"name":"user_id"}]}')"
    case "$code" in
      200|201) echo "    created." ;;
      *) echo "    skipped (HTTP $code — already exists, or the API rejected" >&2
         echo "    the payload; check the UI)." >&2 ;;
    esac
  else
    echo "  RAW gold.expiring_soon: SKIPPED — dataset not formatted yet." >&2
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
  echo "  SELECT day, earned_points, redeemed_points, expired_points, net_points"
  echo "  FROM gold.daily_points ORDER BY day;"
  echo
  sql 'SELECT day, earned_points, redeemed_points, expired_points, net_points FROM gold.daily_points ORDER BY day' \
    || echo "  (query failed — are the gold datasets formatted and gold populated per KAN-14?)"
  echo
  echo "Reflection inventory (AC-4: expect exactly 3, status OK):"
  sql 'SELECT reflection_id, name, type, enabled, status FROM sys.reflections' \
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

provision_reflections

if [ "$MODE" = "require" ]; then
  missing="$(missing_count)"
  if [ "$missing" != "0" ]; then
    echo
    echo "ERROR: $missing/4 gold datasets are not formatted yet (--require-datasets)." >&2
    print_format_instructions >&2
    exit 1
  fi
fi

if [ "$(missing_count)" != "0" ]; then
  print_format_instructions
  echo
  echo "Provisioning complete WITH the fallback warning above (exit 0)."
  echo "Re-run after formatting the folders to create the reflections, and"
  echo "'./analytics/dremio/provision.sh --refresh-reflections' after gold"
  echo "rewrites (refresh is ON_DEMAND per the BA pinned decision)."
else
  echo
  echo "Provisioning complete: 3 sources + (up to) 3 reflections in place."
  echo "Refresh after gold rewrites: ./analytics/dremio/provision.sh --refresh-reflections"
fi
