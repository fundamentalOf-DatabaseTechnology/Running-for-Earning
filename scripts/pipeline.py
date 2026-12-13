"""
Running & Earning: silver CDC job for runs (Kafka -> PySpark Structured Streaming -> Iceberg silver.runs on MinIO).

Reads the Debezium change topic `rr.public.runs`, flattens each change event, and applies every
micro-batch to the Iceberg table `silver.runs` with MERGE INTO keyed on `id`:
  * within a batch only the latest event per id is kept (highest source LSN, then Kafka offset);
  * op c / r / u  -> upsert the row;
  * op d          -> delete the row (Debezium puts the deleted row's key in `before`).
silver.runs therefore mirrors the current state of Postgres `runs`, plus CDC metadata columns.
Re-applying events is idempotent (same key, same final state), so replays never duplicate rows.

Data:        s3a://lake-silver/silver/runs     (Iceberg JDBC catalog `lake`, see scripts/lakehouse.py)
Checkpoint:  s3a://spark-checkpoints/silver/runs

Runtime
-------
Runs in the compose `spark` service: Spark 3.5.10 / Scala 2.12 / Java 17 with Iceberg 1.12.0,
hadoop-aws 3.3.4, aws-java-sdk-bundle 1.12.262, spark-sql-kafka and the Postgres JDBC driver baked
into the image (scripts/spark.Dockerfile). C = docker compose -f docker-compose.yml -f docker-compose.pipeline.yml

    $C up -d --build minio minio-ready minio-init catalog-db spark         # streaming (the service)
    $C logs -f spark
    $C stop spark && $C run --rm spark \\
        python3 /opt/rr/scripts/pipeline.py --once    # one-shot: drain, then exit

In Git Bash prefix these with MSYS_NO_PATHCONV=1, or it rewrites /opt/... into a Windows path.

`--once` uses the availableNow trigger. Stop the streaming service before a one-shot run: both use
the same checkpoint. SIGINT/SIGTERM (Ctrl+C, `docker stop`) stop the query cleanly between batches.

Outside Docker: Linux/WSL with Java 17 and `pip install -r scripts/requirements-pipeline.txt` (jars are then
fetched with spark.jars.packages). Native Windows additionally needs Hadoop winutils.exe.

Configuration (environment variables; S3/catalog settings are documented in scripts/lakehouse.py)
------------------------------------------------------------------------------------------------
  KAFKA_BOOTSTRAP_SERVERS   kafka:9092
  KAFKA_TOPIC               rr.public.runs
  KAFKA_STARTING_OFFSETS    earliest                      (only when the checkpoint is new)
  SILVER_TABLE              silver.runs                   (<namespace>.<table>; data at s3a://lake-<ns>/<ns>/<table>)
  CHECKPOINT_PATH           s3a://spark-checkpoints/<namespace>/<table>
  TRIGGER_INTERVAL          30 seconds

Type mapping (connector: JsonConverter with schemas, decimal.handling.mode=string, time.precision.mode=connect):
  INT -> int | NUMERIC(6,3) -> JSON string -> DECIMAL(6,3) | VARCHAR -> string
  TIMESTAMPTZ -> io.debezium.time.ZonedTimestamp ISO-8601 string -> TIMESTAMP (UTC)
                 (time.precision.mode only affects TIMESTAMP/DATE/TIME without a time zone)
  JSONB route_data -> io.debezium.data.Json string -> STRING (raw JSON; null while the column is absent)
"""

from __future__ import annotations

import argparse
import logging
import signal
import sys
import threading

from lakehouse import BUCKETS, build_spark, ensure_namespace, env, setup_logging, table_location

log = logging.getLogger("rr.pipeline")

CONFIG = {
    "bootstrap": env("KAFKA_BOOTSTRAP_SERVERS", "kafka:9092"),
    "topic": env("KAFKA_TOPIC", "rr.public.runs"),
    "starting_offsets": env("KAFKA_STARTING_OFFSETS", "earliest"),
    "table": env("SILVER_TABLE", "silver.runs"),
    "trigger_interval": env("TRIGGER_INTERVAL", "30 seconds"),
}
CONFIG["checkpoint"] = env(
    "CHECKPOINT_PATH", f"s3a://{BUCKETS['checkpoints']}/{CONFIG['table'].replace('.', '/')}")

# silver.runs columns, in table order. Run columns come from schema.sql `runs` (+ E12 route_data).
RUN_COLUMNS = ["id", "user_id", "distance_km", "duration_seconds", "started_at", "points_awarded",
               "ledger_id", "idempotency_key", "created_at", "route_data"]
META_COLUMNS = ["cdc_op", "source_ts", "source_lsn", "source_tx_id", "kafka_partition", "kafka_offset",
                "silver_updated_at"]
COLUMNS = RUN_COLUMNS + META_COLUMNS

DDL = """
CREATE TABLE IF NOT EXISTS {table} (
  id                 INT       COMMENT 'runs.id (primary key, MERGE key)',
  user_id            INT,
  distance_km        DECIMAL(6,3),
  duration_seconds   INT,
  started_at         TIMESTAMP COMMENT 'UTC',
  points_awarded     INT,
  ledger_id          INT,
  idempotency_key    STRING,
  created_at         TIMESTAMP COMMENT 'UTC',
  route_data         STRING    COMMENT 'raw JSONB as JSON text; null when absent',
  cdc_op             STRING    COMMENT 'Debezium op of the last applied event: c, r or u',
  source_ts          TIMESTAMP COMMENT 'commit time in Postgres (source.ts_ms)',
  source_lsn         BIGINT,
  source_tx_id       BIGINT,
  kafka_partition    INT,
  kafka_offset       BIGINT,
  silver_updated_at  TIMESTAMP COMMENT 'when this job last wrote the row'
) USING iceberg
PARTITIONED BY (days(started_at))
LOCATION '{location}'
TBLPROPERTIES ('format-version' = '2')
"""


# --------------------------------------------------------------------------- transform
def run_row_schema():
    from pyspark.sql.types import IntegerType, StringType, StructField, StructType

    return StructType([
        StructField("id", IntegerType()),
        StructField("user_id", IntegerType()),
        StructField("distance_km", StringType()),       # NUMERIC(6,3), decimal.handling.mode=string
        StructField("duration_seconds", IntegerType()),
        StructField("started_at", StringType()),        # TIMESTAMPTZ -> ZonedTimestamp ISO string
        StructField("points_awarded", IntegerType()),
        StructField("ledger_id", IntegerType()),
        StructField("idempotency_key", StringType()),
        StructField("created_at", StringType()),        # TIMESTAMPTZ -> ZonedTimestamp ISO string
        StructField("route_data", StringType()),        # JSONB -> io.debezium.data.Json (nullable)
    ])


def envelope_schema():
    from pyspark.sql.types import LongType, StringType, StructField, StructType

    row = run_row_schema()
    source = StructType([
        StructField("ts_ms", LongType()),
        StructField("txId", LongType()),
        StructField("lsn", LongType()),
        StructField("snapshot", StringType()),
    ])
    payload = StructType([
        StructField("before", row),
        StructField("after", row),
        StructField("source", source),
        StructField("op", StringType()),
        StructField("ts_ms", LongType()),
    ])
    # JsonConverter with schemas.enable=true: {"schema": {...}, "payload": {...}}. The embedded schema
    # is ignored; the payload is parsed with the fixed schema above.
    return StructType([StructField("payload", payload)])


def flatten(kafka_df):
    """Kafka records -> one row per change event: run columns (+ cdc metadata, kafka position)."""
    from pyspark.sql import functions as F

    e = F.from_json(F.col("value").cast("string"), envelope_schema()).alias("e")
    parsed = kafka_df.where(F.col("value").isNotNull()).select(e, "partition", "offset")
    events = parsed.where(F.col("e.payload.op").isNotNull())

    # Deletes carry the row (at least its key) in `before`; c/r/u in `after`.
    is_delete = F.col("e.payload.op") == "d"
    row = F.when(is_delete, F.col("e.payload.before")).otherwise(F.col("e.payload.after"))
    flat = events.select(
        row.alias("r"),
        F.col("e.payload.op").alias("cdc_op"),
        F.col("e.payload.source.ts_ms").alias("source_ts_ms"),
        F.col("e.payload.ts_ms").alias("event_ts_ms"),
        F.col("e.payload.source.lsn").alias("source_lsn"),
        F.col("e.payload.source.txId").alias("source_tx_id"),
        F.col("partition").alias("kafka_partition"),
        F.col("offset").alias("kafka_offset"),
    )
    return flat.select(
        F.col("r.id").alias("id"),
        F.col("r.user_id").alias("user_id"),
        F.col("r.distance_km").cast("decimal(6,3)").alias("distance_km"),
        F.col("r.duration_seconds").alias("duration_seconds"),
        F.col("r.started_at").cast("timestamp").alias("started_at"),   # ISO-8601 with zone
        F.col("r.points_awarded").alias("points_awarded"),
        F.col("r.ledger_id").alias("ledger_id"),
        F.col("r.idempotency_key").alias("idempotency_key"),
        F.col("r.created_at").cast("timestamp").alias("created_at"),
        F.col("r.route_data").alias("route_data"),
        "cdc_op",
        F.timestamp_millis(F.coalesce("source_ts_ms", "event_ts_ms")).alias("source_ts"),
        "source_lsn",
        "source_tx_id",
        "kafka_partition",
        "kafka_offset",
    ).where(F.col("id").isNotNull())


def latest_per_id(batch_df):
    """Keep the newest event per id. Debezium keys records by primary key, so all events for one id are
    in one partition and in commit order; LSN orders them, the Kafka offset breaks ties / covers null LSNs."""
    from pyspark.sql import Window
    from pyspark.sql import functions as F

    w = Window.partitionBy("id").orderBy(F.col("source_lsn").desc_nulls_last(), F.col("kafka_offset").desc())
    return batch_df.withColumn("_rn", F.row_number().over(w)).where("_rn = 1").drop("_rn")


def merge_sql(table: str, source_view: str) -> str:
    updates = ",\n      ".join(f"t.{c} = s.{c}" for c in COLUMNS)
    cols = ", ".join(COLUMNS)
    vals = ", ".join(f"s.{c}" for c in COLUMNS)
    return f"""
    MERGE INTO {table} t
    USING {source_view} s
    ON t.id = s.id
    WHEN MATCHED AND s.cdc_op = 'd' THEN DELETE
    WHEN MATCHED THEN UPDATE SET
      {updates}
    WHEN NOT MATCHED AND s.cdc_op <> 'd' THEN INSERT ({cols}) VALUES ({vals})
    """


def make_batch_writer(table: str):
    from pyspark.sql import functions as F

    def apply_batch(batch_df, batch_id: int) -> None:
        latest = latest_per_id(batch_df).withColumn("silver_updated_at", F.current_timestamp()).cache()
        try:
            counts = {r["cdc_op"]: r["n"] for r in latest.groupBy("cdc_op").agg(F.count("*").alias("n")).collect()}
            if not counts:
                log.info("batch %s: no events", batch_id)
                return
            view = f"rr_silver_batch_{batch_id}"
            latest.createOrReplaceTempView(view)
            latest.sparkSession.sql(merge_sql(table, view))
            latest.sparkSession.catalog.dropTempView(view)
            log.info("batch %s: merged %s ids into %s (latest op per id: %s)",
                     batch_id, sum(counts.values()), table, dict(sorted(counts.items())))
        finally:
            latest.unpersist()

    return apply_batch


# --------------------------------------------------------------------------- main
def main() -> int:
    parser = argparse.ArgumentParser(description="Stream rr.public.runs CDC events into Iceberg silver.runs.")
    parser.add_argument("--once", action="store_true", help="process all available data, then stop")
    args = parser.parse_args()
    setup_logging()

    cfg = CONFIG
    spark = build_spark("rr-silver-runs")
    namespace = cfg["table"].split(".")[0]
    ensure_namespace(spark, namespace)
    spark.sql(DDL.format(table=cfg["table"], location=table_location(cfg["table"])))

    kafka_df = (
        spark.readStream.format("kafka")
        .option("kafka.bootstrap.servers", cfg["bootstrap"])
        .option("subscribe", cfg["topic"])
        .option("startingOffsets", cfg["starting_offsets"])
        .option("failOnDataLoss", "false")   # topic may not exist yet / may be compacted
        .load()
    )
    writer = (
        flatten(kafka_df).writeStream
        .queryName("rr_silver_runs")
        .foreachBatch(make_batch_writer(cfg["table"]))
        .option("checkpointLocation", cfg["checkpoint"])
    )
    writer = writer.trigger(availableNow=True) if args.once else writer.trigger(processingTime=cfg["trigger_interval"])
    query = writer.start()
    log.info("query %s started: %s [%s] -> %s at %s (checkpoint %s)", query.id, cfg["topic"], cfg["bootstrap"],
             cfg["table"], table_location(cfg["table"]), cfg["checkpoint"])

    # PySpark's own SIGINT handler calls cancelAllJobs over py4j from inside the handler, which fails with
    # "reentrant call" while the main thread is blocked in a py4j call. These handlers only set a flag.
    stop_requested = threading.Event()

    def request_stop(signum, _frame):
        log.info("received %s: stopping query", signal.Signals(signum).name)
        stop_requested.set()

    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)

    failed = None
    try:
        while not stop_requested.is_set() and not query.awaitTermination(2):
            pass
    except Exception as exc:  # StreamingQueryException: the query died
        failed = exc
    finally:
        if query.isActive:
            query.stop()
        progress = query.lastProgress
        if progress:
            log.info("last batch %s: %s input rows", progress.get("batchId"), progress.get("numInputRows"))
        spark.stop()
    if failed is not None:
        log.error("query failed: %s", failed)
        return 1
    log.info("query stopped cleanly")
    return 0


if __name__ == "__main__":
    sys.exit(main())
