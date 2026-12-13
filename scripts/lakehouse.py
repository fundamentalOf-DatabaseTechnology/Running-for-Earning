"""
Shared Spark/Iceberg/MinIO setup for scripts/pipeline.py (silver) and scripts/gold_aggregates.py (gold).

One Iceberg catalog (`lake`, JdbcCatalog on the `catalog-db` Postgres, set as Spark's default catalog)
holds two namespaces whose data lives in separate MinIO buckets:
    silver.*  ->  s3a://lake-silver/silver/<table>
    gold.*    ->  s3a://lake-gold/gold/<table>
File access is hadoop-aws S3A (HadoopFileIO), the same filesystem that holds the streaming checkpoints
(s3a://spark-checkpoints/...).

Runtime: Spark 3.5.x / Scala 2.12 (iceberg-spark-runtime-3.5_2.12). In the compose `spark` image all
jars are baked into $SPARK_HOME/jars; anywhere else they are pulled with spark.jars.packages using
versions derived from the installed PySpark.

Environment (defaults are the compose-network values used by the `spark` service):
  S3_ENDPOINT               http://minio:9000
  S3_ACCESS_KEY             minioadmin        (compose passes MINIO_ROOT_USER)
  S3_SECRET_KEY             minioadmin        (compose passes MINIO_ROOT_PASSWORD)
  ICEBERG_CATALOG           lake
  ICEBERG_CATALOG_URI       jdbc:postgresql://catalog-db:5432/iceberg_catalog
  ICEBERG_CATALOG_USER      iceberg
  ICEBERG_CATALOG_PASSWORD  iceberg
  SILVER_BUCKET             lake-silver
  GOLD_BUCKET               lake-gold
  CHECKPOINT_BUCKET         spark-checkpoints
  SPARK_MASTER              local[*]
"""

from __future__ import annotations

import glob
import logging
import os
import re

log = logging.getLogger("rr.lakehouse")


def env(name: str, default: str) -> str:
    value = os.environ.get(name, "").strip()
    return value or default


S3 = {
    "endpoint": env("S3_ENDPOINT", "http://minio:9000"),
    "access_key": env("S3_ACCESS_KEY", "minioadmin"),
    "secret_key": env("S3_SECRET_KEY", "minioadmin"),
}
CATALOG = {
    "name": env("ICEBERG_CATALOG", "lake"),
    "uri": env("ICEBERG_CATALOG_URI", "jdbc:postgresql://catalog-db:5432/iceberg_catalog"),
    "user": env("ICEBERG_CATALOG_USER", "iceberg"),
    "password": env("ICEBERG_CATALOG_PASSWORD", "iceberg"),
}
BUCKETS = {
    "silver": env("SILVER_BUCKET", "lake-silver"),
    "gold": env("GOLD_BUCKET", "lake-gold"),
    "checkpoints": env("CHECKPOINT_BUCKET", "spark-checkpoints"),
}

# Versions that are not derivable from the installed PySpark. Keep in sync with scripts/spark.Dockerfile.
ICEBERG_VERSION = "1.12.0"
AWS_SDK_BUNDLE_VERSION = "1.12.262"   # what hadoop-aws 3.3.4 is built against (hadoop-project pom)
POSTGRES_JDBC_VERSION = "42.7.15"


# --------------------------------------------------------------------------- locations
def namespace_location(namespace: str) -> str:
    """silver -> s3a://lake-silver/silver, gold -> s3a://lake-gold/gold."""
    bucket = BUCKETS.get(namespace)
    if bucket is None:
        raise SystemExit(f"unknown namespace {namespace!r}: expected one of {sorted(n for n in BUCKETS if n != 'checkpoints')}")
    return f"s3a://{bucket}/{namespace}"


def table_location(table: str) -> str:
    namespace, _, name = table.partition(".")
    if not name or "." in name:
        raise SystemExit(f"table must be <namespace>.<table>, got {table!r}")
    return f"{namespace_location(namespace)}/{name}"


def ensure_namespace(spark, namespace: str) -> None:
    spark.sql(f"CREATE NAMESPACE IF NOT EXISTS {namespace} LOCATION '{namespace_location(namespace)}'")


# --------------------------------------------------------------------------- spark
def _jar_dirs() -> list[str]:
    dirs = []
    if os.environ.get("SPARK_HOME"):
        dirs.append(os.path.join(os.environ["SPARK_HOME"], "jars"))
    import pyspark

    dirs.append(os.path.join(os.path.dirname(pyspark.__file__), "jars"))
    return dirs


def _jars() -> list[str]:
    return [os.path.basename(p) for d in _jar_dirs() for p in glob.glob(os.path.join(d, "*.jar"))]


def runtime_versions() -> tuple[str, str, str]:
    """(spark, scala binary, hadoop) versions of the Spark distribution that will run, read from its jars."""
    names = _jars()

    def find(pattern: str) -> str:
        for name in names:
            m = re.fullmatch(pattern, name)
            if m:
                return m.group(1)
        raise SystemExit(f"cannot find a jar matching {pattern} in {_jar_dirs()}")

    return (
        find(r"spark-core_\d+\.\d+-(.+)\.jar"),
        find(r"spark-core_(\d+\.\d+)-.+\.jar"),
        find(r"hadoop-client-api-(.+)\.jar"),
    )


def build_spark(app_name: str, master: str | None = None, overrides: dict[str, str] | None = None,
                need_kafka: bool = True):
    """Spark session with the Iceberg catalog and S3A configured.

    master     defaults to $SPARK_MASTER or local[*].
    overrides  extra/overriding Spark conf, applied last (e.g. spark.driver.memory, spark.ui.enabled).
               JVM settings such as spark.driver.memory only take effect because PySpark passes them to
               spark-submit when it launches the JVM, i.e. before the first session in the process.
    need_kafka False leaves spark-sql-kafka out of spark.jars.packages (no effect with baked-in jars).
    """
    from pyspark.sql import SparkSession

    spark_v, scala_v, hadoop_v = runtime_versions()
    # iceberg-spark-runtime-3.5_2.12 only works on Spark 3.5 with Scala 2.12.
    if not spark_v.startswith("3.5.") or scala_v != "2.12":
        raise SystemExit(
            f"Spark {spark_v} / Scala {scala_v} found, but this pipeline uses iceberg-spark-runtime-3.5_2.12: "
            "run it in the compose `spark` image or pip install -r scripts/requirements-pipeline.txt (pyspark 3.5.x)")

    builder = SparkSession.builder.appName(app_name).master(master or env("SPARK_MASTER", "local[*]"))

    baked = any(n.startswith("iceberg-spark-runtime-3.5_2.12-") for n in _jars())
    if baked:
        log.info("spark %s (scala %s), hadoop %s; using baked-in jars", spark_v, scala_v, hadoop_v)
    else:
        packages = [
            f"org.apache.iceberg:iceberg-spark-runtime-3.5_{scala_v}:{ICEBERG_VERSION}",
            f"org.apache.hadoop:hadoop-aws:{hadoop_v}",
            f"com.amazonaws:aws-java-sdk-bundle:{AWS_SDK_BUNDLE_VERSION}",
            f"org.postgresql:postgresql:{POSTGRES_JDBC_VERSION}",
        ]
        if need_kafka:
            packages.append(f"org.apache.spark:spark-sql-kafka-0-10_{scala_v}:{spark_v}")
        log.info("spark %s (scala %s), hadoop %s; packages: %s", spark_v, scala_v, hadoop_v, packages)
        builder = builder.config("spark.jars.packages", ",".join(packages))

    cat = f"spark.sql.catalog.{CATALOG['name']}"
    conf = {
        "spark.sql.extensions": "org.apache.iceberg.spark.extensions.IcebergSparkSessionExtensions",
        cat: "org.apache.iceberg.spark.SparkCatalog",
        f"{cat}.catalog-impl": "org.apache.iceberg.jdbc.JdbcCatalog",
        f"{cat}.uri": CATALOG["uri"],
        f"{cat}.jdbc.user": CATALOG["user"],
        f"{cat}.jdbc.password": CATALOG["password"],
        f"{cat}.io-impl": "org.apache.iceberg.hadoop.HadoopFileIO",
        # Fallback only: every namespace and table here gets an explicit location.
        f"{cat}.warehouse": f"s3a://{BUCKETS['silver']}/warehouse",
        "spark.sql.defaultCatalog": CATALOG["name"],
        # MinIO through hadoop-aws S3A.
        "spark.hadoop.fs.s3a.impl": "org.apache.hadoop.fs.s3a.S3AFileSystem",
        "spark.hadoop.fs.s3a.endpoint": S3["endpoint"],
        "spark.hadoop.fs.s3a.path.style.access": "true",
        "spark.hadoop.fs.s3a.connection.ssl.enabled": str(S3["endpoint"].startswith("https")).lower(),
        "spark.hadoop.fs.s3a.aws.credentials.provider": "org.apache.hadoop.fs.s3a.SimpleAWSCredentialsProvider",
        "spark.hadoop.fs.s3a.access.key": S3["access_key"],
        "spark.hadoop.fs.s3a.secret.key": S3["secret_key"],
        "spark.sql.session.timeZone": "UTC",
        "spark.sql.shuffle.partitions": "4",
        "spark.ui.showConsoleProgress": "false",
    }
    conf.update(overrides or {})
    for key, value in conf.items():
        builder = builder.config(key, value)
    spark = builder.getOrCreate()
    spark.sparkContext.setLogLevel("WARN")
    return spark


def setup_logging() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("py4j").setLevel(logging.WARNING)
