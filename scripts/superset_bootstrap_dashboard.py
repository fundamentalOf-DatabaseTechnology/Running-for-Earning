"""
Running & Earning: create the gold datasets, charts and the "Rewards Economy" dashboard in Superset
through its REST API. Idempotent: re-running updates the existing objects (matched by name) in place.

Datasets are virtual (SELECT * FROM minio."lake-gold".gold.<table>) on the existing Dremio connection.

Usage (repo root, dashboard stack running):
  docker compose -f docker-compose.dashboard.yml cp scripts/superset_bootstrap_dashboard.py superset:/tmp/bootstrap.py
  docker compose -f docker-compose.dashboard.yml exec superset /app/.venv/bin/python /tmp/bootstrap.py

Env: SUPERSET_URL (default http://localhost:8088), SUPERSET_USER / SUPERSET_PASSWORD (admin / admin),
     DREMIO_DB_ID (default 1), PUBLIC_URL (default http://localhost:8088, used only for printed links).
"""
import json
import os
import sys
import uuid

import requests

BASE = os.environ.get("SUPERSET_URL", "http://localhost:8088").rstrip("/")
PUBLIC = os.environ.get("PUBLIC_URL", "http://localhost:8088").rstrip("/")
DB_ID = int(os.environ.get("DREMIO_DB_ID", "1"))
DASHBOARD_TITLE = "Rewards Economy"
DASHBOARD_SLUG = "rewards-economy"

# table -> temporal column
DATASETS = {
    "daily_points": "day",
    "top_users": "as_of",
    "top_rewards": "as_of",
    "redemption_funnel": "as_of",
    "expiring_soon": "as_of",
}

s = requests.Session()


def api(method, path, **kw):
    r = s.request(method, f"{BASE}/api/v1{path}", **kw)
    if r.status_code >= 400:
        sys.exit(f"{method} {path} -> {r.status_code}: {r.text[:800]}")
    return r.json() if r.text else {}


def login():
    tok = s.post(f"{BASE}/api/v1/security/login", json={
        "username": os.environ.get("SUPERSET_USER", "admin"),
        "password": os.environ.get("SUPERSET_PASSWORD", "admin"),
        "provider": "db", "refresh": True,
    })
    tok.raise_for_status()
    s.headers["Authorization"] = f"Bearer {tok.json()['access_token']}"
    csrf = api("GET", "/security/csrf_token/")["result"]
    s.headers.update({"X-CSRFToken": csrf, "Referer": BASE})


def find(resource, col, value):
    q = {"filters": [{"col": col, "opr": "eq", "value": value}], "page_size": 100}
    res = api("GET", f"/{resource}/", params={"q": to_rison(q)})["result"]
    return res[0] if res else None


def to_rison(o):
    if isinstance(o, dict):
        return "(" + ",".join(f"{k}:{to_rison(v)}" for k, v in o.items()) + ")"
    if isinstance(o, list):
        return "!(" + ",".join(to_rison(v) for v in o) + ")"
    if isinstance(o, bool):
        return "!t" if o else "!f"
    if isinstance(o, (int, float)):
        return str(o)
    return "'" + str(o).replace("!", "!!").replace("'", "!'") + "'"


COL_KEYS = {"id", "column_name", "type", "verbose_name", "description", "expression", "extra",
            "filterable", "groupby", "is_active", "is_dttm", "python_date_format", "uuid"}


def ensure_dataset(table, dttm):
    sql = f'SELECT * FROM minio."lake-gold".gold.{table}'
    existing = find("dataset", "table_name", table)
    if existing:
        ds_id = existing["id"]
        api("PUT", f"/dataset/{ds_id}", json={"sql": sql})
    else:
        ds_id = api("POST", "/dataset/", json={"database": DB_ID, "table_name": table, "sql": sql})["id"]
    api("PUT", f"/dataset/{ds_id}/refresh")  # pull column metadata from Dremio
    cols = api("GET", f"/dataset/{ds_id}")["result"]["columns"]
    names = [c["column_name"] for c in cols]
    if dttm not in names:
        sys.exit(f"dataset {table}: temporal column {dttm!r} not found in {names}")
    out = []
    for c in cols:
        c = {k: v for k, v in c.items() if k in COL_KEYS and v is not None}
        if c["column_name"] == dttm:
            c["is_dttm"] = True
        out.append(c)
    api("PUT", f"/dataset/{ds_id}", json={"main_dttm_col": dttm, "columns": out})
    return ds_id


def metric(col, label=None, agg="SUM"):
    return {"expressionType": "SIMPLE", "column": {"column_name": col}, "aggregate": agg,
            "label": label or col}


def chart_specs(ds):
    common = {"adhoc_filters": [], "time_range": "No filter"}
    big = lambda col, label: {
        "viz_type": "big_number_total", "metric": metric(col, label),
        "subheader": "points across all users", "y_axis_format": "SMART_NUMBER", **common}
    return [
        ("Points expiring in 30 days", "expiring_soon", big("expiring_30d", "Expiring ≤ 30 days")),
        ("Points expiring in 60 days", "expiring_soon", big("expiring_60d", "Expiring ≤ 60 days")),
        ("Points expiring in 90 days", "expiring_soon", big("expiring_90d", "Expiring ≤ 90 days")),
        ("Daily points: earned vs redeemed vs net", "daily_points", {
            "viz_type": "echarts_timeseries_line", "x_axis": "day", "time_grain_sqla": "P1D",
            "metrics": [metric("points_earned"), metric("points_redeemed"), metric("net_points")],
            "groupby": [], "row_limit": 10000, "show_legend": True, "markerEnabled": True,
            "rich_tooltip": True, "x_axis_title": "day", **common}),
        ("Top users", "top_users", {
            "viz_type": "table", "query_mode": "raw",
            "all_columns": ["rank", "user_id", "total_distance_km", "runs", "total_points",
                            "last_run_at", "as_of"],
            "order_by_cols": [json.dumps(["rank", True])], "row_limit": 100, **common}),
        ("Top rewards", "top_rewards", {
            "viz_type": "table", "query_mode": "raw",
            "all_columns": ["rank", "title", "fulfillment", "cost", "redemptions", "points_spent",
                            "vouchers_used", "stock_remaining", "stock_pressure", "out_of_stock"],
            "order_by_cols": [json.dumps(["rank", True])], "row_limit": 100, **common}),
        ("Redemption funnel by voucher status", "redemption_funnel", {
            "viz_type": "echarts_timeseries_bar", "x_axis": "voucher_status",
            "metrics": [metric("redemptions")], "groupby": [], "orientation": "vertical",
            "row_limit": 1000, "show_legend": False, "x_axis_title": "voucher_status", **common}),
    ]


def ensure_dashboard():
    existing = find("dashboard", "dashboard_title", DASHBOARD_TITLE)
    if existing:
        return existing["id"]
    return api("POST", "/dashboard/", json={
        "dashboard_title": DASHBOARD_TITLE, "slug": DASHBOARD_SLUG, "published": True})["id"]


def ensure_chart(name, ds_id, params, dash_id):
    params = {**params, "datasource": f"{ds_id}__table"}
    body = {"slice_name": name, "viz_type": params["viz_type"], "datasource_id": ds_id,
            "datasource_type": "table", "params": json.dumps(params), "dashboards": [dash_id]}
    existing = find("chart", "slice_name", name)
    if existing:
        api("PUT", f"/chart/{existing['id']}", json=body)
        cid = existing["id"]
    else:
        cid = api("POST", "/chart/", json=body)["id"]
    return cid, api("GET", f"/chart/{cid}")["result"].get("uuid")


def layout(charts):
    # rows of (chart index, width); grid is 12 columns wide
    rows = [[(0, 4), (1, 4), (2, 4)], [(3, 12)], [(4, 6), (5, 6)], [(6, 12)]]
    pos = {
        "DASHBOARD_VERSION_KEY": "v2",
        "ROOT_ID": {"type": "ROOT", "id": "ROOT_ID", "children": ["GRID_ID"]},
        "GRID_ID": {"type": "GRID", "id": "GRID_ID", "children": [], "parents": ["ROOT_ID"]},
        "HEADER_ID": {"id": "HEADER_ID", "type": "HEADER", "meta": {"text": DASHBOARD_TITLE}},
    }
    for r, row in enumerate(rows):
        rid = f"ROW-{r}"
        pos["GRID_ID"]["children"].append(rid)
        pos[rid] = {"type": "ROW", "id": rid, "children": [], "parents": ["ROOT_ID", "GRID_ID"],
                    "meta": {"background": "BACKGROUND_TRANSPARENT"}}
        for i, width in row:
            name, cid, cuuid = charts[i]
            key = f"CHART-{cid}"
            pos[rid]["children"].append(key)
            pos[key] = {"type": "CHART", "id": key, "children": [],
                        "parents": ["ROOT_ID", "GRID_ID", rid],
                        "meta": {"chartId": cid, "width": width, "height": 30 if i < 3 else 60,
                                 "sliceName": name, "uuid": cuuid or str(uuid.uuid4())}}
    return pos


def main():
    login()
    ds = {t: ensure_dataset(t, col) for t, col in DATASETS.items()}
    for t, i in ds.items():
        print(f"dataset {t}: id={i} temporal={DATASETS[t]}")
    dash_id = ensure_dashboard()
    charts = []
    for name, table, params in chart_specs(ds):
        cid, cuuid = ensure_chart(name, ds[table], params, dash_id)
        charts.append((name, cid, cuuid))
        print(f"chart {cid}: {name}  {PUBLIC}/explore/?slice_id={cid}")
    api("PUT", f"/dashboard/{dash_id}", json={
        "position_json": json.dumps(layout(charts)), "published": True, "slug": DASHBOARD_SLUG,
        "json_metadata": json.dumps({"positions": layout(charts), "cross_filters_enabled": True,
                                     "refresh_frequency": 0, "color_scheme": ""})})
    print(f"dashboard {dash_id}: {DASHBOARD_TITLE}  {PUBLIC}/superset/dashboard/{DASHBOARD_SLUG}/")


if __name__ == "__main__":
    main()
