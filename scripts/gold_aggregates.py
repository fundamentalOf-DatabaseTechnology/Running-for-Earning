"""
Running & Earning: gold aggregates (batch). Rebuilds two Iceberg tables from silver.runs:

  gold.daily_points  one row per run date: runs, total points earned, total distance, active users.
                     The date is the UTC calendar date of `started_at` (when the run happened), not the
                     date it was logged (`created_at`). Points are run credits only (points_awarded);
                     welcome bonuses and redemptions live in point_ledger, which silver does not hold.
  gold.top_users     the top 10 users by total distance (ties broken by user_id), with run count, points
                     and last run time.

Each run atomically replaces both tables (CREATE OR REPLACE ... AS SELECT), so it is safe to re-run and
Iceberg keeps the previous versions as snapshots. Data lives under s3a://lake-gold/gold/<table>.

Run (C = docker compose -f docker-compose.yml -f docker-compose.pipeline.yml):
    $C run --rm spark python3 /opt/rr/scripts/gold_aggregates.py

Environment: SILVER_TABLE (default silver.runs), TOP_USERS_LIMIT (default 10); S3/catalog settings in
scripts/lakehouse.py.
"""

from __future__ import annotations

import logging
import sys

from lakehouse import build_spark, ensure_namespace, env, setup_logging, table_location

log = logging.getLogger("rr.gold")

SILVER_TABLE = env("SILVER_TABLE", "silver.runs")
TOP_USERS_LIMIT = int(env("TOP_USERS_LIMIT", "10"))

GOLD = {
    "gold.daily_points": """
        SELECT CAST(started_at AS DATE)        AS run_date,
               COUNT(*)                        AS runs,
               CAST(SUM(points_awarded) AS BIGINT) AS total_points,
               SUM(distance_km)                AS total_distance_km,
               COUNT(DISTINCT user_id)         AS active_users,
               current_timestamp()             AS computed_at
          FROM {silver}
         GROUP BY CAST(started_at AS DATE)
    """,
    "gold.top_users": """
        SELECT CAST(ROW_NUMBER() OVER (ORDER BY total_distance_km DESC, user_id) AS INT) AS rank,
               user_id, total_distance_km, runs, total_points, last_run_at,
               current_timestamp() AS computed_at
          FROM (SELECT user_id,
                       SUM(distance_km)                    AS total_distance_km,
                       COUNT(*)                            AS runs,
                       CAST(SUM(points_awarded) AS BIGINT) AS total_points,
                       MAX(started_at)                     AS last_run_at
                  FROM {silver}
                 GROUP BY user_id) per_user
         ORDER BY total_distance_km DESC, user_id
         LIMIT {limit}
    """,
}


def main() -> int:
    setup_logging()
    spark = build_spark("rr-gold-aggregates")
    try:
        if not spark.catalog.tableExists(SILVER_TABLE):
            log.error("%s does not exist yet: run scripts/pipeline.py first", SILVER_TABLE)
            return 1
        ensure_namespace(spark, "gold")
        for table, select in GOLD.items():
            query = select.format(silver=SILVER_TABLE, limit=TOP_USERS_LIMIT)
            spark.sql(f"CREATE OR REPLACE TABLE {table} USING iceberg "
                      f"LOCATION '{table_location(table)}' AS {query}")
            n = spark.table(table).count()
            log.info("rebuilt %s from %s: %s rows at %s", table, SILVER_TABLE, n, table_location(table))
        order = {"gold.daily_points": "run_date", "gold.top_users": "rank"}
        for table, key in order.items():
            print(f"\n{table}")
            spark.table(table).orderBy(key).show(50, truncate=False)
        return 0
    finally:
        spark.stop()


if __name__ == "__main__":
    sys.exit(main())
