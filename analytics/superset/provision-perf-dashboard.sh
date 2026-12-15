#!/usr/bin/env bash
# provision-perf-dashboard.sh — live "Pipeline Performance" dashboard (KAN-16 style).
#
# Idempotently creates, against the Superset REST API:
#   - 3 virtual datasets over the existing Dremio connection:
#       pipeline_freshness   (seconds since the last gold refresh cycle)
#       pipeline_throughput  (CDC events per minute from silver.point_ledger)
#       pipeline_volumes     (row counts: 4 silver tables + 4 gold tables)
#   - 3 charts: freshness big-number, throughput line, volumes table
#   - the "Pipeline Performance" dashboard (slug pipeline-performance)
#     with a 15 s auto-refresh so the charts move live while the demo
#     generates events.
#
# Modes: (none) provision | --verify | -h
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ -f "$ROOT/analytics/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/analytics/.env"
  set +a
fi

SUPERSET_HOST="${SUPERSET_HOST:-http://localhost:${SUPERSET_HOST_PORT:-8088}}"
SUPERSET_ADMIN_USER="${SUPERSET_ADMIN_USER:-${DREMIO_ADMIN_USER:-}}"
SUPERSET_ADMIN_PASSWORD="${SUPERSET_ADMIN_PASSWORD:-${DREMIO_ADMIN_PASSWORD:-}}"
DREMIO_FLIGHT_HOST="${DREMIO_FLIGHT_HOST:-dremio}"
DREMIO_FLIGHT_PORT="${DREMIO_FLIGHT_PORT:-32010}"
SUPERSET_TIMEOUT="${SUPERSET_TIMEOUT:-30}"
REFRESH_SECONDS="${REFRESH_SECONDS:-15}"

if [ -z "$SUPERSET_ADMIN_USER" ] || [ -z "$SUPERSET_ADMIN_PASSWORD" ]; then
  echo "ERROR: DREMIO_ADMIN_USER / DREMIO_ADMIN_PASSWORD are empty (set in analytics/.env)." >&2
  exit 1
fi

SUPERSET_DB_NAME="Dremio"
DASHBOARD_TITLE="Pipeline Performance"
DASHBOARD_SLUG="pipeline-performance"
DREMIO_URI_PASS="$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote_plus(sys.argv[1]))' "$SUPERSET_ADMIN_PASSWORD")"
DREMIO_SQLALCHEMY_URI="dremio+flight://${SUPERSET_ADMIN_USER}:${DREMIO_URI_PASS}@${DREMIO_FLIGHT_HOST}:${DREMIO_FLIGHT_PORT}/dremio"

TOKEN=""; CSRF_TOKEN=""
COOKIE_JAR="$(mktemp)"
trap 'rm -f "$COOKIE_JAR"' EXIT

hdr() { printf 'Authorization: Bearer %s' "$TOKEN"; }
json_field() { printf '%s' "$1" | python3 -c 'import json,sys; print(json.load(sys.stdin).get(sys.argv[1], ""))' "$2"; }
first_id() { printf '%s' "$1" | python3 -c 'import json,sys; d=json.load(sys.stdin); ids=d.get("ids") or []; print(ids[0] if ids else "")'; }
rison_str() { python3 -c 'import urllib.parse, sys; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }

api() {
  local method="$1" path="$2" body="${3:-}" extra=()
  case "$method" in POST|PUT|DELETE) extra=(-H "X-CSRFToken: $CSRF_TOKEN") ;; esac
  if [ -n "$body" ]; then
    curl -s --max-time "$SUPERSET_TIMEOUT" -X "$method" -H "$(hdr)" \
      -H 'Content-Type: application/json' ${extra[@]+"${extra[@]}"} \
      -c "$COOKIE_JAR" -b "$COOKIE_JAR" -d "$body" "$SUPERSET_HOST$path"
  else
    curl -s --max-time "$SUPERSET_TIMEOUT" -X "$method" -H "$(hdr)" \
      ${extra[@]+"${extra[@]}"} -c "$COOKIE_JAR" -b "$COOKIE_JAR" "$SUPERSET_HOST$path"
  fi
}

login() {
  local resp
  resp="$(curl -s --max-time "$SUPERSET_TIMEOUT" -X POST \
    "$SUPERSET_HOST/api/v1/security/login" \
    -H 'Content-Type: application/json' -c "$COOKIE_JAR" \
    -d "{\"username\":\"$SUPERSET_ADMIN_USER\",\"password\":\"$SUPERSET_ADMIN_PASSWORD\",\"provider\":\"db\",\"refresh\":true}")"
  TOKEN="$(json_field "$resp" access_token)"
  [ -n "$TOKEN" ] || { echo "ERROR: Superset login failed. Is the stack up?" >&2; exit 1; }
  CSRF_TOKEN="$(json_field "$(api GET /api/v1/security/csrf_token/)" result)"
  [ -n "$CSRF_TOKEN" ] || { echo "ERROR: no CSRF token." >&2; exit 1; }
}

database_id() {
  first_id "$(api GET "/api/v1/database/?q=(filters:!((col:database_name,opr:eq,value:$1)))")"
}
dataset_id() {
  first_id "$(api GET "/api/v1/dataset/?q=(filters:!((col:table_name,opr:eq,value:'$(rison_str "$1")')))")"
}
chart_id() {
  first_id "$(api GET "/api/v1/chart/?q=(filters:!((col:slice_name,opr:eq,value:'$(rison_str "$1")')))")"
}
dashboard_id() {
  first_id "$(api GET "/api/v1/dashboard/?q=(filters:!((col:slug,opr:eq,value:'$(rison_str "$1")')))")"
}

# --- virtual datasets (SQL executed by Dremio; only result columns are
# described by Superset, so the _refreshed_at timestamp stays safely inside
# the SQL — the KAN-16 pyarrow/datetime64[ms] quirk never surfaces). ---
upsert_dataset() {
  local table="$1" sql="$2" db_id="$3" existing
  existing="$(dataset_id "$table")"
  if [ -n "$existing" ]; then
    echo "  dataset $table: already exists (id=$existing) — skipping."
    return 0
  fi
  api POST /api/v1/dataset/ "$(python3 -c '
import json, sys
print(json.dumps({"database": int(sys.argv[1]), "table_name": sys.argv[2], "sql": sys.argv[3]}))' \
    "$db_id" "$table" "$sql")" > /dev/null
  echo "  dataset $table: created."
}

DATASET_FRESHNESS_SQL="SELECT TIMESTAMPDIFF(SECOND, MAX(CAST(_refreshed_at AS TIMESTAMP)), CURRENT_TIMESTAMP) AS seconds_since_refresh, COUNT(*) AS daily_rows FROM gold.daily_points"
DATASET_THROUGHPUT_SQL="SELECT CAST(DATE_TRUNC('minute', CAST(created_at AS TIMESTAMP)) AS VARCHAR) AS minute_ts, COUNT(*) AS events, SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS earned_points FROM silver.point_ledger GROUP BY 1 ORDER BY 1"
DATASET_VOLUMES_SQL="SELECT 'silver.users' AS source_table, COUNT(*) AS row_count FROM silver.users UNION ALL SELECT 'silver.point_ledger', COUNT(*) FROM silver.point_ledger UNION ALL SELECT 'silver.redemptions', COUNT(*) FROM silver.redemptions UNION ALL SELECT 'silver.reward_items', COUNT(*) FROM silver.reward_items UNION ALL SELECT 'gold.daily_points', COUNT(*) FROM gold.daily_points UNION ALL SELECT 'gold.redemption_funnel', COUNT(*) FROM gold.redemption_funnel UNION ALL SELECT 'gold.expiring_soon', COUNT(*) FROM gold.expiring_soon UNION ALL SELECT 'gold.top_rewards', COUNT(*) FROM gold.top_rewards"

upsert_chart() {
  local name="$1" ds_id="$2" viz="$3" params="$4" existing payload
  existing="$(chart_id "$name")"
  if [ -n "$existing" ]; then
    echo "  chart '$name': already exists (id=$existing) — skipping."
    return 0
  fi
  payload="$(python3 -c '
import json, sys
name, ds_id, viz, params = sys.argv[1:5]
print(json.dumps({"slice_name": name, "datasource_id": int(ds_id),
                  "datasource_type": "table", "viz_type": viz, "params": params}))' \
    "$name" "$ds_id" "$viz" "$params")"
  echo "  chart '$name': created (id=$(json_field "$(api POST /api/v1/chart/ "$payload")" id))."
}

layout_json() {
  python3 - "$@" <<'PY'
import json, sys
ids = [int(x) for x in sys.argv[1:]]
positions = {
    "DASHBOARD_VERSION_KEY": "v2",
    "ROOT_ID": {"type": "GRID", "id": "ROOT_ID", "children": ["GRID_ID"]},
    "GRID_ID": {"type": "GRID", "id": "GRID_ID", "children": []},
    "HEADER_ID": {"id": "HEADER_ID", "type": "HEADER",
                  "meta": {"text": "Pipeline Performance (live, auto-refresh 15s)"}},
}
widths = [6, 6, 12]
for i, cid in enumerate(ids):
    width = widths[i] if i < len(widths) else 6
    chart_key = f"CHART-{cid}"
    row_key = f"ROW-{i + 1}"
    positions[row_key] = {"type": "ROW", "id": row_key, "children": [chart_key],
                          "meta": {"background": "BACKGROUND_TRANSPARENT"}}
    positions[chart_key] = {"type": "CHART", "id": chart_key, "children": [],
                            "meta": {"width": width, "height": 50, "chartId": cid}}
    positions["GRID_ID"]["children"].append(row_key)
print(json.dumps(positions))
PY
}

dashboard_layout_update() {
  local dash_id="$1"; shift
  local json_metadata
  json_metadata="$(python3 -c '
import json, sys
positions = json.loads(sys.argv[1])
meta = {"positions": positions, "refresh_frequency": int(sys.argv[2]),
        "color_scheme": "", "color_scheme_domain": [], "label_colors": {}}
print(json.dumps({"json_metadata": json.dumps(meta)}))' \
    "$(layout_json "$@")" "$REFRESH_SECONDS")"
  api PUT "/api/v1/dashboard/$dash_id" "$json_metadata" > /dev/null
  echo "  dashboard layout: charts $* attached, auto-refresh ${REFRESH_SECONDS}s (id=$dash_id)."
}

provision() {
  login
  local db_id
  db_id="$(database_id "$SUPERSET_DB_NAME")"
  if [ -z "$db_id" ]; then
    echo "ERROR: the '$SUPERSET_DB_NAME' connection is missing — run analytics/superset/provision.sh first." >&2
    exit 1
  fi

  upsert_dataset "pipeline_freshness"  "$DATASET_FRESHNESS_SQL"  "$db_id"
  upsert_dataset "pipeline_throughput" "$DATASET_THROUGHPUT_SQL" "$db_id"
  upsert_dataset "pipeline_volumes"    "$DATASET_VOLUMES_SQL"    "$db_id"

  upsert_chart "Gold freshness (seconds since last refresh)" "$(dataset_id pipeline_freshness)" big_number_total \
    '{"metric":{"expressionType":"SQL","sqlExpression":"MAX(seconds_since_refresh)","label":"seconds_since_refresh"},"subheader":"gold recompute loop is alive when this cycles 0-30s"}'
  upsert_chart "CDC events per minute (silver.point_ledger)" "$(dataset_id pipeline_throughput)" echarts_timeseries_line \
    '{"metrics":[{"expressionType":"SIMPLE","column":{"column_name":"events"},"aggregate":"SUM","label":"events"},{"expressionType":"SIMPLE","column":{"column_name":"earned_points"},"aggregate":"SUM","label":"earned_points"}],"x_axis":"minute_ts","groupby":[],"time_range":"No filter"}'
  upsert_chart "Row counts: silver + gold" "$(dataset_id pipeline_volumes)" table \
    '{"query_mode":"raw","all_columns":["source_table","row_count"]}'

  local dash_id resp
  dash_id="$(dashboard_id "$DASHBOARD_SLUG")"
  if [ -z "$dash_id" ]; then
    resp="$(api POST /api/v1/dashboard/ \
      "{\"dashboard_title\":\"$DASHBOARD_TITLE\",\"slug\":\"$DASHBOARD_SLUG\",\"published\":true}")"
    dash_id="$(json_field "$resp" id)"
    if [ -z "$dash_id" ]; then
      echo "ERROR: dashboard creation failed; API said: $resp" >&2
      exit 1
    fi
    echo "  dashboard '$DASHBOARD_TITLE': created (id=$dash_id)."
  else
    echo "  dashboard '$DASHBOARD_TITLE': already exists (id=$dash_id)."
  fi
  dashboard_layout_update "$dash_id" \
    "$(chart_id "Gold freshness (seconds since last refresh)")" \
    "$(chart_id "CDC events per minute (silver.point_ledger)")" \
    "$(chart_id "Row counts: silver + gold")"

  echo ""
  echo "Done. Open $SUPERSET_HOST/superset/dashboard/pipeline-performance/"
  echo "Tip: generate live traffic with ./analytics/demo/generate-demo-data.sh"
}

verify() {
  login
  local ok=1 id
  for t in pipeline_freshness pipeline_throughput pipeline_volumes; do
    id="$(dataset_id "$t")"
    if [ -n "$id" ]; then echo "  VERIFY OK: dataset $t (id=$id)."; else echo "  VERIFY FAIL: dataset $t missing." >&2; ok=0; fi
  done
  for c in "Gold freshness (seconds since last refresh)" \
           "CDC events per minute (silver.point_ledger)" \
           "Row counts: silver + gold"; do
    id="$(chart_id "$c")"
    if [ -n "$id" ]; then echo "  VERIFY OK: chart '$c' (id=$id)."; else echo "  VERIFY FAIL: chart '$c' missing." >&2; ok=0; fi
  done
  id="$(dashboard_id "$DASHBOARD_SLUG")"
  if [ -n "$id" ]; then
    echo "  VERIFY OK: dashboard '$DASHBOARD_TITLE' (id=$id)."
    local attached
    attached="$(api GET "/api/v1/dashboard/$id/charts" | python3 -c '
import json, sys
print(len(json.load(sys.stdin).get("result", [])))' 2>/dev/null || echo 0)"
    echo "  VERIFY: $attached chart(s) attached to the dashboard."
  else
    echo "  VERIFY FAIL: dashboard missing." >&2; ok=0
  fi
  # live query through the freshness dataset
  local ds_id live
  ds_id="$(dataset_id pipeline_freshness)"
  live="$(api POST /api/v1/chart/data \
    "{\"datasource\":{\"id\":$ds_id,\"type\":\"table\"},\"queries\":[{\"metrics\":[{\"expressionType\":\"SQL\",\"sqlExpression\":\"MAX(seconds_since_refresh)\",\"label\":\"s\"}],\"groupby\":[],\"row_limit\":1}]}" \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"][0]["data"][0]["s"])' 2>/dev/null || echo "?")"
  if [ "$live" != "?" ]; then
    echo "  VERIFY OK: live freshness query answered ($live s since last gold refresh)."
  else
    echo "  VERIFY WARN: live freshness query failed (is gold populated?)."
  fi
  [ "$ok" = "1" ] && echo "  VERIFY: PASS." || { echo "  VERIFY: FAILED." >&2; exit 1; }
}

case "${1:-provision}" in
  provision) provision ;;
  --verify)  verify ;;
  -h|--help) sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' ;;
  *) echo "ERROR: unknown mode '${1:-}' (use provision or --verify)." >&2; exit 1 ;;
esac
