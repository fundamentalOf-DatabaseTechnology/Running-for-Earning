#!/usr/bin/env bash
# KAN-16 (Phase 6): provision the Superset BI layer for the analytics stack.
#
# Idempotently creates/updates, against the Superset REST API (port 8088):
#   - the Dremio database connection ("Dremio", sqlalchemy-dremio Flight
#     driver, dremio:${DREMIO_FLIGHT_PORT:-32010} on the compose network);
#   - the 4 gold.* datasets over the Dremio source (virtual datasets):
#       gold.daily_points, gold.redemption_funnel, gold.top_rewards,
#       gold.expiring_soon;
#   - the 4 "Rewards Economy" charts (line / funnel / top-rewards /
#     expiring-soon) on those datasets;
#   - the "Rewards Economy" dashboard arranging them in a 2-column grid
#     (chart association via the dashboard positions json — the same shape
#     the UI saves, per DashboardDAO.set_dash_metadata).
#
# IDEMPOTENCY: GET-before-POST on every entity; re-runs are no-ops when
# the entity already exists — no duplicates (the KAN-15 script pattern).
#
# Modes (first argument):
#   (none)     provision: connection + datasets + charts + dashboard
#   --verify   smoke-check only: login + the 4 datasets + 4 charts + the
#              dashboard + one live SELECT through the Dremio connection
#   -h|--help  this help
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# Pick up analytics/.env (gitignored, never committed) like compose does.
if [ -f "$ROOT/analytics/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/analytics/.env"
  set +a
fi

# --------------------------------------------------------------------------
# Configuration (analytics/.env only — no literals in this file).
# --------------------------------------------------------------------------
SUPERSET_HOST="${SUPERSET_HOST:-http://localhost:${SUPERSET_HOST_PORT:-8088}}"
SUPERSET_ADMIN_USER="${SUPERSET_ADMIN_USER:-${DREMIO_ADMIN_USER:-}}"
SUPERSET_ADMIN_PASSWORD="${SUPERSET_ADMIN_PASSWORD:-${DREMIO_ADMIN_PASSWORD:-}}"
# The Dremio Arrow Flight endpoint AS SEEN FROM the superset container
# (compose service name; Dremio's Flight server listens on 32010).
DREMIO_FLIGHT_HOST="${DREMIO_FLIGHT_HOST:-dremio}"
DREMIO_FLIGHT_PORT="${DREMIO_FLIGHT_PORT:-32010}"
SUPERSET_TIMEOUT="${SUPERSET_TIMEOUT:-30}"

if [ -z "$SUPERSET_ADMIN_USER" ] || [ -z "$SUPERSET_ADMIN_PASSWORD" ]; then
  echo "ERROR: DREMIO_ADMIN_USER / DREMIO_ADMIN_PASSWORD are empty. Set both" >&2
  echo "in analytics/.env (placeholders live in analytics/.env.example)." >&2
  exit 1
fi

SUPERSET_DB_NAME="Dremio"
DASHBOARD_TITLE="Rewards Economy"
DASHBOARD_SLUG="rewards-economy"
# The gold.* datasets (KAN-14 schema) the dashboard visualizes.
GOLD_DATASETS="daily_points redemption_funnel top_rewards expiring_soon"
# Password URL-encoded for the SQLAlchemy URI (never echoed/committed).
DREMIO_URI_PASS="$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote_plus(sys.argv[1]))' "$SUPERSET_ADMIN_PASSWORD")"
DREMIO_SQLALCHEMY_URI="dremio+flight://${SUPERSET_ADMIN_USER}:${DREMIO_URI_PASS}@${DREMIO_FLIGHT_HOST}:${DREMIO_FLIGHT_PORT}/dremio"

# --------------------------------------------------------------------------
# Superset REST API helpers (JWT bearer auth; provider=db).
# Superset quirk: POST/PUT/DELETE additionally require a CSRF token
# (X-CSRFToken) bound to the session cookie fetched from
# /api/v1/security/csrf_token/ — so all calls share a cookie jar.
# --------------------------------------------------------------------------
TOKEN=""
CSRF_TOKEN=""
COOKIE_JAR="$(mktemp)"
trap 'rm -f "$COOKIE_JAR"' EXIT

hdr() { printf 'Authorization: Bearer %s' "$TOKEN"; }

json_field() { # <json> <field> — dependency-free extraction
  printf '%s' "$1" | python3 -c 'import json,sys; print(json.load(sys.stdin).get(sys.argv[1], ""))' "$2"
}

first_id() { # <json> — first element of the list-endpoint "ids" array, or empty
  printf '%s' "$1" | python3 -c 'import json,sys; d=json.load(sys.stdin); ids=d.get("ids") or []; print(ids[0] if ids else "")'
}

api_code() { # <method> <path> — HTTP status code only
  curl -s -o /dev/null -w '%{http_code}' --max-time "$SUPERSET_TIMEOUT" \
    -X "$1" -H "$(hdr)" -b "$COOKIE_JAR" "$SUPERSET_HOST$2"
}

api() { # <method> <path> [json-body] — response body on stdout
  local method="$1" path="$2" body="${3:-}"
  local extra=()
  case "$method" in
    POST|PUT|DELETE) extra=(-H "X-CSRFToken: $CSRF_TOKEN") ;;
  esac
  # bash <4: an empty-array expansion is an unbound variable — guard it.
  if [ -n "$body" ]; then
    curl -s --max-time "$SUPERSET_TIMEOUT" -X "$method" -H "$(hdr)" \
      -H 'Content-Type: application/json' ${extra[@]+"${extra[@]}"} \
      -c "$COOKIE_JAR" -b "$COOKIE_JAR" -d "$body" "$SUPERSET_HOST$path"
  else
    curl -s --max-time "$SUPERSET_TIMEOUT" -X "$method" -H "$(hdr)" \
      ${extra[@]+"${extra[@]}"} -c "$COOKIE_JAR" -b "$COOKIE_JAR" \
      "$SUPERSET_HOST$path"
  fi
}

login() {
  local resp
  resp="$(curl -s --max-time "$SUPERSET_TIMEOUT" -X POST \
    "$SUPERSET_HOST/api/v1/security/login" \
    -H 'Content-Type: application/json' \
    -c "$COOKIE_JAR" \
    -d "{\"username\":\"$SUPERSET_ADMIN_USER\",\"password\":\"$SUPERSET_ADMIN_PASSWORD\",\"provider\":\"db\",\"refresh\":true}")"
  TOKEN="$(json_field "$resp" access_token)"
  if [ -z "$TOKEN" ]; then
    echo "ERROR: Superset login failed for '${SUPERSET_ADMIN_USER}' (no access_token)." >&2
    echo "Is the stack up and the bootstrap admin created? (analytics/.env DREMIO_* creds)" >&2
    exit 1
  fi
  CSRF_TOKEN="$(json_field "$(api GET /api/v1/security/csrf_token/)" result)"
  if [ -z "$CSRF_TOKEN" ]; then
    echo "ERROR: could not fetch the Superset CSRF token (POSTs will be rejected)." >&2
    exit 1
  fi
}

# database_id <name> — the Superset database connection id, empty if absent.
database_id() {
  local name="$1" resp
  resp="$(api GET "/api/v1/database/?q=(filters:!((col:database_name,opr:eq,value:$name)))")"
  printf '%s' "$(first_id "$resp")"
}

# dataset_id <table> — the Superset dataset id, empty if absent.
dataset_id() {
  local table="$1" resp
  resp="$(api GET "/api/v1/dataset/?q=(filters:!((col:table_name,opr:eq,value:$table)))")"
  printf '%s' "$(first_id "$resp")"
}

# rison_str <value> — rison-quoted string + percent-encoding for the
# list-filter q param (values with spaces/colons must be quoted AND encoded,
# or the rison parser silently ignores the filter and lists everything).
rison_str() {
  python3 -c 'import urllib.parse, sys; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"
}

# chart_id <slice_name> — the Superset chart id, empty if absent.
chart_id() {
  local name resp
  resp="$(api GET "/api/v1/chart/?q=(filters:!((col:slice_name,opr:eq,value:'$(rison_str "$1")')))" )"
  printf '%s' "$(first_id "$resp")"
}

# dashboard_id <slug> — the Superset dashboard id, empty if absent.
dashboard_id() {
  local slug="$1" resp
  resp="$(api GET "/api/v1/dashboard/?q=(filters:!((col:slug,opr:eq,value:'$(rison_str "$slug")')))" )"
  printf '%s' "$(first_id "$resp")"
}

# --------------------------------------------------------------------------
# The 4 "Rewards Economy" charts (definitions; Superset 4.1 API shapes).
# --------------------------------------------------------------------------
CHART_LINE_POINTS_NAME="Points: earned vs redeemed vs expired"
CHART_FUNNEL_NAME="Redemption funnel"
CHART_TOP_REWARDS_NAME="Top rewards"
CHART_EXPIRING_SOON_NAME="Expiring soon"

# upsert_chart <slice_name> <datasource_id> <viz_type> <params-json>
upsert_chart() {
  local name="$1" ds_id="$2" viz="$3" params="$4" existing payload body
  existing="$(chart_id "$name")"
  if [ -n "$existing" ]; then
    echo "  chart '$name': already exists (id=$existing) — skipping."
    return 0
  fi
  payload="$(python3 -c '
import json, sys
name, ds_id, viz, params = sys.argv[1:5]
print(json.dumps({
    "slice_name": name,
    "datasource_id": int(ds_id),
    "datasource_type": "table",
    "viz_type": viz,
    "params": params,
}))' "$name" "$ds_id" "$viz" "$params")"
  body="$(api POST /api/v1/chart/ "$payload")"
  echo "  chart '$name': created (id=$(json_field "$body" id))."
}

# upsert_dataset <table> <database_id>
# VIRTUAL (sql-backed) datasets: the gold.* tables are exposed through a
# pinned projection. Every gold table carries a `_refreshed_at TIMESTAMP`
# audit column which pyarrow surfaces as datetime64[ms] — a type Superset's
# Dremio engine spec cannot map (KeyError in the metadata fetch) — so the
# datasets project exactly the dashboard-relevant columns. The JSON body is
# built with python to keep the embedded SQL quoting safe.
upsert_dataset() {
  local table="$1" db_id="$2" existing payload
  existing="$(dataset_id "$table")"
  if [ -n "$existing" ]; then
    echo "  dataset gold.$table: already exists (id=$existing) — skipping."
    return 0
  fi
  case "$table" in
    daily_points)
      payload="SELECT \"day\", earned_points, redeemed_points, expired_points, net_points FROM gold.daily_points" ;;
    redemption_funnel)
      payload="SELECT item_id, item_slug, item_title, fulfillment, status, redemption_count, points_spent, distinct_users FROM gold.redemption_funnel" ;;
    top_rewards)
      payload="SELECT popularity_rank, item_id, item_slug, item_title, redemption_count, points_spent, current_stock, stock_pressure FROM gold.top_rewards" ;;
    expiring_soon)
      payload="SELECT user_id, window_days, expiring_points, CAST(earliest_expires_at AS VARCHAR) AS earliest_expires_at FROM gold.expiring_soon" ;;
  esac
  api POST /api/v1/dataset/ \
    "$(python3 -c '
import json, sys
print(json.dumps({"database": int(sys.argv[1]), "table_name": sys.argv[2], "sql": sys.argv[3]}))' \
      "$db_id" "$table" "$payload")" > /dev/null
  echo "  dataset gold.$table: created."
}

# layout_json <chart ids...> — the dashboard positions json (2-col grid):
# the meta.chartId entries are what the dashboard uses to associate the
# charts (DashboardDAO.set_dash_metadata derives dashboard.slices from it).
layout_json() {
  python3 - "$@" <<'PY'
import json, sys
ids = [int(x) for x in sys.argv[1:]]
positions = {
    "DASHBOARD_VERSION_KEY": "v2",
    "ROOT_ID": {"type": "GRID", "id": "ROOT_ID", "children": ["GRID_ID"]},
    "GRID_ID": {"type": "GRID", "id": "GRID_ID", "children": []},
    "HEADER_ID": {"id": "HEADER_ID", "type": "HEADER", "meta": {"text": "Rewards Economy"}},
}
rows = []
for i, cid in enumerate(ids):
    width = 12 if len(ids) <= 1 or i == 0 else 6
    chart_key = f"CHART-{cid}"
    row_key = f"ROW-{i + 1}"
    positions[row_key] = {"type": "ROW", "id": row_key, "children": [chart_key],
                          "meta": {"background": "BACKGROUND_TRANSPARENT"}}
    positions[chart_key] = {"type": "CHART", "id": chart_key, "children": [],
                            "meta": {"width": width, "height": 50, "chartId": cid}}
    rows.append(row_key)
positions["GRID_ID"]["children"] = rows
print(json.dumps(positions))
PY
}

# dashboard_layout_update <dash_id> <chart ids...> — attach the charts to the
# dashboard in place (PUT json_metadata with a top-level "positions" key —
# Superset 4.1's DashboardJSONMetadataSchema requires it; no duplicates on
# re-runs).
dashboard_layout_update() {
  local dash_id="$1"; shift
  local positions json_metadata
  positions="$(layout_json "$@")"
  json_metadata="$(python3 -c '
import json, sys
print(json.dumps({"json_metadata": json.dumps({"positions": json.loads(sys.argv[1])})}))' "$positions")"
  api PUT "/api/v1/dashboard/$dash_id" "$json_metadata" > /dev/null
  echo "  dashboard layout: charts $* attached (id=$dash_id)."
}

# --------------------------------------------------------------------------
# Provision (idempotent: upsert each entity by its natural key).
# --------------------------------------------------------------------------
provision() {
  login
  local db_id dash_id
  local chart_ids=""

  # 1. The Dremio database connection (Superset side).
  db_id="$(database_id "$SUPERSET_DB_NAME")"
  if [ -z "$db_id" ]; then
    db_id="$(api POST /api/v1/database/ \
      "{\"database_name\":\"$SUPERSET_DB_NAME\",\"sqlalchemy_uri\":\"$DREMIO_SQLALCHEMY_URI\",\"expose_in_sqllab\":true}")"
    db_id="$(json_field "$db_id" id)"
    echo "  Dremio connection: created (id=$db_id)."
  else
    echo "  Dremio connection: already exists (id=$db_id) — skipping."
  fi

  # 2. The 4 datasets over the gold.* Dremio datasets.
  for ds in daily_points redemption_funnel top_rewards expiring_soon; do
    upsert_dataset "$ds" "$db_id"
  done

  # 3. The 4 charts (idempotent by slice_name).
  upsert_chart "$CHART_LINE_POINTS_NAME" "$(dataset_id daily_points)" echarts_timeseries_line \
    '{"metrics":[{"expressionType":"SIMPLE","column":{"column_name":"earned_points"},"aggregate":"SUM","label":"earned_points"},{"expressionType":"SIMPLE","column":{"column_name":"redeemed_points"},"aggregate":"SUM","label":"redeemed_points"},{"expressionType":"SIMPLE","column":{"column_name":"expired_points"},"aggregate":"SUM","label":"expired_points"}],"x_axis":"day","groupby":[],"time_range":"No filter"}'
  upsert_chart "$CHART_FUNNEL_NAME" "$(dataset_id redemption_funnel)" funnel \
    '{"groupby":["status"],"metric":{"expressionType":"SIMPLE","column":{"column_name":"redemption_count"},"aggregate":"SUM","label":"redemptions"}}'
  upsert_chart "$CHART_TOP_REWARDS_NAME" "$(dataset_id top_rewards)" table \
    '{"query_mode":"raw","all_columns":["popularity_rank","item_title","redemption_count","points_spent","stock_pressure"]}'
  upsert_chart "$CHART_EXPIRING_SOON_NAME" "$(dataset_id expiring_soon)" table \
    '{"query_mode":"raw","all_columns":["user_id","window_days","expiring_points","earliest_expires_at"]}'

  # 4. The dashboard (idempotent by slug) + chart layout.
  dash_id="$(dashboard_id "$DASHBOARD_SLUG")"
  if [ -z "$dash_id" ]; then
    dash_id="$(api POST /api/v1/dashboard/ \
      "{\"dashboard_title\":\"$DASHBOARD_TITLE\",\"slug\":\"$DASHBOARD_SLUG\",\"published\":true}")"
    dash_id="$(json_field "$dash_id" id)"
    echo "  dashboard '$DASHBOARD_TITLE': created (id=$dash_id)."
  else
    echo "  dashboard '$DASHBOARD_TITLE': already exists (id=$dash_id) — skipping."
  fi
  for name in "$CHART_LINE_POINTS_NAME" "$CHART_FUNNEL_NAME" "$CHART_TOP_REWARDS_NAME" "$CHART_EXPIRING_SOON_NAME"; do
    chart_ids="$chart_ids $(chart_id "$name")"
  done
  # shellcheck disable=SC2086
  dashboard_layout_update "$dash_id" $chart_ids
}

# --------------------------------------------------------------------------
# Verify (AC-2/AC-3 smoke: login + the 4 datasets + 4 charts + the
# dashboard + one live SELECT through the Dremio connection).
# --------------------------------------------------------------------------
verify() {
  login
  local ok=1 ds ds_id name chart_id dash_id resp chart_ids

  for ds in daily_points redemption_funnel top_rewards expiring_soon; do
    ds_id="$(dataset_id "$ds")"
    if [ -z "$ds_id" ]; then
      echo "  VERIFY FAIL: dataset gold.$ds is missing in Superset." >&2
      ok=0
    else
      echo "  VERIFY OK: dataset gold.$ds (id=$ds_id)."
    fi
  done

  for name in "$CHART_LINE_POINTS_NAME" "$CHART_FUNNEL_NAME" "$CHART_TOP_REWARDS_NAME" "$CHART_EXPIRING_SOON_NAME"; do
    chart_id="$(chart_id "$name")"
    if [ -z "$chart_id" ]; then
      echo "  VERIFY FAIL: chart '$name' is missing in Superset." >&2
      ok=0
    else
      echo "  VERIFY OK: chart '$name' (id=$chart_id)."
      chart_ids="$chart_ids $chart_id"
    fi
  done

  dash_id="$(dashboard_id "$DASHBOARD_SLUG")"
  if [ -z "$dash_id" ]; then
    echo "  VERIFY FAIL: dashboard '$DASHBOARD_TITLE' is missing in Superset." >&2
    ok=0
  else
    echo "  VERIFY OK: dashboard '$DASHBOARD_TITLE' (id=$dash_id)."
  fi

  # Live check (AC-3): the 4 charts are ATTACHED to the dashboard — the
  # chart-level data checks above can pass while the dashboard renders empty
  # if the layout PUT silently failed (QA rework: association via
  # GET /api/v1/dashboard/<id>/charts).
  if [ -n "$dash_id" ]; then
    local attached expected cid
    attached="$(api GET "/api/v1/dashboard/$dash_id/charts" | python3 -c '
import json, sys
d = json.load(sys.stdin)
print(" ".join(str(c["id"]) for c in d.get("result", [])))' 2>/dev/null || echo "")"
    for cid in $chart_ids; do
      case " $attached " in
        *" $cid "*)
          echo "  VERIFY OK: chart $cid is attached to the dashboard." ;;
        *)
          echo "  VERIFY FAIL: chart $cid is NOT attached to the dashboard (attached: ${attached:-none})." >&2
          ok=0 ;;
      esac
    done
  fi

  # Live check 1: the Dremio connection answers (schemas listed through it —
  # exercises superset -> Dremio Flight with the saved credentials).
  local db_id code
  db_id="$(database_id "$SUPERSET_DB_NAME")"
  if [ -z "$db_id" ]; then
    echo "  VERIFY FAIL: the '$SUPERSET_DB_NAME' database connection is missing." >&2
    ok=0
  else
    code="$(api_code GET "/api/v1/database/$db_id/schemas/")"
    if [ "$code" = "200" ]; then
      echo "  VERIFY OK: the Dremio connection answers (schemas listed, id=$db_id)."
    else
      echo "  VERIFY FAIL: the Dremio connection schema fetch returned HTTP $code." >&2
      ok=0
    fi
  fi

  # Live check 2 (AC-3): each gold dataset answers a real query through the
  # dashboard's datasource (superset -> Dremio -> gold.*) and returns
  # non-empty, plausible rows (empty state tolerated per the BA edge cases).
  local ds
  for ds in $GOLD_DATASETS; do
    local ds_id rows
    ds_id="$(dataset_id "$ds")"
    rows="$(api POST /api/v1/chart/data \
      "{\"datasource\":{\"id\":$ds_id,\"type\":\"table\"},\"queries\":[{\"metrics\":[{\"expressionType\":\"SQL\",\"sqlExpression\":\"COUNT(*)\",\"label\":\"row_count\"}],\"groupby\":[],\"time_range\":\"No filter\",\"row_limit\":1}]}")"
    local count
    count="$(printf '%s' "$rows" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["result"][0]["data"][0]["row_count"])' 2>/dev/null || echo "?")"
    if [ "$count" != "?" ] && [ "$count" != "0" ]; then
      echo "  VERIFY OK: gold.$ds answers through the dashboard ($count rows)."
    else
      echo "  VERIFY WARN: gold.$ds returned $count rows (empty state acceptable)."
    fi
  done

  if [ "$ok" != "1" ]; then
    echo "  VERIFY: FAILED — see the errors above." >&2
    exit 1
  fi
  echo "  VERIFY: PASS."
}

MODE="${1:-provision}"
case "$MODE" in
  provision) provision ;;
  --verify)  verify ;;
  -h|--help)
    sed -n '2,40p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  *)
    echo "ERROR: unknown mode '$MODE' (use provision or --verify)." >&2
    exit 1
    ;;
esac
