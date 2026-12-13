"""
Running & Earning: gold aggregates (batch). Rebuilds five Iceberg tables from the silver layer.

All tables share one build time AS_OF (UTC, stored in each table as `as_of`), captured once at start, so the
time-relative tables (redemption_funnel status, expiring_soon windows) are consistent and re-checkable.

gold.daily_points        silver.point_ledger, one row per UTC calendar date of the ledger row's created_at
                         (when the points were credited or debited). Mapping (reason -> bucket; the sign is
                         enforced by point_ledger_sign_chk in schema.sql):
                           welcome_bonus (delta > 0)      -> earned  (also split out as earned_welcome_bonus)
                           run_credit (delta > 0)         -> earned  (also split out as earned_run_credit)
                           redemption (delta < 0)         -> redeemed  (reported as a positive number)
                           expiry_adjustment (delta < 0)  -> expired   (reported as a positive number)
                         Expiry is booked lazily by the server (applyExpiryAdjustments runs on the user's next
                         request), so `expired` is dated when the adjustment row was written, not when the
                         points' expires_at passed.
gold.redemption_funnel   silver.redemptions x silver.reward_items: redemptions and points per item, fulfillment
                         type and voucher status at AS_OF, using the server's voucher_status(): Used if used_at
                         is set, else Expired if AS_OF >= created_at + voucher_valid_days, else Active.
gold.expiring_soon       silver.point_ledger, per user with earning rows: unspent points whose expires_at falls
                         in (AS_OF, AS_OF + 30/60/90 days] (cumulative windows), using the server's FIFO rule
                         from src/server/ledger.ts: earning rows ordered by (expires_at, id) with running total
                         cum; D = all debits so far (redemptions + expiry adjustments, positive);
                         unspent = LEAST(delta, GREATEST(0, cum - D)). This equals the server's result
                         whether or not its lazy expiry pass has run yet (an un-adjusted expired row sits first
                         in FIFO order either way). Also: expired_not_adjusted (expired, unspent, no adjustment
                         row yet) and available_points (= the balance the server would show after its pass).
gold.top_rewards         silver.reward_items x silver.redemptions: every item ranked by redemptions, with
                         points spent, vouchers used, remaining stock and stock_pressure =
                         redemptions / (redemptions + remaining stock), i.e. the share of the item's supply
                         since launch that has been redeemed (stock is decremented once per redemption).
gold.top_users           silver.runs: top 10 users by total distance (ties by user_id).

Each run atomically replaces the tables (CREATE OR REPLACE ... AS SELECT; Iceberg keeps old snapshots).
Data lives under s3a://lake-gold/gold/<table>.

Run (repo root; Git Bash: prefix with MSYS_NO_PATHCONV=1):
    docker compose -f docker-compose.yml -f docker-compose.pipeline.yml run --rm --no-deps spark python3 /opt/rr/scripts/gold_aggregates.py

Environment: TOP_USERS_LIMIT (10); S3/catalog settings in scripts/lakehouse.py.
"""

from __future__ import annotations

import logging
import sys
from datetime import datetime, timezone

from lakehouse import build_spark, ensure_namespace, env, setup_logging, table_location

log = logging.getLogger("rr.gold")

TOP_USERS_LIMIT = int(env("TOP_USERS_LIMIT", "10"))
SILVER = ["silver.point_ledger", "silver.redemptions", "silver.reward_items", "silver.runs"]

# {as_of} is a TIMESTAMP literal (UTC); every table stores it.
GOLD = {
    "gold.daily_points": """
        SELECT CAST(created_at AS DATE)                                                     AS day,
               CAST(SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END) AS BIGINT)              AS points_earned,
               CAST(SUM(CASE WHEN reason = 'welcome_bonus' THEN delta ELSE 0 END) AS BIGINT) AS earned_welcome_bonus,
               CAST(SUM(CASE WHEN reason = 'run_credit' THEN delta ELSE 0 END) AS BIGINT)  AS earned_run_credit,
               CAST(-SUM(CASE WHEN reason = 'redemption' THEN delta ELSE 0 END) AS BIGINT) AS points_redeemed,
               CAST(-SUM(CASE WHEN reason = 'expiry_adjustment' THEN delta ELSE 0 END) AS BIGINT) AS points_expired,
               CAST(SUM(delta) AS BIGINT)                                                   AS net_points,
               COUNT(*)                                                                     AS ledger_rows,
               {as_of}                                                                      AS as_of
          FROM silver.point_ledger
         GROUP BY CAST(created_at AS DATE)
    """,
    "gold.redemption_funnel": """
        SELECT r.item_id,
               i.title                                                   AS item_title,
               r.fulfillment,
               CASE WHEN r.used_at IS NOT NULL THEN 'Used'
                    WHEN i.voucher_valid_days IS NULL THEN 'Unknown'
                    WHEN {as_of} >= r.created_at + make_dt_interval(i.voucher_valid_days) THEN 'Expired'
                    ELSE 'Active' END                                    AS voucher_status,
               COUNT(*)                                                  AS redemptions,
               CAST(SUM(r.cost) AS BIGINT)                               AS points_spent,
               {as_of}                                                   AS as_of
          FROM silver.redemptions r
          LEFT JOIN silver.reward_items i ON i.id = r.item_id
         GROUP BY 1, 2, 3, 4
    """,
    "gold.expiring_soon": """
        WITH debits AS (
            SELECT user_id, CAST(-SUM(delta) AS BIGINT) AS d
              FROM silver.point_ledger WHERE delta < 0 GROUP BY user_id),
        adjusted AS (
            SELECT DISTINCT source_ledger_id AS id FROM silver.point_ledger WHERE source_ledger_id IS NOT NULL),
        earnings AS (
            SELECT e.id, e.user_id, e.delta, e.expires_at,
                   SUM(e.delta) OVER (PARTITION BY e.user_id ORDER BY e.expires_at, e.id
                                      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum,
                   a.id IS NOT NULL AS adjusted
              FROM silver.point_ledger e LEFT JOIN adjusted a ON a.id = e.id
             WHERE e.delta > 0),
        fifo AS (
            SELECT e.*, LEAST(e.delta, GREATEST(0, e.cum - COALESCE(d.d, 0))) AS unspent
              FROM earnings e LEFT JOIN debits d ON d.user_id = e.user_id),
        balances AS (
            SELECT user_id, CAST(SUM(delta) AS BIGINT) AS ledger_balance FROM silver.point_ledger GROUP BY user_id)
        SELECT f.user_id,
               b.ledger_balance,
               CAST(SUM(CASE WHEN f.expires_at <= {as_of} AND NOT f.adjusted THEN f.unspent ELSE 0 END) AS BIGINT)
                                                                                    AS expired_not_adjusted,
               b.ledger_balance
                 - CAST(SUM(CASE WHEN f.expires_at <= {as_of} AND NOT f.adjusted THEN f.unspent ELSE 0 END) AS BIGINT)
                                                                                    AS available_points,
               CAST(SUM(CASE WHEN f.expires_at > {as_of} AND f.expires_at <= {as_of} + INTERVAL 30 DAYS
                             THEN f.unspent ELSE 0 END) AS BIGINT)                  AS expiring_30d,
               CAST(SUM(CASE WHEN f.expires_at > {as_of} AND f.expires_at <= {as_of} + INTERVAL 60 DAYS
                             THEN f.unspent ELSE 0 END) AS BIGINT)                  AS expiring_60d,
               CAST(SUM(CASE WHEN f.expires_at > {as_of} AND f.expires_at <= {as_of} + INTERVAL 90 DAYS
                             THEN f.unspent ELSE 0 END) AS BIGINT)                  AS expiring_90d,
               MIN(CASE WHEN f.expires_at > {as_of} AND f.unspent > 0 THEN f.expires_at END) AS next_expiry_at,
               {as_of}                                                              AS as_of
          FROM fifo f JOIN balances b ON b.user_id = f.user_id
         GROUP BY f.user_id, b.ledger_balance
    """,
    "gold.top_rewards": """
        WITH per_item AS (
            SELECT item_id, COUNT(*) AS redemptions, CAST(SUM(cost) AS BIGINT) AS points_spent,
                   COUNT(used_at) AS vouchers_used
              FROM silver.redemptions GROUP BY item_id)
        SELECT CAST(ROW_NUMBER() OVER (ORDER BY COALESCE(p.redemptions, 0) DESC,
                                       COALESCE(p.redemptions, 0) / (COALESCE(p.redemptions, 0) + i.stock) DESC,
                                       i.id) AS INT)                                  AS rank,
               i.id AS item_id, i.title, i.fulfillment, i.cost,
               COALESCE(p.redemptions, 0)                                              AS redemptions,
               COALESCE(p.points_spent, 0)                                             AS points_spent,
               COALESCE(p.vouchers_used, 0)                                            AS vouchers_used,
               i.stock                                                                 AS stock_remaining,
               CAST(CASE WHEN COALESCE(p.redemptions, 0) + i.stock = 0 THEN NULL
                         ELSE COALESCE(p.redemptions, 0) / (COALESCE(p.redemptions, 0) + i.stock) END
                    AS DECIMAL(5,4))                                                    AS stock_pressure,
               i.stock = 0                                                             AS out_of_stock,
               {as_of}                                                                 AS as_of
          FROM silver.reward_items i LEFT JOIN per_item p ON p.item_id = i.id
    """,
    "gold.top_users": """
        SELECT CAST(ROW_NUMBER() OVER (ORDER BY total_distance_km DESC, user_id) AS INT) AS rank,
               user_id, total_distance_km, runs, total_points, last_run_at,
               {as_of} AS as_of
          FROM (SELECT user_id,
                       SUM(distance_km)                    AS total_distance_km,
                       COUNT(*)                            AS runs,
                       CAST(SUM(points_awarded) AS BIGINT) AS total_points,
                       MAX(started_at)                     AS last_run_at
                  FROM silver.runs
                 GROUP BY user_id) per_user
         ORDER BY total_distance_km DESC, user_id
         LIMIT {limit}
    """,
}
DISPLAY_ORDER = {"gold.daily_points": "day", "gold.redemption_funnel": "item_id, voucher_status",
                 "gold.expiring_soon": "user_id", "gold.top_rewards": "rank", "gold.top_users": "rank"}


def main() -> int:
    setup_logging()
    as_of = datetime.now(timezone.utc).replace(microsecond=0)
    as_of_sql = f"TIMESTAMP'{as_of.strftime('%Y-%m-%d %H:%M:%S')}'"   # session time zone is UTC
    spark = build_spark("rr-gold-aggregates", need_kafka=False)
    try:
        missing = [t for t in SILVER if not spark.catalog.tableExists(t)]
        if missing:
            log.error("%s missing: run scripts/pipeline.py first", ", ".join(missing))
            return 1
        ensure_namespace(spark, "gold")
        log.info("building gold as of %s UTC", as_of_sql)
        for table, select in GOLD.items():
            query = select.format(as_of=as_of_sql, limit=TOP_USERS_LIMIT)
            spark.sql(f"CREATE OR REPLACE TABLE {table} USING iceberg "
                      f"LOCATION '{table_location(table)}' AS {query}")
            log.info("rebuilt %s: %s rows at %s", table, spark.table(table).count(), table_location(table))
        for table, order in DISPLAY_ORDER.items():
            print(f"\n{table}")
            spark.sql(f"SELECT * FROM {table} ORDER BY {order}").show(50, truncate=False)
        return 0
    finally:
        spark.stop()


if __name__ == "__main__":
    sys.exit(main())
