# ============================================================================
# KAN-13 - Phase 3 of epic KAN-9: Silver Iceberg tables via PySpark
# Structured Streaming.
#
# Four INDEPENDENT streaming queries (one per CDC table: users, point_ledger,
# redemptions, reward_items) read the bronze JSON landing zone produced by the
# KAN-12 S3 sink (lake-bronze/rewards.public.<table>/dt=YYYY-MM-DD/, one
# Debezium envelope per line), flatten the envelope, dedupe per primary key
# keeping the greatest (source.ts_ms, source.lsn), and MERGE INTO the Iceberg
# tables silver.<table> (JDBC catalog backed by catalog-db, warehouse
# s3a://lake-silver/).
#
# BRONZE IS READ-ONLY here - the job never creates/modifies/deletes bronze
# objects. Silver single-writer discipline: this is the only job that writes
# silver; run exactly one instance of it.
#
# Non-secret pinned config (catalog impl/uri/warehouse, s3a endpoint/path
# style/region/impl) is passed by the compose spark service via spark-submit
# --conf flags. Secrets (s3a keys, catalog DB user/password) are injected as
# container environment variables (never argv) and mapped onto the Spark/
# Hadoop config here, before the first S3A/JDBC access.
#
# See analytics/README.md ("Phase 3") for the runbook and
# .agents/work/KAN-13/handoff.md for the pinned specification.
# ============================================================================

import base64
import os
import sys
from decimal import Decimal

from pyspark.sql import SparkSession, Window
from pyspark.sql import functions as F
from pyspark.sql.types import (
    BooleanType,
    DecimalType,
    IntegerType,
    LongType,
    StringType,
    StructField,
    StructType,
)

# ---------------------------------------------------------------------------
# Configuration (env-injected; pinned defaults per the KAN-13 handoff)
# ---------------------------------------------------------------------------
S3_ENDPOINT = os.environ.get("AWS_ENDPOINT", "http://minio:9000")
S3_REGION = os.environ.get("AWS_REGION", "us-east-1")
BRONZE_BUCKET = os.environ.get("BRONZE_BUCKET", "lake-bronze")
SILVER_BUCKET = os.environ.get("SILVER_BUCKET", "lake-silver")
CHECKPOINT_BUCKET = os.environ.get("CHECKPOINT_BUCKET", "spark-checkpoints")

CATALOG_NAME = "silver"
CATALOG_URI = os.environ.get(
    "CATALOG_URI", "jdbc:postgresql://catalog-db:5432/iceberg_catalog"
)
CATALOG_WAREHOUSE = f"s3a://{SILVER_BUCKET}/"

# Demo-latency tuning (pinned defaults): 30 s trigger, 2 bronze files/trigger.
TRIGGER_PROCESSING_TIME = os.environ.get("SPARK_TRIGGER_PROCESSING_TIME", "30 seconds")
MAX_FILES_PER_TRIGGER = int(os.environ.get("SPARK_MAX_FILES_PER_TRIGGER", "2"))


def build_spark() -> SparkSession:
    """Create the driver session.

    spark.hadoop.fs.s3a.* and spark.sql.catalog.silver.* (non-secret keys) are
    expected from spark-submit --conf (see analytics/docker-compose.yml); the
    secrets are read from the container environment here.
    """
    return (
        SparkSession.builder.appName("silver-iceberg-streaming-kan13")
        # Secrets via env only - no credentials on the spark-submit argv.
        .config("spark.hadoop.fs.s3a.access.key", os.environ.get("AWS_ACCESS_KEY_ID", ""))
        .config(
            "spark.hadoop.fs.s3a.secret.key", os.environ.get("AWS_SECRET_ACCESS_KEY", "")
        )
        .config(
            f"spark.sql.catalog.{CATALOG_NAME}.jdbc.user",
            os.environ.get("CATALOG_DB_USER", "iceberg"),
        )
        .config(
            f"spark.sql.catalog.{CATALOG_NAME}.jdbc.password",
            os.environ.get("CATALOG_DB_PASSWORD", ""),
        )
        # Defensive re-assertions of the pinned keys (same values the compose
        # command passes) so a bare local run still works.
        .config("spark.hadoop.fs.s3a.endpoint", S3_ENDPOINT)
        .config("spark.hadoop.fs.s3a.path.style.access", "true")
        .config("spark.hadoop.fs.s3a.region", S3_REGION)
        .config("spark.hadoop.fs.s3a.impl", "org.apache.hadoop.fs.s3a.S3AFileSystem")
        .config(
            f"spark.sql.catalog.{CATALOG_NAME}", "org.apache.iceberg.spark.SparkCatalog"
        )
        .config(
            f"spark.sql.catalog.{CATALOG_NAME}.catalog-impl",
            "org.apache.iceberg.jdbc.JdbcCatalog",
        )
        .config(f"spark.sql.catalog.{CATALOG_NAME}.uri", CATALOG_URI)
        .config(f"spark.sql.catalog.{CATALOG_NAME}.warehouse", CATALOG_WAREHOUSE)
        # Demo-scale: keep shuffles/compaction small (memory budget ~1.5 GB).
        .config("spark.sql.shuffle.partitions", "8")
        .config("spark.sql.parquet.compression.codec", "zstd")
        .getOrCreate()
    )


# ---------------------------------------------------------------------------
# Bronze envelope schemas - EXPLICIT (streaming readers do not infer schemas).
#
# Bronze JSON is the bare Debezium envelope (the S3 sink strips the Kafka JSON
# schema wrapper), verified against live objects, e.g.:
#   {"before":null,"after":{"id":33,...,"created_at":"2026-12-09T23:16:15.811900Z",
#    ...},"source":{...,"ts_ms":1796858175814,...,"lsn":203426584,...},
#    "op":"c","ts_ms":1796858176193,...}
#
# Column encodings (verified against live Kafka/bronze messages):
#   - TIMESTAMPTZ -> io.debezium.time.ZonedTimestamp -> ISO-8601 string w/ 'Z'
#   - DATE        -> io.debezium.time.Date -> int32 days since epoch
#   - NUMERIC (unconstrained) -> io.debezium.data.VariableScaleDecimal ->
#       {"scale": int32, "value": "<base64 big-endian two's-complement bytes>"}
#   - INT/VARCHAR/BOOLEAN -> plain JSON scalars
# ---------------------------------------------------------------------------

VS_DECIMAL_JSON = StructType(
    [
        StructField("scale", IntegerType()),
        StructField("value", StringType()),  # base64-encoded big-endian bytes
    ]
)


def after_struct(columns):
    """Build the (nullable) before/after image struct for one table.

    `columns` entries are (name, kind) with kind in
    {int, string, boolean, date, tstz, vsdecimal}; the JSON-side type differs
    from the silver-side type for date/tstz/vsdecimal.
    """
    json_kind = {
        "int": IntegerType(),
        "string": StringType(),
        "boolean": BooleanType(),
        "date": IntegerType(),  # io.debezium.time.Date: days since epoch
        "tstz": StringType(),  # io.debezium.time.ZonedTimestamp: ISO string
        "vsdecimal": VS_DECIMAL_JSON,  # io.debezium.data.VariableScaleDecimal
    }
    return StructType([StructField(n, json_kind[k], True) for n, k in columns])


SOURCE_STRUCT = StructType(
    [
        StructField("ts_ms", LongType()),
        StructField("lsn", LongType()),
        StructField("snapshot", StringType()),
    ]
)


def envelope_schema(columns):
    after = after_struct(columns)
    return StructType(
        [
            StructField("before", after, True),
            StructField("after", after, True),
            StructField("source", SOURCE_STRUCT, True),
            StructField("op", StringType(), True),
            StructField("ts_ms", LongType(), True),
        ]
    )


# ---------------------------------------------------------------------------
# Silver table definitions: bronze column kinds + Iceberg DDL types.
# (PK = `id` for all four tables - verified against src/server/schema.sql.)
# ---------------------------------------------------------------------------
TABLES = {
    "users": {
        "columns": [
            ("id", "int"),
            ("display_name", "string"),
            ("gender", "string"),
            ("date_of_birth", "date"),
            ("weight_kg", "vsdecimal"),
            ("height_cm", "vsdecimal"),
            ("weekly_goal_km", "vsdecimal"),
            ("is_onboarded", "boolean"),
            ("created_at", "tstz"),
            ("email", "string"),
            ("password_hash", "string"),
        ],
        "ddl": {
            "id": "INT NOT NULL",
            "display_name": "STRING",
            "gender": "STRING",
            "date_of_birth": "DATE",
            "weight_kg": "DECIMAL(38,6)",
            "height_cm": "DECIMAL(38,6)",
            "weekly_goal_km": "DECIMAL(38,6)",
            "is_onboarded": "BOOLEAN",
            "created_at": "TIMESTAMP",
            "email": "STRING",
            "password_hash": "STRING",
        },
    },
    "point_ledger": {
        "columns": [
            ("id", "int"),
            ("user_id", "int"),
            ("delta", "int"),
            ("reason", "string"),
            ("created_at", "tstz"),
            ("expires_at", "tstz"),
            ("source_ledger_id", "int"),
        ],
        "ddl": {
            "id": "INT NOT NULL",
            "user_id": "INT",
            "delta": "INT",
            "reason": "STRING",
            "created_at": "TIMESTAMP",
            "expires_at": "TIMESTAMP",
            "source_ledger_id": "INT",
        },
    },
    "redemptions": {
        "columns": [
            ("id", "int"),
            ("redemption_code", "string"),
            ("voucher_code", "string"),
            ("user_id", "int"),
            ("item_id", "int"),
            ("cost", "int"),
            ("ledger_id", "int"),
            ("fulfillment", "string"),
            ("idempotency_key", "string"),
            ("used_at", "tstz"),
            ("address_name", "string"),
            ("address_street", "string"),
            ("address_city", "string"),
            ("address_postal_code", "string"),
            ("address_country", "string"),
            ("created_at", "tstz"),
        ],
        "ddl": {
            "id": "INT NOT NULL",
            "redemption_code": "STRING",
            "voucher_code": "STRING",
            "user_id": "INT",
            "item_id": "INT",
            "cost": "INT",
            "ledger_id": "INT",
            "fulfillment": "STRING",
            "idempotency_key": "STRING",
            "used_at": "TIMESTAMP",
            "address_name": "STRING",
            "address_street": "STRING",
            "address_city": "STRING",
            "address_postal_code": "STRING",
            "address_country": "STRING",
            "created_at": "TIMESTAMP",
        },
    },
    "reward_items": {
        "columns": [
            ("id", "int"),
            ("slug", "string"),
            ("title", "string"),
            ("description", "string"),
            ("terms", "string"),
            ("cost", "int"),
            ("stock", "int"),
            ("fulfillment", "string"),
            ("image", "string"),
            ("voucher_valid_days", "int"),
            ("created_at", "tstz"),
        ],
        "ddl": {
            "id": "INT NOT NULL",
            "slug": "STRING",
            "title": "STRING",
            "description": "STRING",
            "terms": "STRING",
            "cost": "INT",
            "stock": "INT",
            "fulfillment": "STRING",
            "image": "STRING",
            "voucher_valid_days": "INT",
            "created_at": "TIMESTAMP",
        },
    },
}

AUDIT_COLUMNS = ["_source_ts_ms", "_source_lsn"]


# ---------------------------------------------------------------------------
# Bronze -> silver value decoding
# ---------------------------------------------------------------------------
def decode_variable_scale_decimal(raw):
    """io.debezium.data.VariableScaleDecimal JSON -> Decimal.

    `raw` = {"scale": int32, "value": base64 of the big-endian
    two's-complement byte representation of the unscaled BigInteger}.
    """
    if raw is None:
        return None
    scale = raw["scale"] or 0
    encoded = raw["value"]
    if encoded is None:
        return None
    magnitude_bytes = base64.b64decode(encoded)
    unscaled = (
        int.from_bytes(magnitude_bytes, "big", signed=True) if magnitude_bytes else 0
    )
    return Decimal(unscaled).scaleb(-scale)


def build_column_expr(name, kind):
    """Spark column expression turning the after-image field into the silver type."""
    img = F.col("img")
    if name == "id":
        return F.col("id")
    if kind == "int":
        return img.getField(name).cast("int")
    if kind == "string":
        return img.getField(name)
    if kind == "boolean":
        return img.getField(name).cast("boolean")
    if kind == "date":
        # io.debezium.time.Date: int32 days since 1970-01-01
        return F.expr(f"date_add(DATE '1970-01-01', CAST(img.`{name}` AS INT))")
    if kind == "tstz":
        # ISO-8601 with trailing Z -> timestamp (instant)
        return img.getField(name).cast("timestamp")
    if kind == "vsdecimal":
        return F.udf(decode_variable_scale_decimal, DecimalType(38, 6))(
            img.getField(name)
        )
    raise ValueError(f"unknown column kind {kind!r} for column {name!r}")


def flatten(batch_df, table):
    """Flatten one micro-batch of bronze envelopes to silver-shaped rows.

    - PK: `id`, taken from `after` (c/u/r) or `before` (d - the KAN-12 sink
      ignores null-value tombstones, so deletes arrive as bare "d" envelopes
      with a populated before image).
    - Defensive (AC-4): rows that are entirely null (a null-value tombstone
      that somehow reached bronze) and rows without op/PK are dropped; for
      deletes the after image is absent, so only op+PK are required there.
    - Keeps the dedupe key (source.ts_ms, source.lsn) as audit columns.
    """
    cols = TABLES[table]["columns"]
    is_delete = F.col("op") == "d"
    pk = F.when(is_delete, F.col("before.id")).otherwise(F.col("after.id"))

    base = batch_df.select(
        pk.alias("id"),
        F.col("op").alias("op"),
        F.col("source.ts_ms").alias("_source_ts_ms"),
        F.col("source.lsn").alias("_source_lsn"),
        F.col("after").alias("img"),
    )
    # Defensive null-tombstone / malformed-envelope skip (AC-4).
    base = base.where(
        F.col("op").isNotNull()
        & F.col("id").isNotNull()
        & (F.col("img").isNotNull() | is_delete)
    )

    projected = base.select(
        *[build_column_expr(n, k).alias(n) for n, k in cols],
        "op",
        "_source_ts_ms",
        "_source_lsn",
    )

    # Dedupe per PK keeping the GREATEST (source.ts_ms, source.lsn) -
    # load-bearing because bronze partitions by wallclock dt, so events for
    # the same PK can arrive out of order across files/days; file arrival
    # order must never decide final state.
    window = Window.partitionBy("id").orderBy(
        F.col("_source_ts_ms").desc_nulls_last(),
        F.col("_source_lsn").desc_nulls_last(),
        F.col("op").desc(),  # final deterministic tie-break
    )
    return (
        projected.withColumn("_rn", F.row_number().over(window))
        .where(F.col("_rn") == 1)
        .drop("_rn")
    )


def create_silver_table(spark, table):
    """CREATE TABLE IF NOT EXISTS silver.<table> with pinned + audit columns."""
    ddl_cols = [f"    {name} {ddl}" for name, ddl in TABLES[table]["ddl"].items()]
    ddl_cols += ["    _source_ts_ms BIGINT", "    _source_lsn BIGINT"]
    ddl = (
        f"CREATE TABLE IF NOT EXISTS {CATALOG_NAME}.{table} (\n"
        + ",\n".join(ddl_cols)
        + "\n) USING iceberg"
    )
    spark.sql(ddl)
    print(f"ensured table {CATALOG_NAME}.{table}")


def merge_batch(table):
    """foreachBatch handler: MERGE the deduped batch into silver.<table>.

    Semantics (pinned): delete on op=d keyed by before.id, upsert otherwise.
    Cross-batch out-of-order guard (deviation, justified in the KAN-13
    handoff): an update/delete is only applied when its (source.ts_ms,
    source.lsn) is strictly newer than the state already in silver - the
    pinned dedupe alone only orders events that share a micro-batch, while
    bronze dt-partitioning can deliver later events in earlier batches.
    """

    def _merge(batch_df, batch_id):
        if batch_df.isEmpty():
            print(f"[{table}] batch {batch_id}: empty, skipping")
            return
        # Dedupe/flatten runs HERE, on the batch DataFrame: window functions
        # are not supported on the streaming DataFrame itself (Spark rejects
        # them at query start), but a batch DF inside foreachBatch is a
        # regular batch. Dedupe is per-batch; cross-batch ordering is enforced
        # by the (ts_ms, lsn) guard in the MERGE below.
        deduped = flatten(batch_df, table)
        view = f"src_{table}"
        deduped.createOrReplaceTempView(view)
        col_names = list(TABLES[table]["ddl"].keys())
        newer = (
            "(src._source_ts_ms > tgt._source_ts_ms"
            " OR (src._source_ts_ms = tgt._source_ts_ms"
            " AND src._source_lsn > tgt._source_lsn)"
            " OR tgt._source_ts_ms IS NULL)"
        )
        set_clause = ", ".join(
            [f"tgt.{c} = src.{c}" for c in col_names + AUDIT_COLUMNS]
        )
        insert_cols = ", ".join(col_names + AUDIT_COLUMNS)
        insert_vals = ", ".join([f"src.{c}" for c in col_names + AUDIT_COLUMNS])
        stmt = f"""
            MERGE INTO {CATALOG_NAME}.{table} AS tgt
            USING {view} AS src
            ON tgt.id = src.id
            WHEN MATCHED AND src.op = 'd' AND {newer} THEN DELETE
            WHEN MATCHED AND src.op <> 'd' AND {newer} THEN UPDATE SET {set_clause}
            WHEN NOT MATCHED AND src.op <> 'd' THEN
              INSERT ({insert_cols}) VALUES ({insert_vals})
        """
        # Trigger lazy evaluation now so MERGE errors surface inside the batch.
        merged = batch_df.sparkSession.sql(stmt)
        merged.count()
        print(f"[{table}] batch {batch_id}: merged")

    return _merge


def main():
    spark = build_spark()
    spark.sparkContext.setLogLevel("WARN")

    for table in TABLES:
        create_silver_table(spark, table)

    queries = []
    for table, spec in TABLES.items():
        bronze_path = f"s3a://{BRONZE_BUCKET}/rewards.public.{table}/dt=*/"
        raw = (
            spark.readStream.format("json")
            .schema(envelope_schema(spec["columns"]))
            .option("maxFilesPerTrigger", MAX_FILES_PER_TRIGGER)
            .option("mode", "PERMISSIVE")
            .load(bronze_path)
        )
        query = (
            raw.writeStream.queryName(f"silver-{table}")
            .foreachBatch(merge_batch(table))
            .outputMode("update")
            .option("checkpointLocation", f"s3a://{CHECKPOINT_BUCKET}/silver/{table}/")
            .trigger(processingTime=TRIGGER_PROCESSING_TIME)
            .start()
        )
        print(f"started query silver-{table} on {bronze_path}")
        queries.append(query)

    try:
        while True:
            spark.streams.awaitAnyTermination()
    except Exception:
        # A failed query must not leave the others half-attended: stop
        # everything and exit non-zero so the container can be restarted
        # (checkpoints make the restart lossless - AC-3).
        print(
            "a streaming query terminated unexpectedly - stopping all", file=sys.stderr
        )
        for q in queries:
            q.stop()
        raise


if __name__ == "__main__":
    main()
