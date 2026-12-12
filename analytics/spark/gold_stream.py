# ============================================================================
# KAN-14 - Phase 4 of epic KAN-9: Gold aggregate Iceberg tables.
#
# A Structured-Streaming driver whose refresh cycle (a `rate` source firing
# every GOLD_TRIGGER, default 30 s) reads the FULL current silver snapshots
# (batch reads from the `silver` JDBC catalog), recomputes the four gold
# aggregates and atomically INSERT OVERWRITEs the gold Iceberg tables
# (unpartitioned -> full-table replace):
#
#   gold.daily_points        - UTC-day earn/redeem/expiry totals from
#                              silver.point_ledger
#   gold.redemption_funnel   - (item, fulfillment, voucher-status) funnel from
#                              silver.redemptions JOIN silver.reward_items
#   gold.expiring_soon       - points expiring in cumulative 30/60/90-day
#                              windows per user, from silver.point_ledger
#   gold.top_rewards         - most-redeemed items + stock pressure
#
# Gold is a pure function of (silver, now()): voucher status and the expiring
# windows move with the clock even when no new data arrives, top_rewards
# needs reward_items.stock, and deletes/updates must propagate - so a
# periodic full-snapshot recompute with INSERT OVERWRITE (pinned decision)
# is trivially idempotent, replayable and backfillable at demo scale.
#
# READ-ONLY toward silver and bronze: this job only SELECTs from silver.*;
# it is the single writer of gold (single-writer discipline per catalog).
# Silver's behavior (KAN-13) is untouched.
#
# Catalog `gold`: Iceberg JdbcCatalog against the SAME catalog-db as silver
# (uri jdbc:postgresql://catalog-db:5432/iceberg_catalog), warehouse
# s3a://lake-gold/. Checkpoint: s3a://spark-checkpoints/gold/refresh/
# (independent of the silver checkpoints). Restart resumes losslessly (full-
# overwrite semantics make re-runs idempotent even across batch replays).
#
# Non-secret pinned config (catalog impl/uri/warehouse, s3a endpoint/path
# style/region/impl) is passed by the compose spark service via spark-submit
# --conf flags; secrets (s3a keys, catalog DB user/password) are injected as
# container environment variables (never argv) - same convention as
# silver_stream.py (KAN-13).
#
# The four compute_* functions below are pure DataFrame transforms with an
# injectable "now" - unit-tested offline (no MinIO/Iceberg/DB) by
# analytics/spark/test_gold_aggregates.py, mirroring the KAN-13
# test_silver_decoders.py pattern.
#
# See analytics/README.md ("Phase 4") for the runbook and
# .agents/work/KAN-14/handoff.md for the pinned specification.
# ============================================================================

import os
import sys
from datetime import datetime, timezone

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F
from pyspark.sql.window import Window

# ---------------------------------------------------------------------------
# Configuration (env-injected; pinned defaults per the KAN-14 handoff)
# ---------------------------------------------------------------------------
S3_ENDPOINT = os.environ.get("AWS_ENDPOINT", "http://minio:9000")
S3_REGION = os.environ.get("AWS_REGION", "us-east-1")
GOLD_BUCKET = os.environ.get("GOLD_BUCKET", "lake-gold")
SILVER_WAREHOUSE = os.environ.get("SILVER_WAREHOUSE", "s3a://lake-silver/")
CHECKPOINT_BUCKET = os.environ.get("CHECKPOINT_BUCKET", "spark-checkpoints")

GOLD_CATALOG = "gold"
SILVER_CATALOG = "silver"
CATALOG_URI = os.environ.get(
    "CATALOG_URI", "jdbc:postgresql://catalog-db:5432/iceberg_catalog"
)
GOLD_WAREHOUSE = f"s3a://{GOLD_BUCKET}/"
CHECKPOINT_LOCATION = f"s3a://{CHECKPOINT_BUCKET}/gold/refresh/"

# Refresh cycle: 30 s (pinned). Pinned E2E bound: psql commit -> visible in
# gold <= 180 s (silver <= 120 s + 30 s cycle + recompute).
REFRESH_TRIGGER = os.environ.get(
    "GOLD_TRIGGER_PROCESSING_TIME",
    os.environ.get("SPARK_TRIGGER_PROCESSING_TIME", "30 seconds"),
)

# Expiring-soon windows (pinned, cumulative - the 60-day bucket includes the
# 30-day bucket, matching the app's D7 query semantics).
EXPIRING_WINDOWS = [30, 60, 90]

# Default source tables (full silver snapshots, read-only for this job).
SRC_LEDGER = f"{SILVER_CATALOG}.point_ledger"
SRC_REDEMPTIONS = f"{SILVER_CATALOG}.redemptions"
SRC_ITEMS = f"{SILVER_CATALOG}.reward_items"


def utc_now_naive() -> datetime:
    """Current UTC time as a NAIVE datetime.

    Spark timestamps have no zone; with spark.sql.session.timeZone=UTC a
    naive datetime is interpreted as UTC, which is the pinned semantics.
    """
    return datetime.now(timezone.utc).replace(tzinfo=None)


def build_spark() -> SparkSession:
    """Create the driver session.

    spark.hadoop.fs.s3a.* and both catalogs' non-secret keys are expected
    from spark-submit --conf (see analytics/docker-compose.yml); the secrets
    are read from the container environment here. Both the silver (read-only
    for this job) and the gold catalogs are registered in this session.
    """
    return (
        SparkSession.builder.appName("gold-iceberg-refresh-kan14")
        # Gold is a pure function of UTC-wallclock time: pin the session
        # timezone so day bucketing / timestamp arithmetic is UTC regardless
        # of the container's local zone (pinned "UTC day" decision).
        .config("spark.sql.session.timeZone", "UTC")
        # Secrets via env only - no credentials on the spark-submit argv.
        .config("spark.hadoop.fs.s3a.access.key", os.environ.get("AWS_ACCESS_KEY_ID", ""))
        .config(
            "spark.hadoop.fs.s3a.secret.key", os.environ.get("AWS_SECRET_ACCESS_KEY", "")
        )
        .config(
            f"spark.sql.catalog.{GOLD_CATALOG}.jdbc.user",
            os.environ.get("CATALOG_DB_USER", "iceberg"),
        )
        .config(
            f"spark.sql.catalog.{GOLD_CATALOG}.jdbc.password",
            os.environ.get("CATALOG_DB_PASSWORD", ""),
        )
        # The silver catalog is also registered in this session (read-only);
        # it needs the same env-injected credentials - without them its lazy
        # initialization (first tableExists/spark.table call) fails with a
        # password-authentication error.
        .config(
            f"spark.sql.catalog.{SILVER_CATALOG}.jdbc.user",
            os.environ.get("CATALOG_DB_USER", "iceberg"),
        )
        .config(
            f"spark.sql.catalog.{SILVER_CATALOG}.jdbc.password",
            os.environ.get("CATALOG_DB_PASSWORD", ""),
        )
        # Defensive re-assertions of the pinned s3a keys (same values the
        # compose command passes) so a bare local run still works.
        .config("spark.hadoop.fs.s3a.endpoint", S3_ENDPOINT)
        .config("spark.hadoop.fs.s3a.path.style.access", "true")
        .config("spark.hadoop.fs.s3a.region", S3_REGION)
        .config("spark.hadoop.fs.s3a.impl", "org.apache.hadoop.fs.s3a.S3AFileSystem")
        # Gold catalog (the single write target of this job).
        .config(
            f"spark.sql.catalog.{GOLD_CATALOG}", "org.apache.iceberg.spark.SparkCatalog"
        )
        .config(
            f"spark.sql.catalog.{GOLD_CATALOG}.catalog-impl",
            "org.apache.iceberg.jdbc.JdbcCatalog",
        )
        .config(f"spark.sql.catalog.{GOLD_CATALOG}.uri", CATALOG_URI)
        .config(f"spark.sql.catalog.{GOLD_CATALOG}.warehouse", GOLD_WAREHOUSE)
        # Silver catalog (reader) - defensively re-asserted with the same
        # pinned values the compose command passes, so the job also works
        # when only the gold flags are given on spark-submit.
        .config(f"spark.sql.catalog.{SILVER_CATALOG}", "org.apache.iceberg.spark.SparkCatalog")
        .config(
            f"spark.sql.catalog.{SILVER_CATALOG}.catalog-impl",
            "org.apache.iceberg.jdbc.JdbcCatalog",
        )
        .config(f"spark.sql.catalog.{SILVER_CATALOG}.uri", CATALOG_URI)
        .config(f"spark.sql.catalog.{SILVER_CATALOG}.warehouse", SILVER_WAREHOUSE)
        # Demo-scale: keep shuffles small (memory budget ~1.5 GB/driver).
        .config("spark.sql.shuffle.partitions", "8")
        .config("spark.sql.parquet.compression.codec", "zstd")
        .getOrCreate()
    )


# ---------------------------------------------------------------------------
# Gold table definitions (pinned schemas; nothing else without recording).
# `_refreshed_at` = recompute-cycle time, excluded from all value comparisons.
# ---------------------------------------------------------------------------
GOLD_TABLES = {
    "daily_points": [
        "day DATE NOT NULL",
        "earned_points INT",  # magnitude, sum of positive deltas
        "redeemed_points INT",  # magnitude, sum -delta where reason LIKE 'redemption%'
        "expired_points INT",  # magnitude, sum -delta where reason = 'expiry_adjustment'
        "net_points INT",  # sum(delta)
        "_refreshed_at TIMESTAMP",
    ],
    "redemption_funnel": [
        "item_id INT NOT NULL",
        "item_slug STRING",
        "item_title STRING",
        "fulfillment STRING",
        "status STRING",  # 'used' | 'pending' | 'expired'
        "redemption_count INT",
        "points_spent INT",
        "distinct_users INT",
        "_refreshed_at TIMESTAMP",
    ],
    "expiring_soon": [
        "user_id INT NOT NULL",
        "window_days INT NOT NULL",  # 30/60/90, cumulative
        "expiring_points INT",
        "earliest_expires_at TIMESTAMP",
        "_refreshed_at TIMESTAMP",
    ],
    "top_rewards": [
        "popularity_rank INT NOT NULL",
        "item_id INT NOT NULL",
        "item_slug STRING",
        "item_title STRING",
        "redemption_count INT",
        "points_spent INT",
        "current_stock INT",
        "stock_pressure STRING",  # 'out_of_stock'=0, 'low'=1-5, 'healthy'>5
        "_refreshed_at TIMESTAMP",
    ],
}


# ---------------------------------------------------------------------------
# Aggregate computations - PURE batch DataFrame transforms.
#
# Each function consumes silver-shaped batch DataFrames (as defined by the
# silver_stream.py DDL) plus the refresh timestamp, and returns a DataFrame
# with the pinned gold schema WITHOUT _refreshed_at (appended by the writer).
# The column expressions mirror the AC-2..AC-5 reference SQL 1:1 so a diff
# against the source PostgreSQL db is a direct semantics check.
# ---------------------------------------------------------------------------


def compute_daily_points(ledger: DataFrame) -> DataFrame:
    """gold.daily_points - per UTC day: earned / redeemed / expired / net.

    Mirrors AC-2's reference SQL exactly:
      earned_points   = SUM(delta)  WHERE delta > 0        (magnitude)
      redeemed_points = SUM(-delta) WHERE delta < 0 AND reason LIKE 'redemption%'
      expired_points  = SUM(-delta) WHERE reason = 'expiry_adjustment'
      net_points      = SUM(delta)
    Any unknown reason still lands in net_points (never crashes); delta < 0
    with a non-redemption, non-adjustment reason is intentionally neither
    redeemed nor expired.
    """
    return (
        ledger.groupBy(F.to_date(F.col("created_at")).alias("day"))
        .agg(
            F.sum(F.when(F.col("delta") > 0, F.col("delta")).otherwise(F.lit(0)))
            .cast("int")
            .alias("earned_points"),
            F.sum(
                F.when(
                    (F.col("delta") < 0) & F.col("reason").startswith("redemption"),
                    -F.col("delta"),
                ).otherwise(F.lit(0))
            )
            .cast("int")
            .alias("redeemed_points"),
            F.sum(
                F.when(F.col("reason") == "expiry_adjustment", -F.col("delta")).otherwise(
                    F.lit(0)
                )
            )
            .cast("int")
            .alias("expired_points"),
            F.sum(F.col("delta")).cast("int").alias("net_points"),
        )
        .orderBy("day")
    )


def compute_redemption_funnel(
    redemptions: DataFrame, items: DataFrame, now: datetime
) -> DataFrame:
    """gold.redemption_funnel - (item, fulfillment, voucher-status) funnel.

    Voucher status (KAN-7 D1, computed on read, strict '<'):
      'used'    iff used_at IS NOT NULL
      'expired' else iff created_at + voucher_valid_days * 1 day < now
      'pending' otherwise
    INNER-JOIN semantics (AC-3): only items with >= 1 redemption appear; a
    redemption whose item vanished from silver drops out silently.
    """
    now_lit = F.lit(now)
    r = redemptions.select(
        F.col("item_id"),
        F.col("user_id"),
        F.col("cost"),
        F.col("fulfillment").alias("r_fulfillment"),
        F.col("used_at"),
        F.col("created_at").alias("r_created_at"),
    )
    i = items.select(
        F.col("id").alias("i_id"),
        F.col("slug").alias("i_slug"),
        F.col("title").alias("i_title"),
        F.col("voucher_valid_days").alias("i_valid_days"),
    )
    joined = r.join(i, F.col("item_id") == F.col("i_id"), "inner")
    status = (
        F.when(F.col("used_at").isNotNull(), F.lit("used"))
        .when(
            F.col("r_created_at")
            + F.expr("make_interval(0, 0, 0, CAST(i_valid_days AS INT))")
            < now_lit,
            F.lit("expired"),
        )
        .otherwise(F.lit("pending"))
    )
    return (
        joined.withColumn("status", status)
        .groupBy(
            F.col("item_id"),
            F.col("i_slug").alias("item_slug"),
            F.col("i_title").alias("item_title"),
            F.col("r_fulfillment").alias("fulfillment"),
            F.col("status"),
        )
        .agg(
            F.count(F.lit(1)).cast("int").alias("redemption_count"),
            F.sum(F.col("cost")).cast("int").alias("points_spent"),
            F.countDistinct(F.col("user_id")).cast("int").alias("distinct_users"),
        )
        .orderBy("item_id", "fulfillment", "status")
    )


def compute_expiring_soon(
    ledger: DataFrame, now: datetime, windows=EXPIRING_WINDOWS
) -> DataFrame:
    """gold.expiring_soon - points expiring within cumulative day windows.

    Mirrors AC-4's reference SQL per window W (30/60/90):
      WHERE delta > 0 AND expires_at IS NOT NULL
        AND expires_at > now() AND expires_at <= now() + W days
      GROUP BY user_id -> SUM(delta), MIN(expires_at)
    Windows are CUMULATIVE (60 includes everything in 30). Users with
    nothing expiring in a window are absent (no zero rows).
    """
    now_lit = F.lit(now)
    base = ledger.where(
        (F.col("delta") > 0)
        & F.col("expires_at").isNotNull()
        & (F.col("expires_at") > now_lit)
    )
    frames = []
    for w in windows:
        frames.append(
            base.where(
                F.col("expires_at") <= now_lit + F.expr(f"make_interval(0, 0, 0, {w})")
            )
            .groupBy(F.col("user_id"))
            .agg(
                F.sum(F.col("delta")).cast("int").alias("expiring_points"),
                F.min(F.col("expires_at")).alias("earliest_expires_at"),
            )
            .select(
                F.col("user_id"),
                F.lit(w).alias("window_days"),
                F.col("expiring_points"),
                F.col("earliest_expires_at"),
            )
        )
    if not frames:
        raise ValueError("at least one expiring-soon window is required")
    result = frames[0]
    for frame in frames[1:]:
        result = result.unionAll(frame)
    return result.orderBy("user_id", "window_days")


def compute_top_rewards(redemptions: DataFrame, items: DataFrame) -> DataFrame:
    """gold.top_rewards - most-redeemed items + stock pressure.

    Mirrors AC-5's reference SQL:
      popularity_rank = ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC, item_id ASC)
      stock_pressure: 'out_of_stock' = 0, 'low' = 1..5, 'healthy' = >5
    Only items with >= 1 redemption are ranked (INNER-JOIN semantics).
    """
    i = items.select(
        F.col("id").alias("i_id"),
        F.col("slug").alias("i_slug"),
        F.col("title").alias("i_title"),
        F.col("stock").alias("i_stock"),
    )
    joined = redemptions.select(F.col("item_id"), F.col("cost")).join(
        i, F.col("item_id") == F.col("i_id"), "inner"
    )
    aggregated = joined.groupBy(F.col("item_id")).agg(
        F.count(F.lit(1)).alias("redemption_count"),
        F.sum(F.col("cost")).cast("int").alias("points_spent"),
        F.min(F.col("i_stock")).cast("int").alias("current_stock"),
        F.min(F.col("i_slug")).alias("item_slug"),
        F.min(F.col("i_title")).alias("item_title"),
    )
    ranked = aggregated.withColumn(
        "popularity_rank",
        F.row_number().over(
            Window.orderBy(F.col("redemption_count").desc(), F.col("item_id").asc())
        ),
    )
    stock_pressure = (
        F.when(F.col("current_stock") == 0, F.lit("out_of_stock"))
        .when(F.col("current_stock") <= 5, F.lit("low"))
        .otherwise(F.lit("healthy"))
    )
    return (
        ranked.withColumn("stock_pressure", stock_pressure)
        .select(
            F.col("popularity_rank").cast("int"),
            F.col("item_id"),
            F.col("item_slug"),
            F.col("item_title"),
            F.col("redemption_count").cast("int"),
            F.col("points_spent"),
            F.col("current_stock"),
            F.col("stock_pressure"),
        )
        .orderBy("popularity_rank")
    )


# ---------------------------------------------------------------------------
# Gold writer: full-snapshot recompute + INSERT OVERWRITE per cycle
# ---------------------------------------------------------------------------


def ensure_gold_tables(spark):
    """CREATE TABLE IF NOT EXISTS for each pinned gold table.

    Re-checked every refresh cycle so a rebuild (AC-8: warehouse dropped or
    tables DROPped) is self-healing on the next cycle without a job restart.
    """
    for table, columns in GOLD_TABLES.items():
        ddl = (
            f"CREATE TABLE IF NOT EXISTS {GOLD_CATALOG}.{table} (\n"
            + ",\n".join(f"    {c}" for c in columns)
            + "\n) USING iceberg"
        )
        spark.sql(ddl)
        print(f"ensured table {GOLD_CATALOG}.{table}")


def read_silver_snapshots(spark):
    """Read the FULL current silver snapshots as batch DataFrames.

    Returns None when any silver table does not exist yet (empty silver at
    first start - graceful, no crash; gold tables were created empty and the
    cycle will succeed once silver catches up).
    """
    sources = {"ledger": SRC_LEDGER, "redemptions": SRC_REDEMPTIONS, "items": SRC_ITEMS}
    frames = {}
    for key, name in sources.items():
        if not spark.catalog.tableExists(name):
            print(f"silver snapshot not ready: {name} does not exist yet - skipping cycle")
            return None
        frames[key] = spark.table(name)
    return frames


def overwrite_gold_table(spark, table, calc_df, refreshed_at):
    """Atomically replace one gold table's contents (unpartitioned Iceberg
    table -> INSERT OVERWRITE = full-table replace; idempotent for identical
    input: re-running converges to the same rows, no duplicates)."""
    view = f"gold_{table}_calc"
    with_refreshed = calc_df.withColumn("_refreshed_at", F.lit(refreshed_at))
    with_refreshed.createOrReplaceTempView(view)
    spark.sql(f"INSERT OVERWRITE {GOLD_CATALOG}.{table} SELECT * FROM {view}")
    print(f"overwrote {GOLD_CATALOG}.{table} ({with_refreshed.count()} rows)")


def refresh_once(spark):
    """One refresh cycle: read silver, compute, INSERT OVERWRITE all 4 tables.

    Returns False when silver is not ready yet (nothing written); raises on
    real errors so the container restarts and resumes from the checkpoint
    (same fail-fast + lossless-restart philosophy as silver_stream.py).
    """
    frames = read_silver_snapshots(spark)
    if frames is None:
        return False

    refreshed_at = utc_now_naive()
    ensure_gold_tables(spark)

    overwrite_gold_table(
        spark, "daily_points", compute_daily_points(frames["ledger"]), refreshed_at
    )
    overwrite_gold_table(
        spark,
        "redemption_funnel",
        compute_redemption_funnel(frames["redemptions"], frames["items"], refreshed_at),
        refreshed_at,
    )
    overwrite_gold_table(
        spark,
        "expiring_soon",
        compute_expiring_soon(frames["ledger"], refreshed_at),
        refreshed_at,
    )
    overwrite_gold_table(
        spark,
        "top_rewards",
        compute_top_rewards(frames["redemptions"], frames["items"]),
        refreshed_at,
    )
    return True


# Module-level handle so the foreachBatch closure reaches the session without
# cloudpickling Spark session state (same session for the whole driver JVM).
spark_ref = [None]


def refresh_batch():
    """foreachBatch handler for the rate-driven refresh query.

    The micro-batch payload (rate rows) is ignored; each trigger recomputes
    everything from the current silver snapshots.
    """

    def _refresh(_batch_df, batch_id):
        refreshed = refresh_once(spark_ref[0])
        print(
            "[gold] cycle %d: %s"
            % (batch_id, "refreshed" if refreshed else "skipped (silver not ready)")
        )

    return _refresh


def main():
    spark = build_spark()
    spark.sparkContext.setLogLevel("WARN")
    spark_ref[0] = spark

    # Gold tables exist (empty) even before the first successful cycle -
    # no NPEs / missing-table errors on empty silver (pinned edge case).
    ensure_gold_tables(spark)

    # Rate source = pure clock-driven trigger (one row/s); the payload is
    # discarded. 30 s processing-time trigger per the pinned latency budget.
    trigger = (
        spark.readStream.format("rate")
        .option("rowsPerSecond", 1)
        .load()
        .writeStream.queryName("gold-refresh")
        .foreachBatch(refresh_batch())
        .outputMode("update")
        .option("checkpointLocation", CHECKPOINT_LOCATION)
        .trigger(processingTime=REFRESH_TRIGGER)
        .start()
    )
    print(
        f"started query gold-refresh, trigger={REFRESH_TRIGGER}, "
        f"checkpoint={CHECKPOINT_LOCATION}"
    )

    try:
        trigger.awaitTermination()
    except Exception:
        print("gold refresh query terminated unexpectedly - exiting", file=sys.stderr)
        raise


if __name__ == "__main__":
    main()
