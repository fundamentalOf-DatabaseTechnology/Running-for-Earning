"""
Running & Earning: read-only check of the gold layer (stand-in for Dremio/Superset, plan Phases 5-6).

Prints the five gold tables (location, current snapshot, row count, all rows), then cross-checks each one
against the silver layer by recomputing it INDEPENDENTLY in plain Python from collected silver rows (not by
re-running gold's SQL), and prints PASS/FAIL per check:
  daily_points       per-day earned / redeemed / expired / net vs silver.point_ledger (reason mapping as in
                     gold_aggregates.py), and grand totals
  redemption_funnel  counts and points per (item, fulfillment, voucher status at gold's as_of) vs
                     silver.redemptions + silver.reward_items
  top_rewards        one row per item; redemptions, points, vouchers used, stock and ranking vs silver
  expiring_soon      a port of the server's FIFO loop (src/server/ledger.ts) per user at gold's as_of
  top_users          <= 10 rows, per-user distance and top-N order vs silver.runs
  as_of              all time-relative tables were built at the same as_of
A FAIL usually means gold is stale: re-run scripts/gold_aggregates.py. Silver rows are collected to the
driver, which is fine for this dev dataset (tens of rows), not for production volumes.

Strictly read-only: only SELECTs, DESCRIBE and the .history/.snapshots metadata tables. No CREATE, REPLACE,
INSERT, MERGE or maintenance procedures, so no Iceberg snapshot or catalog change is ever made.

Exit codes: 0 all checks PASS | 1 at least one FAIL | 2 a table is missing (run pipeline.py, then
gold_aggregates.py).

Light Spark session for small machines: local[1], driver memory VERIFY_DRIVER_MEMORY (default 512m),
1 shuffle partition, Spark UI off, no Kafka.

Run (repo root; in Git Bash prefix with MSYS_NO_PATHCONV=1):
    docker compose -f docker-compose.yml -f docker-compose.pipeline.yml run --rm --no-deps spark python3 /opt/rr/scripts/verify_gold.py

Environment: VERIFY_DRIVER_MEMORY (512m), SPARK_MASTER (local[1] here), TOP_USERS_LIMIT (10);
S3/catalog settings as in scripts/lakehouse.py.
"""

from __future__ import annotations

import logging
import sys
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from lakehouse import build_spark, env

TOP_USERS_LIMIT = int(env("TOP_USERS_LIMIT", "10"))
GOLD_TABLES = {   # table -> display order
    "gold.daily_points": "day",
    "gold.redemption_funnel": "item_id, voucher_status",
    "gold.expiring_soon": "user_id",
    "gold.top_rewards": "rank",
    "gold.top_users": "rank",
}
SILVER_TABLES = ["silver.point_ledger", "silver.redemptions", "silver.reward_items", "silver.runs"]

LIGHT_CONF = {
    "spark.driver.memory": env("VERIFY_DRIVER_MEMORY", "512m"),
    "spark.ui.enabled": "false",
    "spark.sql.shuffle.partitions": "1",
    "spark.default.parallelism": "1",
    "spark.sql.adaptive.enabled": "false",
}


# --------------------------------------------------------------------------- printing
def table_location(spark, table: str) -> str:
    for row in spark.sql(f"DESCRIBE TABLE EXTENDED {table}").collect():
        if row["col_name"].strip() == "Location":
            return row["data_type"]
    return "?"


def current_snapshot(spark, table: str):
    rows = spark.sql(f"""
        SELECT h.snapshot_id, h.made_current_at, s.operation
          FROM {table}.history h JOIN {table}.snapshots s ON s.snapshot_id = h.snapshot_id
         WHERE h.is_current_ancestor
         ORDER BY h.made_current_at DESC LIMIT 1""").collect()
    return rows[0] if rows else None


def report_table(spark, table: str, order_by: str) -> None:
    snap = current_snapshot(spark, table)
    print(f"\n=== {table}")
    print(f"location : {table_location(spark, table)}")
    print(f"snapshot : {snap['snapshot_id']} ({snap['operation']}, made current {snap['made_current_at']} UTC)"
          if snap else "snapshot : none")
    print(f"rows     : {spark.table(table).count()}")
    spark.sql(f"SELECT * FROM {table} ORDER BY {order_by}").show(100, truncate=False)


# --------------------------------------------------------------------------- independent recomputation
def rows(spark, sql: str) -> list[dict]:
    return [r.asDict() for r in spark.sql(sql).collect()]


def diff(expected: dict, actual: dict) -> str:
    keys = sorted(set(expected) | set(actual), key=str)
    bad = [f"{k}: expected {expected.get(k)} got {actual.get(k)}" for k in keys if expected.get(k) != actual.get(k)]
    return "match" if not bad else "; ".join(bad[:5]) + (f" (+{len(bad) - 5} more)" if len(bad) > 5 else "")


def check_daily_points(spark, ledger) -> list:
    exp = defaultdict(lambda: [0, 0, 0, 0, 0])   # earned, redeemed, expired, net, rows
    for r in ledger:
        e = exp[r["created_at"].date()]
        if r["delta"] > 0:
            e[0] += r["delta"]
        if r["reason"] == "redemption":
            e[1] += -r["delta"]
        if r["reason"] == "expiry_adjustment":
            e[2] += -r["delta"]
        e[3] += r["delta"]
        e[4] += 1
    gold = {r["day"]: [r["points_earned"], r["points_redeemed"], r["points_expired"], r["net_points"], r["ledger_rows"]]
            for r in rows(spark, "SELECT * FROM gold.daily_points")}
    expected = {k: list(v) for k, v in exp.items()}
    totals_e = [sum(v[i] for v in expected.values()) for i in range(4)]
    totals_g = [sum(v[i] for v in gold.values()) for i in range(4)]
    return [
        ("daily_points per day (earned, redeemed, expired, net, rows) = silver.point_ledger",
         gold == expected, diff(expected, gold)),
        ("daily_points totals earned/redeemed/expired/net = silver.point_ledger",
         totals_g == totals_e, f"gold {totals_g} vs silver {totals_e}"),
    ]


def voucher_status(used_at, created_at, valid_days, as_of) -> str:
    if used_at is not None:
        return "Used"
    if valid_days is None:
        return "Unknown"
    return "Expired" if as_of >= created_at + timedelta(days=valid_days) else "Active"


def check_funnel(spark, redemptions, items, as_of) -> list:
    exp = defaultdict(lambda: [0, 0])
    for r in redemptions:
        item = items.get(r["item_id"])
        status = voucher_status(r["used_at"], r["created_at"], item and item["voucher_valid_days"], as_of)
        k = (r["item_id"], r["fulfillment"], status)
        exp[k][0] += 1
        exp[k][1] += r["cost"]
    gold = {(r["item_id"], r["fulfillment"], r["voucher_status"]): [r["redemptions"], r["points_spent"]]
            for r in rows(spark, "SELECT * FROM gold.redemption_funnel")}
    expected = {k: list(v) for k, v in exp.items()}
    total_g = sum(v[0] for v in gold.values())
    return [
        ("redemption_funnel per (item, fulfillment, status) counts and points = silver", gold == expected,
         diff(expected, gold)),
        ("redemption_funnel total redemptions = silver.redemptions rows", total_g == len(redemptions),
         f"gold {total_g} vs silver {len(redemptions)}"),
    ]


def check_top_rewards(spark, redemptions, items) -> list:
    per = defaultdict(lambda: [0, 0, 0])
    for r in redemptions:
        per[r["item_id"]][0] += 1
        per[r["item_id"]][1] += r["cost"]
        per[r["item_id"]][2] += r["used_at"] is not None
    expected = {i: [per[i][0], per[i][1], per[i][2], it["stock"]] for i, it in items.items()}
    gold_rows = rows(spark, "SELECT * FROM gold.top_rewards ORDER BY rank")
    gold = {r["item_id"]: [r["redemptions"], r["points_spent"], r["vouchers_used"], r["stock_remaining"]]
            for r in gold_rows}

    def pressure(i):
        n, s = per[i][0], items[i]["stock"]
        return n / (n + s) if n + s else -1.0

    order = sorted(items, key=lambda i: (-per[i][0], -pressure(i), i))
    pressures_ok = all(r["stock_pressure"] is None if per[r["item_id"]][0] + items[r["item_id"]]["stock"] == 0
                       else abs(float(r["stock_pressure"]) - pressure(r["item_id"])) < 0.0001 for r in gold_rows)
    return [
        ("top_rewards one row per reward item", len(gold_rows) == len(items),
         f"gold {len(gold_rows)} vs silver.reward_items {len(items)}"),
        ("top_rewards redemptions/points/used/stock per item = silver", gold == expected, diff(expected, gold)),
        ("top_rewards rank order and stock_pressure = redemptions/(redemptions+stock)",
         [r["item_id"] for r in gold_rows] == order and pressures_ok,
         f"gold order {[r['item_id'] for r in gold_rows][:5]}... vs expected {order[:5]}..."),
    ]


def expected_expiring(ledger, as_of) -> dict:
    """Port of ledger.ts loadEarnings/totalDebits/getExpiringSoon, generalised to 30/60/90 days.
    Returns user_id -> [ledger_balance, expired_not_adjusted, available_points, 30d, 60d, 90d, next_expiry_at]."""
    by_user = defaultdict(list)
    for r in ledger:
        by_user[r["user_id"]].append(r)
    adjusted = {r["source_ledger_id"] for r in ledger if r["source_ledger_id"] is not None}
    expected = {}
    for user, lrows in by_user.items():
        earnings = sorted((r for r in lrows if r["delta"] > 0), key=lambda r: (r["expires_at"], r["id"]))
        if not earnings:
            continue
        debits = -sum(r["delta"] for r in lrows if r["delta"] < 0)
        balance = sum(r["delta"] for r in lrows)
        cum, out, next_exp = 0, {30: 0, 60: 0, 90: 0, "expired": 0}, None
        for e in earnings:
            cum += e["delta"]
            unspent = min(e["delta"], max(0, cum - debits))
            if e["expires_at"] <= as_of:
                if e["id"] not in adjusted:
                    out["expired"] += unspent
                continue
            for days in (30, 60, 90):
                if e["expires_at"] <= as_of + timedelta(days=days):
                    out[days] += unspent
            if unspent > 0 and (next_exp is None or e["expires_at"] < next_exp):
                next_exp = e["expires_at"]
        expected[user] = [balance, out["expired"], balance - out["expired"], out[30], out[60], out[90], next_exp]
    return expected


def gold_expiring(gold_rows) -> dict:
    return {r["user_id"]: [r["ledger_balance"], r["expired_not_adjusted"], r["available_points"],
                           r["expiring_30d"], r["expiring_60d"], r["expiring_90d"], r["next_expiry_at"]]
            for r in gold_rows}


def check_expiring(spark, ledger, as_of) -> list:
    expected = expected_expiring(ledger, as_of)
    gold = gold_expiring(rows(spark, "SELECT * FROM gold.expiring_soon"))
    return [("expiring_soon per user = FIFO recomputation (ledger.ts rule) at as_of", gold == expected,
             diff(expected, gold))]


def check_top_users(spark, runs) -> list:
    km = defaultdict(Decimal)
    for r in runs:
        km[r["user_id"]] += r["distance_km"]
    gold_rows = rows(spark, "SELECT * FROM gold.top_users ORDER BY rank")
    expected_order = sorted(km, key=lambda u: (-km[u], u))[:TOP_USERS_LIMIT]
    bad = [r["user_id"] for r in gold_rows if km.get(r["user_id"]) != r["total_distance_km"]]
    return [
        (f"top_users has at most {TOP_USERS_LIMIT} rows", len(gold_rows) <= TOP_USERS_LIMIT, f"{len(gold_rows)} rows"),
        ("top_users total_distance_km = silver.runs per user", not bad, "all users match" if not bad else f"users {bad}"),
        (f"top_users = top {TOP_USERS_LIMIT} users by distance in rank order",
         [r["user_id"] for r in gold_rows] == expected_order,
         f"gold {[r['user_id'] for r in gold_rows]} vs silver {expected_order}"),
    ]


# --------------------------------------------------------------------------- main
def main() -> int:
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    spark = build_spark("rr-verify-gold", master=env("SPARK_MASTER", "local[1]"),
                        overrides=LIGHT_CONF, need_kafka=False)
    try:
        missing = [t for t in [*GOLD_TABLES, *SILVER_TABLES] if not spark.catalog.tableExists(t)]
        if missing:
            print(f"MISSING: {', '.join(missing)} not found in the Iceberg catalog. "
                  "Run scripts/pipeline.py (silver) and then scripts/gold_aggregates.py first.")
            return 2

        print(f"Gold layer check (read-only), driver memory {LIGHT_CONF['spark.driver.memory']}, "
              f"master {spark.sparkContext.master}")
        for table, order_by in GOLD_TABLES.items():
            report_table(spark, table, order_by)

        as_ofs = {t: {r["as_of"] for r in rows(spark, f"SELECT DISTINCT as_of FROM {t}")} for t in GOLD_TABLES}
        all_as_of = set().union(*as_ofs.values())
        as_of = max(all_as_of) if all_as_of else None

        ledger = rows(spark, "SELECT id, user_id, delta, reason, expires_at, source_ledger_id, created_at FROM silver.point_ledger")
        redemptions = rows(spark, "SELECT id, item_id, fulfillment, cost, used_at, created_at FROM silver.redemptions")
        items = {r["id"]: r for r in rows(spark, "SELECT id, stock, voucher_valid_days FROM silver.reward_items")}
        runs = rows(spark, "SELECT user_id, distance_km FROM silver.runs")

        print(f"=== consistency checks against silver (gold as_of {as_of} UTC)")
        results = [("all gold tables share one as_of", len(all_as_of) == 1, f"{sorted(map(str, all_as_of))}")]
        results += check_daily_points(spark, ledger)
        results += check_funnel(spark, redemptions, items, as_of)
        results += check_top_rewards(spark, redemptions, items)
        results += check_expiring(spark, ledger, as_of)
        results += check_top_users(spark, runs)
        for name, ok, detail in results:
            print(f"{'PASS' if ok else 'FAIL'}  {name}  ({detail})")
        failed = sum(1 for _, ok, _ in results if not ok)
        if failed:
            print(f"\n{failed} check(s) FAILED. If silver changed since the last gold build, "
                  "re-run scripts/gold_aggregates.py.")
            return 1
        print(f"\nAll {len(results)} checks PASSED.")
        return 0
    finally:
        spark.stop()


if __name__ == "__main__":
    sys.exit(main())
