"""
Running & Earning: CDC pipeline for runs (Kafka -> PySpark Structured Streaming -> Azurite parquet).

Reads the Debezium change topic `rr.public.runs`, flattens each change event into one row
(the run's columns + op + event timestamps + Kafka partition/offset) and appends it as parquet,
partitioned by `event_date`, to Azure Blob Storage (Azurite locally) through hadoop-azure WASB.

Prerequisites
-------------
* Java 17 or 21 on PATH (or JAVA_HOME). PySpark 4.x does not run on Java 8/11.
* Python 3.10-3.14 with the pinned deps (PySpark 4.1.x: the newest line whose bundled Hadoop,
  3.4.2, still has the WASB driver; Hadoop 3.5 removed it, and ABFS does not work with Azurite):
      py -3.14 -m venv .venv-pipeline
      .venv-pipeline/Scripts/python -m pip install -r scripts/requirements-pipeline.txt
* The pipeline compose stack is up (Kafka, Debezium connector `rr-postgres`, Azurite):
      docker compose -f docker-compose.yml -f docker-compose.pipeline.yml up -d
* Network access on the first run: Spark downloads spark-sql-kafka / hadoop-azure from Maven
  Central into ~/.ivy2.5.2 (cached afterwards).
* Windows hosts only: Hadoop 3.4 needs winutils.exe + hadoop.dll (for 3.4.x) in %HADOOP_HOME%\\bin.
  These are not shipped by Apache; the script exits with a clear message when they are missing.
  Without them, use WSL/Linux or the Docker route below.

Run (from the repo root)
------------------------
      .venv-pipeline/Scripts/python scripts/pipeline.py              # stream until Ctrl+C
      .venv-pipeline/Scripts/python scripts/pipeline.py --once       # process what is there, then exit

Ctrl+C / SIGTERM stops the query cleanly; the checkpoint makes the next start resume where it left off.

Docker route (no host Java/winutils needed). Shares Azurite's network namespace, so WASB emulator
mode's fixed 127.0.0.1:10000 reaches Azurite and kafka:9092 resolves on the compose network
(in Git Bash prefix with MSYS_NO_PATHCONV=1):

      docker run --rm -it --user root --network container:running-for-earning-azurite-1 \\
        -v "$PWD:/app:ro" -w /app -e KAFKA_BOOTSTRAP_SERVERS=kafka:9092 \\
        --entrypoint bash apache/spark:4.1.0-java21-python3 -c \\
        "pip install -q --target /tmp/deps -r scripts/requirements-pipeline.txt &&
         unset SPARK_HOME && PYTHONPATH=/tmp/deps python3 scripts/pipeline.py"

Configuration (environment variables, defaults are for a host run)
------------------------------------------------------------------
  KAFKA_BOOTSTRAP_SERVERS          localhost:29092        (kafka:9092 inside the compose network)
  KAFKA_TOPIC                      rr.public.runs
  KAFKA_STARTING_OFFSETS           earliest               (only used when there is no checkpoint yet)
  AZURE_STORAGE_CONNECTION_STRING  UseDevelopmentStorage=true
  AZURE_CONTAINER                  rr-lake
  OUTPUT_PATH                      cdc/runs               (blob prefix inside the container)
  CHECKPOINT_PATH                  _checkpoints/runs      (blob prefix in the same container, or an
                                                           absolute URI like file:///D:/x or wasb://...)
  TRIGGER_INTERVAL                 30 seconds
  SPARK_MASTER                     local[*]

Checkpoint location: by default the checkpoint lives in the same Azurite container as the output.
The checkpoint and the parquet `_spark_metadata` log must stay together for exactly-once output,
so keeping them in one storage account means they share a lifecycle (back up / wipe together) and
survive the local machine's temp cleanup. It also avoids Hadoop's local-filesystem code path on
Windows, which needs winutils.exe. Set CHECKPOINT_PATH to an absolute URI to put it elsewhere.

Type mapping (connector: JsonConverter with schemas, decimal.handling.mode=string,
time.precision.mode=connect):
  INT                  -> int32 JSON number  -> IntegerType
  NUMERIC(6,3)         -> JSON string        -> DecimalType(6,3)
  VARCHAR              -> string             -> StringType
  TIMESTAMPTZ          -> io.debezium.time.ZonedTimestamp, an ISO-8601 UTC string -> TimestampType
                          (time.precision.mode only affects TIMESTAMP/DATE/TIME without tz)
  JSONB (route_data)   -> io.debezium.data.Json string -> StringType (raw JSON)
"""

from __future__ import annotations

import argparse
import glob
import logging
import os
import re
import signal
import sys
import threading

log = logging.getLogger("rr.pipeline")

# Well-known Azurite development account. `UseDevelopmentStorage=true` resolves to this account;
# its key is public and documented, and the WASB emulator mode does not need it.
DEV_ACCOUNT = "devstoreaccount1"


def env(name: str, default: str) -> str:
    value = os.environ.get(name, "").strip()
    return value or default


CONFIG = {
    "bootstrap": env("KAFKA_BOOTSTRAP_SERVERS", "localhost:29092"),
    "topic": env("KAFKA_TOPIC", "rr.public.runs"),
    "starting_offsets": env("KAFKA_STARTING_OFFSETS", "earliest"),
    "connection_string": env("AZURE_STORAGE_CONNECTION_STRING", "UseDevelopmentStorage=true"),
    "container": env("AZURE_CONTAINER", "rr-lake"),
    "output_path": env("OUTPUT_PATH", "cdc/runs"),
    "checkpoint_path": env("CHECKPOINT_PATH", "_checkpoints/runs"),
    "trigger_interval": env("TRIGGER_INTERVAL", "30 seconds"),
    "master": env("SPARK_MASTER", "local[*]"),
}


# --------------------------------------------------------------------------- storage
def is_dev_storage(connection_string: str) -> bool:
    return "usedevelopmentstorage=true" in connection_string.replace(" ", "").lower()


def ensure_container(connection_string: str, container: str) -> None:
    """Create the blob container if it does not exist (idempotent)."""
    from azure.core.exceptions import ResourceExistsError
    from azure.storage.blob import BlobServiceClient

    service = BlobServiceClient.from_connection_string(connection_string)
    try:
        service.create_container(container)
        log.info("created container %s on %s", container, service.url)
    except ResourceExistsError:
        log.info("container %s already exists on %s", container, service.url)


def parse_connection_string(connection_string: str) -> dict[str, str]:
    parts = {}
    for item in connection_string.split(";"):
        if "=" in item:
            key, _, value = item.partition("=")
            parts[key.strip()] = value.strip()
    return parts


def wasb_settings(connection_string: str, container: str) -> tuple[str, dict[str, str]]:
    """Return (wasb base URI for the container, hadoop conf) for the given connection string."""
    if is_dev_storage(connection_string):
        # hadoop-azure emulator mode: talks to http://127.0.0.1:10000/devstoreaccount1 with the
        # well-known dev key, as long as the URI authority is the emulator account name.
        return (
            f"wasb://{container}@{DEV_ACCOUNT}/",
            {"fs.azure.storage.emulator.account.name": DEV_ACCOUNT},
        )
    parts = parse_connection_string(connection_string)
    account, key = parts.get("AccountName"), parts.get("AccountKey")
    if not account or not key:
        raise SystemExit("AZURE_STORAGE_CONNECTION_STRING needs AccountName and AccountKey")
    suffix = parts.get("EndpointSuffix", "core.windows.net")
    host = f"{account}.blob.{suffix}"
    scheme = "wasbs" if parts.get("DefaultEndpointsProtocol", "https") == "https" else "wasb"
    return f"{scheme}://{container}@{host}/", {f"fs.azure.account.key.{host}": key}


def resolve(base: str, path: str) -> str:
    """A relative path is a prefix inside the container; an absolute URI is used as is."""
    return path if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", path) else base + path.strip("/")


# --------------------------------------------------------------------------- spark
def installed_versions() -> tuple[str, str, str]:
    """(spark, scala binary, hadoop) versions of the installed PySpark, read from its jars."""
    import pyspark

    jars = os.path.join(os.path.dirname(pyspark.__file__), "jars")
    names = [os.path.basename(p) for p in glob.glob(os.path.join(jars, "*.jar"))]

    def find(pattern: str) -> str:
        for name in names:
            m = re.fullmatch(pattern, name)
            if m:
                return m.group(1)
        raise SystemExit(f"cannot find a jar matching {pattern} in {jars}")

    spark = find(r"spark-core_\d+\.\d+-(.+)\.jar")
    scala = find(r"spark-core_(\d+\.\d+)-.+\.jar")
    hadoop = find(r"hadoop-client-api-(.+)\.jar")
    return spark, scala, hadoop


# azure-storage (legacy SDK used by WASB) version that hadoop-azure is built against.
AZURE_STORAGE_SDK = env("AZURE_STORAGE_SDK_VERSION", "7.0.1")


def fix_windows_launcher_temp() -> None:
    """Work around pyspark/bin/spark-class2.cmd on Windows.

    It redirects the launcher output to `%temp%\\spark-class-launcher-output-N.txt` WITHOUT quotes,
    so a TEMP containing a space (e.g. C:\\Users\\First Last\\...) makes the JVM gateway exit with
    JAVA_GATEWAY_EXITED. Point TEMP/TMP (for this process and the JVM it spawns) at a space-free dir.
    """
    if os.name != "nt" or " " not in os.environ.get("TEMP", ""):
        return
    tmp = env("SPARK_LAUNCH_TMPDIR", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".spark-tmp"))
    if " " in tmp:
        raise SystemExit(f"TEMP has a space and so does {tmp}; set SPARK_LAUNCH_TMPDIR to a path without spaces")
    os.makedirs(tmp, exist_ok=True)
    os.environ["TEMP"] = os.environ["TMP"] = tmp
    log.info("TEMP contains a space; using %s for the Spark launcher", tmp)


def check_windows_hadoop_home() -> None:
    """Hadoop 3.4 on Windows needs %HADOOP_HOME%\\bin\\winutils.exe (+ hadoop.dll): Spark chmods the
    jars it fetches for spark.jars.packages through it, so SparkContext fails without it."""
    if os.name != "nt":
        return
    home = os.environ.get("HADOOP_HOME", "")
    if not home or not os.path.isfile(os.path.join(home, "bin", "winutils.exe")):
        raise SystemExit(
            "On Windows, Spark/Hadoop 3.4 needs winutils.exe: set HADOOP_HOME to a directory whose bin\\ "
            "holds winutils.exe and hadoop.dll built for Hadoop 3.4.x, and add %HADOOP_HOME%\\bin to PATH. "
            "See https://cwiki.apache.org/confluence/display/HADOOP2/WindowsProblems. "
            "Alternatively run this script in Linux/WSL/Docker (see the docstring).")


def build_spark(hadoop_conf: dict[str, str]):
    from pyspark.sql import SparkSession

    check_windows_hadoop_home()
    fix_windows_launcher_temp()
    spark_v, scala_v, hadoop_v = installed_versions()
    major, minor = (int(x) for x in hadoop_v.split(".")[:2])
    if (major, minor) >= (3, 5):
        raise SystemExit(
            f"PySpark {spark_v} bundles Hadoop {hadoop_v}, which removed the WASB driver this pipeline "
            "uses for Azurite. Install the pinned PySpark: pip install -r scripts/requirements-pipeline.txt")
    packages = [
        f"org.apache.spark:spark-sql-kafka-0-10_{scala_v}:{spark_v}",
        f"org.apache.hadoop:hadoop-azure:{hadoop_v}",
        f"com.microsoft.azure:azure-storage:{AZURE_STORAGE_SDK}",
    ]
    log.info("spark %s (scala %s), hadoop %s; packages: %s", spark_v, scala_v, hadoop_v, packages)

    builder = (
        SparkSession.builder.appName("rr-runs-cdc")
        .master(CONFIG["master"])
        .config("spark.jars.packages", ",".join(packages))
        .config("spark.sql.session.timeZone", "UTC")
        .config("spark.sql.shuffle.partitions", "4")
        .config("spark.ui.showConsoleProgress", "false")
    )
    for key, value in hadoop_conf.items():
        builder = builder.config(f"spark.hadoop.{key}", value)
    spark = builder.getOrCreate()
    spark.sparkContext.setLogLevel("WARN")
    return spark


# --------------------------------------------------------------------------- transform
def run_row_schema():
    """payload.before / payload.after, from `runs` in src/server/schema.sql (+ E12 route_data)."""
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
        StructField("connector", StringType()),
        StructField("db", StringType()),
        StructField("schema", StringType()),
        StructField("table", StringType()),
        StructField("snapshot", StringType()),
        StructField("ts_ms", LongType()),
        StructField("txId", LongType()),
        StructField("lsn", LongType()),
    ])
    payload = StructType([
        StructField("before", row),
        StructField("after", row),
        StructField("source", source),
        StructField("op", StringType()),
        StructField("ts_ms", LongType()),
    ])
    # JsonConverter with schemas.enable=true: {"schema": {...}, "payload": {...}}. The embedded
    # schema is ignored; we parse the payload with the fixed schema above.
    return StructType([StructField("payload", payload)])


def transform(kafka_df):
    from pyspark.sql import functions as F

    def ts(col):
        # ZonedTimestamp, e.g. 2026-12-09T22:32:00.000000Z. Cast handles ISO-8601 with zone.
        return F.col(col).cast("timestamp")

    def millis(col):
        return F.timestamp_millis(F.col(col))

    parsed = kafka_df.select(
        F.from_json(F.col("value").cast("string"), envelope_schema()).alias("e"),
        F.col("value").isNull().alias("is_tombstone"),
        "partition",
        "offset",
        F.col("timestamp").alias("kafka_timestamp"),
    )
    # Tombstones are disabled on the connector, but skip null values defensively.
    events = parsed.where(~F.col("is_tombstone") & F.col("e.payload.op").isNotNull())

    # Deletes carry the row in `before`; creates/reads/updates in `after`.
    row = F.when(F.col("e.payload.op") == "d", F.col("e.payload.before")).otherwise(F.col("e.payload.after"))
    flat = events.select(
        row.alias("r"),
        F.col("e.payload.op").alias("op"),
        F.col("e.payload.ts_ms").alias("event_ts_ms"),
        F.col("e.payload.source.ts_ms").alias("source_ts_ms"),
        F.col("e.payload.source.lsn").alias("source_lsn"),
        F.col("e.payload.source.txId").alias("source_tx_id"),
        F.col("e.payload.source.snapshot").alias("source_snapshot"),
        "partition",
        "offset",
        "kafka_timestamp",
    )
    return flat.select(
        F.col("r.id").alias("id"),
        F.col("r.user_id").alias("user_id"),
        F.col("r.distance_km").cast("decimal(6,3)").alias("distance_km"),
        F.col("r.duration_seconds").alias("duration_seconds"),
        ts("r.started_at").alias("started_at"),
        F.col("r.points_awarded").alias("points_awarded"),
        F.col("r.ledger_id").alias("ledger_id"),
        F.col("r.idempotency_key").alias("idempotency_key"),
        ts("r.created_at").alias("created_at"),
        F.col("r.route_data").alias("route_data"),
        F.col("op"),
        (F.col("op") == "d").alias("is_deleted"),
        millis("source_ts_ms").alias("source_ts"),
        millis("event_ts_ms").alias("event_ts"),
        "source_lsn",
        "source_tx_id",
        "source_snapshot",
        F.col("partition").alias("kafka_partition"),
        F.col("offset").alias("kafka_offset"),
        "kafka_timestamp",
        # Partition by the date the change happened in Postgres (UTC); fall back to the Kafka
        # timestamp so a row is never written to a null partition.
        F.to_date(F.coalesce(millis("source_ts_ms"), millis("event_ts_ms"), F.col("kafka_timestamp"))).alias("event_date"),
    )


# --------------------------------------------------------------------------- main
def main() -> int:
    parser = argparse.ArgumentParser(description="Stream rr.public.runs CDC events to Azurite parquet.")
    parser.add_argument("--once", action="store_true",
                        help="process all available data in one or more batches, then stop")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("azure").setLevel(logging.WARNING)  # per-request HTTP logging is very noisy

    cfg = CONFIG
    ensure_container(cfg["connection_string"], cfg["container"])
    base, hadoop_conf = wasb_settings(cfg["connection_string"], cfg["container"])
    output = resolve(base, cfg["output_path"])
    checkpoint = resolve(base, cfg["checkpoint_path"])

    spark = build_spark(hadoop_conf)
    kafka_df = (
        spark.readStream.format("kafka")
        .option("kafka.bootstrap.servers", cfg["bootstrap"])
        .option("subscribe", cfg["topic"])
        .option("startingOffsets", cfg["starting_offsets"])
        .option("failOnDataLoss", "false")   # topic may not exist yet / may be compacted
        .load()
    )
    writer = (
        transform(kafka_df).writeStream.format("parquet")
        .queryName("rr_runs_cdc")
        .outputMode("append")
        .option("path", output)
        .option("checkpointLocation", checkpoint)
        .partitionBy("event_date")
    )
    writer = writer.trigger(availableNow=True) if args.once else writer.trigger(processingTime=cfg["trigger_interval"])

    query = writer.start()
    log.info("query %s started: %s [%s] -> %s (checkpoint %s)",
             query.id, cfg["topic"], cfg["bootstrap"], output, checkpoint)
    # Replace PySpark's SIGINT handler (it calls cancelAllJobs over py4j from inside the signal
    # handler, which breaks with "reentrant call" while the main thread is blocked in a py4j call).
    # The handlers only set a flag; the loop below polls and stops the query between batches.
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
