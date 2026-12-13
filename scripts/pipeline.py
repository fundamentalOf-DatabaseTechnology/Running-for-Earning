"""
Running & Earning: silver CDC job (Kafka -> PySpark Structured Streaming -> Iceberg silver.* on MinIO).

One Spark JVM runs one streaming query per silver table, each reading its Debezium topic and applying every
micro-batch with MERGE INTO keyed on the primary key:
  * within a batch only the latest event per key is kept (highest source LSN, then Kafka offset);
  * op c / r / u  -> upsert the row;
  * op d          -> delete the row (Debezium puts the deleted row's key in `before`).
Each silver table mirrors the current state of its Postgres table (minus deliberately dropped personal
columns, see TABLES) plus CDC metadata columns. Re-applying events is idempotent.

  silver table          topic                   data                                      checkpoint
  silver.runs           rr.public.runs          s3a://lake-silver/silver/runs             s3a://spark-checkpoints/silver/runs
  silver.users          rr.public.users         s3a://lake-silver/silver/users            s3a://spark-checkpoints/silver/users
  silver.point_ledger   rr.public.point_ledger  s3a://lake-silver/silver/point_ledger     s3a://spark-checkpoints/silver/point_ledger
  silver.redemptions    rr.public.redemptions   s3a://lake-silver/silver/redemptions      s3a://spark-checkpoints/silver/redemptions
  silver.reward_items   rr.public.reward_items  s3a://lake-silver/silver/reward_items     s3a://spark-checkpoints/silver/reward_items

Silver reads Kafka directly (the plan's design reads bronze JSON from a Kafka Connect S3 sink, which is not
built). Tables are configuration (TABLES below): topic, key, wire schema and output columns.

Runtime
-------
Runs in the compose `spark` service (scripts/spark.Dockerfile: Spark 3.5.10 / Scala 2.12 / Java 17,
Iceberg 1.12.0, hadoop-aws 3.3.4, aws-java-sdk-bundle 1.12.262, spark-sql-kafka, Postgres JDBC baked in).
C = docker compose -f docker-compose.yml -f docker-compose.pipeline.yml

    $C up -d --build --no-deps spark                                      # streaming, all tables
    $C logs -f spark
    $C stop spark && $C run --rm --no-deps spark \\
        python3 /opt/rr/scripts/pipeline.py --once                         # one-shot: drain all, then exit
    ... python3 /opt/rr/scripts/pipeline.py --once --tables users,runs     # a subset

In Git Bash prefix these with MSYS_NO_PATHCONV=1, or it rewrites /opt/... into a Windows path.
Stop the streaming service before a one-shot run (they share checkpoints). SIGINT/SIGTERM stop all
queries cleanly between batches.

Testing a table spec against another topic/table (own checkpoint, derived from the target):
    ... pipeline.py --once --tables users --topic rr.verify.users --target silver.users_verify

Configuration (environment; S3/catalog settings in scripts/lakehouse.py)
------------------------------------------------------------------------
  KAFKA_BOOTSTRAP_SERVERS   kafka:9092
  KAFKA_STARTING_OFFSETS    earliest               (only when a table's checkpoint is new)
  SILVER_TABLES             all                    (comma list of TABLES keys; --tables overrides)
  TRIGGER_INTERVAL          30 seconds
  KAFKA_TOPIC / SILVER_TABLE / CHECKPOINT_PATH     single-table overrides (same as --topic/--target)

Wire types (connector: JsonConverter with schemas, decimal.handling.mode=string, time.precision.mode=connect),
checked against the real messages on each topic:
  INT -> int32 | NUMERIC -> string -> DECIMAL | VARCHAR/TEXT (incl. CHECK-constrained "enums") -> string
  BOOLEAN -> boolean | DATE -> int32 days since epoch | JSONB -> io.debezium.data.Json string
  TIMESTAMPTZ -> io.debezium.time.ZonedTimestamp ISO-8601 string -> TIMESTAMP (UTC)
"""

from __future__ import annotations

import argparse
import logging
import signal
import sys
import threading
import time
from dataclasses import dataclass, field, replace

from lakehouse import BUCKETS, build_spark, ensure_namespace, env, setup_logging, table_location

log = logging.getLogger("rr.pipeline")


# --------------------------------------------------------------------------- table configuration
@dataclass(frozen=True)
class Col:
    name: str
    sql_type: str            # Iceberg/Spark SQL type of the silver column
    expr: str | None = None  # Spark SQL over the parsed row `r.*`; default: CAST(r.<name> AS <sql_type>)
    comment: str = ""


@dataclass(frozen=True)
class TableSpec:
    topic: str
    wire: dict[str, str]          # fields parsed from the Debezium row: name -> int|long|string|boolean
    columns: list[Col]
    key: str = "id"
    partitioned_by: str | None = None
    dropped: dict[str, str] = field(default_factory=dict)   # documentation: column -> why it is not in silver


def ts(name: str, comment: str = "UTC") -> Col:
    return Col(name, "TIMESTAMP", comment=comment)   # ZonedTimestamp ISO string; CAST handles the zone


TABLES: dict[str, TableSpec] = {
    # schema.sql `runs` (+ E12 route_data, absent in the live DB until the server applies Sprint 5).
    # Column list and order must stay as created in Phase 3: the table already exists.
    "runs": TableSpec(
        topic="rr.public.runs",
        wire={"id": "int", "user_id": "int", "distance_km": "string", "duration_seconds": "int",
              "started_at": "string", "points_awarded": "int", "ledger_id": "int",
              "idempotency_key": "string", "created_at": "string", "route_data": "string"},
        columns=[Col("id", "INT", comment="runs.id (primary key, MERGE key)"), Col("user_id", "INT"),
                 Col("distance_km", "DECIMAL(6,3)"), Col("duration_seconds", "INT"), ts("started_at"),
                 Col("points_awarded", "INT"), Col("ledger_id", "INT"), Col("idempotency_key", "STRING"),
                 ts("created_at"),
                 Col("route_data", "STRING", comment="raw JSONB as JSON text; null when absent")],
        partitioned_by="days(started_at)",
    ),
    # schema.sql `users` (+ E7 is_admin). password_hash never reaches Kafka (connector column.exclude.list)
    # and is not in this spec either.
    "users": TableSpec(
        topic="rr.public.users",
        wire={"id": "int", "gender": "string", "date_of_birth": "int", "weekly_goal_km": "string",
              "is_onboarded": "boolean", "is_admin": "boolean", "created_at": "string"},
        columns=[Col("id", "INT", comment="users.id (primary key, MERGE key)"),
                 Col("gender", "STRING", comment="female | male | non_binary | prefer_not_to_say | null"),
                 Col("birth_year", "INT", "year(date_add(DATE'1970-01-01', r.date_of_birth))",
                     "year of date_of_birth only (coarse); exact date dropped"),
                 Col("weekly_goal_km", "DECIMAL(5,1)"), Col("is_onboarded", "BOOLEAN"),
                 Col("is_admin", "BOOLEAN"), ts("created_at")],
        dropped={"email": "contact data", "display_name": "personal name",
                 "date_of_birth": "exact birth date (kept as birth_year)",
                 "weight_kg": "health data", "height_cm": "health data",
                 "password_hash": "credential (already excluded by the connector)"},
    ),
    # schema.sql `point_ledger` (append-only event log). reason: welcome_bonus | run_credit | redemption | expiry_adjustment
    "point_ledger": TableSpec(
        topic="rr.public.point_ledger",
        wire={"id": "int", "user_id": "int", "delta": "int", "reason": "string", "expires_at": "string",
              "source_ledger_id": "int", "created_at": "string"},
        columns=[Col("id", "INT", comment="point_ledger.id (primary key, MERGE key)"), Col("user_id", "INT"),
                 Col("delta", "INT", comment="positive = earned, negative = spent/expired"),
                 Col("reason", "STRING", comment="welcome_bonus | run_credit | redemption | expiry_adjustment"),
                 ts("expires_at", "UTC; set on earning rows only"),
                 Col("source_ledger_id", "INT", comment="earning row an expiry_adjustment expires"),
                 ts("created_at")],
        partitioned_by="days(created_at)",
    ),
    # schema.sql `redemptions` (+ E11 used_by_user_id / used_idempotency_key, absent in the live DB until
    # the server applies Sprint 4: null until then).
    "redemptions": TableSpec(
        topic="rr.public.redemptions",
        wire={"id": "int", "redemption_code": "string", "user_id": "int", "item_id": "int", "ledger_id": "int",
              "cost": "int", "fulfillment": "string", "idempotency_key": "string", "used_at": "string",
              "used_by_user_id": "int", "used_idempotency_key": "string", "address_city": "string",
              "address_country": "string", "created_at": "string"},
        columns=[Col("id", "INT", comment="redemptions.id (primary key, MERGE key)"),
                 Col("redemption_code", "STRING", comment="RDM-nnnnn reference (not a bearer code)"),
                 Col("user_id", "INT"), Col("item_id", "INT"), Col("ledger_id", "INT"),
                 Col("cost", "INT", comment="points spent (snapshot of item cost)"),
                 Col("fulfillment", "STRING", comment="digital | physical"),
                 Col("idempotency_key", "STRING"), ts("used_at", "UTC; null until the voucher is used"),
                 Col("used_by_user_id", "INT"), Col("used_idempotency_key", "STRING"),
                 Col("address_city", "STRING", comment="physical only; coarse location"),
                 Col("address_country", "STRING", comment="physical only; coarse location"),
                 ts("created_at")],
        dropped={"voucher_code": "bearer secret: whoever has it can use the voucher",
                 "address_name": "recipient name", "address_street": "street address",
                 "address_postal_code": "precise location"},
    ),
    # schema.sql `reward_items` (+ E7 image_url). Catalog data, no personal data.
    "reward_items": TableSpec(
        topic="rr.public.reward_items",
        wire={"id": "int", "slug": "string", "title": "string", "description": "string", "terms": "string",
              "cost": "int", "stock": "int", "fulfillment": "string", "image": "string",
              "voucher_valid_days": "int", "image_url": "string", "created_at": "string"},
        columns=[Col("id", "INT", comment="reward_items.id (primary key, MERGE key)"), Col("slug", "STRING"),
                 Col("title", "STRING"), Col("description", "STRING"), Col("terms", "STRING"),
                 Col("cost", "INT"), Col("stock", "INT", comment="remaining stock (decremented per redemption)"),
                 Col("fulfillment", "STRING", comment="digital | physical"), Col("image", "STRING"),
                 Col("voucher_valid_days", "INT"), Col("image_url", "STRING"), ts("created_at")],
    ),
}

META_COLUMNS = [
    Col("cdc_op", "STRING", comment="Debezium op of the last applied event: c, r or u"),
    Col("source_ts", "TIMESTAMP", comment="commit time in Postgres (source.ts_ms)"),
    Col("source_lsn", "BIGINT"), Col("source_tx_id", "BIGINT"),
    Col("kafka_partition", "INT"), Col("kafka_offset", "BIGINT"),
    Col("silver_updated_at", "TIMESTAMP", comment="when this job last wrote the row"),
]


# --------------------------------------------------------------------------- generic CDC logic
def all_columns(spec: TableSpec) -> list[str]:
    return [c.name for c in spec.columns + META_COLUMNS]


def ddl(spec: TableSpec, table: str) -> str:
    def line(c: Col) -> str:
        comment = c.comment.replace("'", "")
        return f"  {c.name} {c.sql_type}" + (f" COMMENT '{comment}'" if comment else "")

    cols = ",\n".join(line(c) for c in spec.columns + META_COLUMNS)
    part = f"PARTITIONED BY ({spec.partitioned_by})\n" if spec.partitioned_by else ""
    return (f"CREATE TABLE IF NOT EXISTS {table} (\n{cols}\n) USING iceberg\n{part}"
            f"LOCATION '{table_location(table)}'\nTBLPROPERTIES ('format-version' = '2')")


def envelope_schema(spec: TableSpec):
    from pyspark.sql.types import BooleanType, IntegerType, LongType, StringType, StructField, StructType

    types = {"int": IntegerType(), "long": LongType(), "string": StringType(), "boolean": BooleanType()}
    row = StructType([StructField(n, types[t]) for n, t in spec.wire.items()])
    source = StructType([StructField("ts_ms", LongType()), StructField("txId", LongType()),
                         StructField("lsn", LongType()), StructField("snapshot", StringType())])
    payload = StructType([StructField("before", row), StructField("after", row), StructField("source", source),
                          StructField("op", StringType()), StructField("ts_ms", LongType())])
    # JsonConverter with schemas.enable=true: {"schema": ..., "payload": ...}; the embedded schema is ignored.
    return StructType([StructField("payload", payload)])


def flatten(spec: TableSpec, kafka_df):
    """Kafka records -> one row per change event: silver columns (minus silver_updated_at)."""
    from pyspark.sql import functions as F

    e = F.from_json(F.col("value").cast("string"), envelope_schema(spec)).alias("e")
    events = (kafka_df.where(F.col("value").isNotNull()).select(e, "partition", "offset")
              .where(F.col("e.payload.op").isNotNull()))
    row = F.when(F.col("e.payload.op") == "d", F.col("e.payload.before")).otherwise(F.col("e.payload.after"))
    flat = events.select(
        row.alias("r"),
        F.col("e.payload.op").alias("cdc_op"),
        F.timestamp_millis(F.coalesce(F.col("e.payload.source.ts_ms"), F.col("e.payload.ts_ms"))).alias("source_ts"),
        F.col("e.payload.source.lsn").alias("source_lsn"),
        F.col("e.payload.source.txId").alias("source_tx_id"),
        F.col("partition").alias("kafka_partition"),
        F.col("offset").alias("kafka_offset"),
    )
    selected = [F.expr(c.expr or f"CAST(r.{c.name} AS {c.sql_type})").alias(c.name) for c in spec.columns]
    meta = ["cdc_op", "source_ts", "source_lsn", "source_tx_id", "kafka_partition", "kafka_offset"]
    return flat.select(*selected, *meta).where(F.col(spec.key).isNotNull())


def latest_per_key(batch_df, key: str):
    """Newest event per key. Debezium keys records by primary key, so one key's events share a partition and
    arrive in commit order; LSN orders them, the Kafka offset breaks ties / covers null LSNs."""
    from pyspark.sql import Window
    from pyspark.sql import functions as F

    w = Window.partitionBy(key).orderBy(F.col("source_lsn").desc_nulls_last(), F.col("kafka_offset").desc())
    return batch_df.withColumn("_rn", F.row_number().over(w)).where("_rn = 1").drop("_rn")


def merge_sql(spec: TableSpec, table: str, source_view: str) -> str:
    cols = all_columns(spec)
    updates = ",\n      ".join(f"t.{c} = s.{c}" for c in cols)
    return f"""
    MERGE INTO {table} t
    USING {source_view} s
    ON t.{spec.key} = s.{spec.key}
    WHEN MATCHED AND s.cdc_op = 'd' THEN DELETE
    WHEN MATCHED THEN UPDATE SET
      {updates}
    WHEN NOT MATCHED AND s.cdc_op <> 'd' THEN INSERT ({", ".join(cols)}) VALUES ({", ".join("s." + c for c in cols)})
    """


def make_batch_writer(spec: TableSpec, table: str):
    from pyspark.sql import functions as F

    def apply_batch(batch_df, batch_id: int) -> None:
        latest = latest_per_key(batch_df, spec.key).withColumn("silver_updated_at", F.current_timestamp()).cache()
        try:
            counts = {r["cdc_op"]: r["n"] for r in latest.groupBy("cdc_op").agg(F.count("*").alias("n")).collect()}
            if not counts:
                log.info("%s batch %s: no events", table, batch_id)
                return
            view = f"rr_batch_{table.replace('.', '_')}_{batch_id}"
            latest.createOrReplaceTempView(view)
            latest.sparkSession.sql(merge_sql(spec, table, view))
            latest.sparkSession.catalog.dropTempView(view)
            log.info("%s batch %s: merged %s keys (latest op per key: %s)",
                     table, batch_id, sum(counts.values()), dict(sorted(counts.items())))
        finally:
            latest.unpersist()

    return apply_batch


def start_query(spark, name: str, spec: TableSpec, table: str, checkpoint: str, once: bool, interval: str):
    ensure_namespace(spark, table.split(".")[0])
    spark.sql(ddl(spec, table))
    kafka_df = (
        spark.readStream.format("kafka")
        .option("kafka.bootstrap.servers", env("KAFKA_BOOTSTRAP_SERVERS", "kafka:9092"))
        .option("subscribe", spec.topic)
        .option("startingOffsets", env("KAFKA_STARTING_OFFSETS", "earliest"))
        .option("failOnDataLoss", "false")   # topic may not exist yet / may be compacted
        .load()
    )
    writer = (flatten(spec, kafka_df).writeStream.queryName(f"rr_silver_{name}")
              .foreachBatch(make_batch_writer(spec, table)).option("checkpointLocation", checkpoint))
    writer = writer.trigger(availableNow=True) if once else writer.trigger(processingTime=interval)
    query = writer.start()
    log.info("query %s started: %s -> %s at %s (checkpoint %s)", query.id, spec.topic, table,
             table_location(table), checkpoint)
    return query


# --------------------------------------------------------------------------- main
def main() -> int:
    parser = argparse.ArgumentParser(description="Stream Debezium CDC topics into Iceberg silver tables.")
    parser.add_argument("--once", action="store_true", help="process all available data, then stop")
    parser.add_argument("--tables", default=env("SILVER_TABLES", "all"), help=f"comma list of {list(TABLES)} or all")
    parser.add_argument("--topic", default=env("KAFKA_TOPIC", ""), help="override the topic (single table only)")
    parser.add_argument("--target", default=env("SILVER_TABLE", ""), help="override the silver table (single table only)")
    parser.add_argument("--checkpoint", default=env("CHECKPOINT_PATH", ""), help="override the checkpoint (single table only)")
    args = parser.parse_args()
    setup_logging()

    names = list(TABLES) if args.tables == "all" else [t.strip() for t in args.tables.split(",") if t.strip()]
    unknown = [n for n in names if n not in TABLES]
    if unknown or not names:
        raise SystemExit(f"unknown table(s) {unknown}; expected some of {list(TABLES)}")
    if (args.topic or args.target or args.checkpoint) and len(names) != 1:
        raise SystemExit("--topic/--target/--checkpoint need exactly one table in --tables")

    interval = env("TRIGGER_INTERVAL", "30 seconds")
    spark = build_spark("rr-silver")
    queries = []
    try:
        for name in names:
            spec = TABLES[name]
            if args.topic:
                spec = replace(spec, topic=args.topic)
            table = args.target or f"silver.{name}"
            checkpoint = args.checkpoint or f"s3a://{BUCKETS['checkpoints']}/{table.replace('.', '/')}"
            queries.append(start_query(spark, name, spec, table, checkpoint, args.once, interval))
    except Exception:
        for q in queries:
            q.stop()
        spark.stop()
        raise

    # PySpark's own SIGINT handler calls cancelAllJobs over py4j from inside the handler, which fails with
    # "reentrant call" while the main thread is in a py4j call. These handlers only set a flag.
    stop_requested = threading.Event()

    def request_stop(signum, _frame):
        log.info("received %s: stopping %s queries", signal.Signals(signum).name, len(queries))
        stop_requested.set()

    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)

    failed: list[str] = []
    try:
        while not stop_requested.is_set():
            failed = [f"{q.name}: {q.exception()}" for q in queries if q.exception() is not None]
            if failed or not any(q.isActive for q in queries):
                break
            time.sleep(2)
    finally:
        for q in queries:
            if q.isActive:
                q.stop()
        for q in queries:
            p = q.lastProgress
            if p:
                log.info("%s: last batch %s, %s input rows", q.name, p.get("batchId"), p.get("numInputRows"))
        spark.stop()
    if failed:
        for message in failed:
            log.error("query failed: %s", message)
        return 1
    log.info("all queries stopped cleanly")
    return 0


if __name__ == "__main__":
    sys.exit(main())
