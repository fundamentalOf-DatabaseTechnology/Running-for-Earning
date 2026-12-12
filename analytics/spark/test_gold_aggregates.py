# ============================================================================
# KAN-14: offline unit test for the gold aggregate computations.
#
# Runs with plain spark-submit - NO MinIO / Iceberg / JDBC catalog needed
# (mirrors the KAN-13 test_silver_decoders.py pattern):
#
#   docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
#     --profile analytics exec spark /opt/spark/bin/spark-submit \
#     --master local[1] --driver-memory 512m /opt/spark/jobs/test_gold_aggregates.py
#
# The fixtures are silver-shaped DataFrames (columns exactly as the
# silver.<table> DDL) with an INJECTED "now", so the four compute_* functions
# in gold_stream.py - the exact code that runs in the live refresh cycle -
# are checked against the AC-2..AC-5 reference-SQL semantics:
#
#   1. daily_points    - UTC-day bucketing + earn/redeem/expired
#                        classification (expiry_adjustment rows count as
#                        expired; 'redemption%' rows as redeemed; unknown
#                        reasons only in net_points)
#   2. redemption_funnel - status rule: used iff used_at IS NOT NULL, else
#                        expired iff created_at + voucher_valid_days < now()
#                        (STRICT '<' - the exact boundary counts as pending)
#   3. expiring_soon   - cumulative 30/60/90-day windows, only positive
#                        deltas with a future expires_at, one row per
#                        (user, window) with expiring_points > 0
#   4. top_rewards     - ranking (count DESC, item_id ASC) + stock_pressure
#                        enum ('out_of_stock'=0, 'low'=1-5, 'healthy'>5)
#   5. full-overwrite idempotency - the recompute is deterministic (same
#                        silver input -> identical gold rows, excluding
#                        _refreshed_at) and key-unique, so repeated INSERT
#                        OVERWRITE cycles converge with no duplicates.
#
# Exits non-zero on the first failed check group.
# ============================================================================
from datetime import datetime

from pyspark.sql import SparkSession
from pyspark.sql import functions as F
from pyspark.sql.types import (
    IntegerType,
    StringType,
    StructField,
    StructType,
    TimestampType,
)

import gold_stream as gs

NOW = datetime(2026, 6, 15, 12, 0, 0)  # fixed "now" - boundaries chosen well away


def ledger_df(spark, rows):
    schema = StructType(
        [
            StructField("user_id", IntegerType()),
            StructField("delta", IntegerType()),
            StructField("reason", StringType()),
            StructField("created_at", TimestampType()),
            StructField("expires_at", TimestampType()),
        ]
    )
    return spark.createDataFrame(rows, schema)


def redemptions_df(spark, rows):
    schema = StructType(
        [
            StructField("item_id", IntegerType()),
            StructField("user_id", IntegerType()),
            StructField("cost", IntegerType()),
            StructField("fulfillment", StringType()),
            StructField("used_at", TimestampType()),
            StructField("created_at", TimestampType()),
        ]
    )
    return spark.createDataFrame(rows, schema)


def items_df(spark, rows):
    schema = StructType(
        [
            StructField("id", IntegerType()),
            StructField("slug", StringType()),
            StructField("title", StringType()),
            StructField("stock", IntegerType()),
            StructField("voucher_valid_days", IntegerType()),
        ]
    )
    return spark.createDataFrame(rows, schema)


def dicts(df, *order_cols):
    return [r.asDict() for r in df.orderBy(*order_cols).collect()]


def main():
    spark = (
        SparkSession.builder.master("local[1]")
        .appName("kan14-gold-aggregates-test")
        # UTC session timezone = pinned "UTC day" semantics (same as the job).
        .config("spark.sql.session.timeZone", "UTC")
        .getOrCreate()
    )
    spark.sparkContext.setLogLevel("ERROR")

    failures = []

    def check(name, actual, expected):
        ok = actual == expected
        print(f"{'PASS' if ok else 'FAIL'} {name}: {actual!r}" + ("" if ok else f" != {expected!r}"))
        if not ok:
            failures.append(name)

    # ------------------------------------------------------------------
    # 1. gold.daily_points - UTC-day bucketing + classification (AC-2)
    # ------------------------------------------------------------------
    d1 = datetime(2026, 1, 10, 9, 0, 0)  # UTC day 2026-01-10
    d2 = datetime(2026, 1, 11, 23, 30, 0)  # UTC day 2026-01-11 (near midnight!)
    ledger = ledger_df(
        spark,
        [
            # day 1: earn +100, welcome bonus +50, redemption -30
            (1, 100, "run_credit — morning run", d1, datetime(2027, 1, 10)),
            (1, 50, "welcome_bonus", d1, datetime(2027, 1, 10)),
            (1, -30, "redemption — Coffee", d1, None),
            # day 2 (23:30 UTC - must stay on 2026-01-11 under UTC day):
            # expiry adjustment -20 (expired), unknown reason -5 (net only), earn +10
            (2, -20, "expiry_adjustment", d2, None),
            (2, -5, "mystery_unknown_reason", d2, None),
            (2, 10, "run_credit — evening run", d2, datetime(2027, 1, 11)),
        ],
    )
    daily = gs.compute_daily_points(ledger)
    rows = dicts(daily, "day")
    check("daily_points: exactly the 2 UTC days", [r["day"] for r in rows], [d1.date(), d2.date()])
    day1, day2 = rows[0], rows[1]
    check(
        "daily_points day1: earned/redeemed/expired/net",
        (day1["earned_points"], day1["redeemed_points"], day1["expired_points"], day1["net_points"]),
        (150, 30, 0, 120),
    )
    check(
        "daily_points day2: expiry_adjustment = expired, unknown reason net-only",
        (day2["earned_points"], day2["redeemed_points"], day2["expired_points"], day2["net_points"]),
        (10, 0, 20, -15),
    )
    # redemption-like POSITIVE delta must count as earned (reference-SQL CASE order)
    odd = gs.compute_daily_points(
        ledger_df(spark, [(1, 5, "redemption — refund-style positive", d1, None)])
    ).collect()[0]
    check(
        "daily_points: positive delta with 'redemption%' reason counts as earned",
        (odd["earned_points"], odd["redeemed_points"], odd["net_points"]),
        (5, 0, 5),
    )

    # ------------------------------------------------------------------
    # 2. gold.redemption_funnel - voucher status rule (AC-3)
    # ------------------------------------------------------------------
    items = items_df(
        spark,
        [
            (1, "coffee", "Coffee", 5, 7),  # short validity
            (2, "water", "Water", 20, 30),
            (3, "backpack", "Backpack", 10, 365),
        ],
    )
    before_boundary = datetime(2026, 6, 1, 0, 0, 0)  # +30d = 2026-07-01 > NOW -> pending
    exact_boundary = datetime(2026, 5, 16, 12, 0, 0)  # +30d = NOW exactly -> strict '<' -> pending
    after_boundary = datetime(2026, 5, 1, 0, 0, 0)  # +7d = 2026-05-08 < NOW -> expired
    redemptions = redemptions_df(
        spark,
        [
            (1, 1, 30, "digital", datetime(2026, 6, 2), datetime(2026, 6, 1)),  # used
            (1, 2, 30, "digital", None, after_boundary),  # expired (7d validity)
            (2, 3, 10, "physical", None, before_boundary),  # pending (recent, item validity 30d)
            (2, 4, 10, "physical", None, exact_boundary),  # boundary -> strict '<' -> pending
            (3, 1, 100, "digital", None, datetime(2026, 6, 10)),  # pending
        ],
    )
    funnel = gs.compute_redemption_funnel(redemptions, items, NOW)
    frows = dicts(funnel, "item_id", "status")
    # expected rows: (1, digital, used), (1, digital, expired), (2, physical, pending [2 rows]),
    # (3, digital, pending)
    check("funnel: 4 rows (INNER-JOIN, grouped by item/fulfillment/status)", len(frows), 4)
    by_key = {(r["item_id"], r["fulfillment"], r["status"]): r for r in frows}
    check("funnel: used when used_at IS NOT NULL", by_key[(1, "digital", "used")]["redemption_count"], 1)
    check(
        "funnel: expired when not used and created_at + voucher_valid_days < now (strict)",
        by_key[(1, "digital", "expired")]["redemption_count"],
        1,
    )
    check(
        "funnel: boundary (created_at + validity == now) is pending, not expired",
        by_key[(2, "physical", "pending")]["redemption_count"],
        2,
    )
    check(
        "funnel: distinct_users over the pending item2 group",
        by_key[(2, "physical", "pending")]["distinct_users"],
        2,
    )
    check(
        "funnel: points_spent = SUM(cost)",
        (by_key[(1, "digital", "used")]["points_spent"], by_key[(3, "digital", "pending")]["points_spent"]),
        (30, 100),
    )
    check(
        "funnel: item slug/title carried from reward_items",
        (by_key[(1, "digital", "used")]["item_slug"], by_key[(1, "digital", "used")]["item_title"]),
        ("coffee", "Coffee"),
    )

    # ------------------------------------------------------------------
    # 3. gold.expiring_soon - cumulative 30/60/90 windows (AC-4)
    # ------------------------------------------------------------------
    ledger2 = ledger_df(
        spark,
        [
            (1, 100, "run_credit", datetime(2026, 5, 1), datetime(2026, 6, 25)),  # +10d: 30/60/90
            (1, 50, "run_credit", datetime(2026, 5, 2), datetime(2026, 7, 30)),  # +45d: 60/90
            (1, 25, "run_credit", datetime(2026, 5, 3), datetime(2026, 12, 31)),  # +199d: none
            (2, 40, "welcome_bonus", datetime(2026, 5, 4), datetime(2026, 8, 24)),  # +70d: 90 only
            (3, 30, "run_credit", datetime(2026, 5, 5), datetime(2026, 6, 10)),  # past: excluded
            (1, -100, "expiry_adjustment", datetime(2026, 5, 6), None),  # negative delta: excluded
            (4, 60, "run_credit", datetime(2026, 5, 7), None),  # no expires_at: excluded
        ],
    )
    expiring = gs.compute_expiring_soon(ledger2, NOW)
    erows = dicts(expiring, "user_id", "window_days")
    got = {(r["user_id"], r["window_days"]): (r["expiring_points"], r["earliest_expires_at"]) for r in erows}
    check(
        "expiring_soon: (user1, 30) = 100 @ +10d",
        got[(1, 30)],
        (100, datetime(2026, 6, 25)),
    )
    check(
        "expiring_soon: cumulative - (user1, 60) and (user1, 90) include the +45d batch",
        (got[(1, 60)][0], got[(1, 90)][0]),
        (150, 150),
    )
    check("expiring_soon: earliest_expires_at = MIN(expires_at)", got[(1, 90)][1], datetime(2026, 6, 25))
    check(
        "expiring_soon: user2 appears only in the 90-day window",
        sorted(w for (u, w) in got if u == 2),
        [90],
    )
    check(
        "expiring_soon: users with nothing in a window are absent",
        sorted({u for (u, _w) in got}),
        [1, 2],
    )
    check("expiring_soon: expiring_points > 0 only (no zero rows)", all(v[0] > 0 for v in got.values()), True)

    # ------------------------------------------------------------------
    # 4. gold.top_rewards - ranking + stock_pressure enum (AC-5)
    # ------------------------------------------------------------------
    items2 = items_df(
        spark,
        [
            (1, "a", "Item A", 0, 30),  # out_of_stock
            (2, "b", "Item B", 3, 30),  # low
            (3, "c", "Item C", 10, 30),  # healthy
            (4, "d", "Item D", 5, 30),  # low (upper bound inclusive)
            (5, "e", "Item E", 1, 30),  # no redemptions -> absent
        ],
    )
    redemptions2 = redemptions_df(
        spark,
        [
            (1, 1, 10, "digital", None, datetime(2026, 6, 1)),
            (1, 2, 20, "digital", None, datetime(2026, 6, 2)),
            (2, 1, 5, "digital", None, datetime(2026, 6, 1)),
            (2, 2, 5, "physical", None, datetime(2026, 6, 2)),
            (2, 3, 5, "digital", None, datetime(2026, 6, 3)),
            (3, 1, 100, "digital", None, datetime(2026, 6, 4)),
            (4, 1, 7, "digital", None, datetime(2026, 6, 5)),
        ],
    )
    top = gs.compute_top_rewards(redemptions2, items2)
    trows = dicts(top, "popularity_rank")
    check("top_rewards: only items with >= 1 redemption, ranked 1..n", [r["popularity_rank"] for r in trows], [1, 2, 3, 4])
    check(
        "top_rewards: rank order = count DESC, item_id ASC on ties",
        [r["item_id"] for r in trows],
        [2, 1, 3, 4],
    )
    check(
        "top_rewards: redemption_count / points_spent per item",
        [(r["redemption_count"], r["points_spent"]) for r in trows],
        [(3, 15), (2, 30), (1, 100), (1, 7)],
    )
    check(
        "top_rewards: current_stock = reward_items.stock",
        {r["item_id"]: r["current_stock"] for r in trows},
        {1: 0, 2: 3, 3: 10, 4: 5},
    )
    check(
        "top_rewards: stock_pressure enum (0 -> out_of_stock, 1-5 -> low, >5 -> healthy)",
        {r["item_id"]: r["stock_pressure"] for r in trows},
        {1: "out_of_stock", 2: "low", 3: "healthy", 4: "low"},
    )
    check(
        "top_rewards: slug/title carried from reward_items",
        trows[0]["item_slug"],
        "b",
    )

    # ------------------------------------------------------------------
    # 5. Full-overwrite idempotency: determinism + key uniqueness
    #    (INSERT OVERWRITE replays converge to identical rows)
    # ------------------------------------------------------------------
    # Determinism: the same silver input recomputed twice (fresh compute
    # calls, as every refresh cycle does) yields IDENTICAL rows.
    again_daily = dicts(gs.compute_daily_points(ledger), "day")
    check("idempotency: daily_points recompute is deterministic", again_daily, dicts(daily, "day"))
    again_funnel = dicts(gs.compute_redemption_funnel(redemptions, items, NOW), "item_id", "status")
    check("idempotency: redemption_funnel recompute is deterministic", again_funnel, frows)
    again_expiring = dicts(gs.compute_expiring_soon(ledger2, NOW), "user_id", "window_days")
    check("idempotency: expiring_soon recompute is deterministic", again_expiring, erows)
    again_top = dicts(gs.compute_top_rewards(redemptions2, items2), "popularity_rank")
    check("idempotency: top_rewards recompute is deterministic", again_top, trows)
    # Key uniqueness - no duplicate keys across repeated overwrite cycles:
    check("idempotency: daily_points key-unique per day", len({r["day"] for r in again_daily}), len(again_daily))
    check(
        "idempotency: funnel key-unique per (item, fulfillment, status)",
        len({(r["item_id"], r["fulfillment"], r["status"]) for r in again_funnel}),
        len(again_funnel),
    )
    check(
        "idempotency: expiring_soon key-unique per (user, window)",
        len({(r["user_id"], r["window_days"]) for r in again_expiring}),
        len(again_expiring),
    )
    check("idempotency: top_rewards key-unique per item_id", len({r["item_id"] for r in again_top}), len(again_top))
    # Time-movement sanity: a LATER now() moves a 45d point out of the 60d
    # window without any input change (gold = pure function of (silver, now())).
    later = dicts(gs.compute_expiring_soon(ledger2, datetime(2026, 7, 15, 12, 0, 0)), "user_id", "window_days")
    check(
        "time movement: with now() +30d the +10d/+45d points left the 30d window entirely",
        sorted({(r["user_id"], r["window_days"]) for r in later}),
        [(1, 30), (1, 60), (1, 90), (2, 60), (2, 90)],
    )

    # Pinned schemas sanity: every gold table ends with the audit column.
    for table, cols in gs.GOLD_TABLES.items():
        check(f"schema: {table} ends with _refreshed_at", cols[-1], "_refreshed_at TIMESTAMP")
    check("schema: exactly 4 gold tables", sorted(gs.GOLD_TABLES), ["daily_points", "expiring_soon", "redemption_funnel", "top_rewards"])

    spark.stop()
    if failures:
        print(f"\nFAILED: {len(failures)} check(s): {failures}")
        raise SystemExit(1)
    print("\nAll checks passed.")


if __name__ == "__main__":
    main()
