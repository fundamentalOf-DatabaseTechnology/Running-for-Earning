#!/usr/bin/env python
"""
PySpark batch job: GPS heatmap of historical runs.

    # from the repository root
    spark-submit --packages org.mongodb.spark:mongo-spark-connector_2.13:11.2.0 ^
        spark/heatmap_job.py

Reads `activities.routeGeoJSON`, explodes every GPS fix into its own row, maps it
to an H3 hexagonal cell, aggregates per cell, and replaces `heatmap_cells` with
the result.

Why `_2.13:11.2.0`: the connector is published per Scala version and 11.x is the
line that targets Spark 4.x. This project runs **Spark 4.3 on Scala 2.13**, so
`mongo-spark-connector_2.12:10.3.0` (Spark 3.x) fails to load.

Coordinate order is `[longitude, latitude]` — GeoJSON, and what
`POST /api/activities` validates. The select that builds `lat`/`lng` reverses it,
because H3 takes `(lat, lng)`.

**Privacy.** A cell is published only when at least `--min-users` distinct
runners passed through it. `user_count` uses `approx_count_distinct` (HyperLogLog,
~5 % relative error): at these cardinalities a two-runner cell would need a +50 %
error to be mistaken for three, so the gate holds, but `countDistinct` is the
switch to throw if you ever want an exact guarantee.
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_ENV = REPO_ROOT / "backend" / ".env"

DEFAULT_RESOLUTION = 10  # ~66 m hexagon edge: fine enough to render as a smooth heat band
DEFAULT_MIN_USERS = 3  # k-anonymity threshold
SOURCE_COLLECTION = "activities"
TARGET_COLLECTION = "heatmap_cells"

# A runner's track is stored as a GeoJSON LineString, so the fixes live at
# routeGeoJSON.coordinates as [lng, lat] pairs. There is deliberately no
# Feature/`geometry` fallback: the connector infers the schema from the data, so
# naming a field that does not exist is an analysis error, not a null.
COORDINATES = "routeGeoJSON.coordinates"


def load_env() -> None:
    """Read backend/.env without requiring python-dotenv (keeps the job dependency-free)."""
    if not BACKEND_ENV.is_file():
        return

    for line in BACKEND_ENV.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def with_database(uri: str, database: str, collection: str) -> str:
    """
    Point a MongoDB connection string at one collection.

    mongodb+srv://host/?retryWrites=true  ->  mongodb+srv://host/db.collection?retryWrites=true
    """
    from urllib.parse import urlsplit, urlunsplit

    parts = urlsplit(uri)
    return urlunsplit((parts.scheme, parts.netloc, f"/{database}.{collection}", parts.query, ""))


def redact(uri: str) -> str:
    """Connection string without credentials, for logging."""
    from urllib.parse import urlsplit, urlunsplit

    parts = urlsplit(uri)
    netloc = parts.netloc.split("@")[-1] if "@" in parts.netloc else parts.netloc
    return urlunsplit((parts.scheme, netloc, parts.path, "", ""))


def resolve_database(uri: str, override: str | None) -> str:
    if override:
        return override

    explicit = os.environ.get("MONGO_DB") or os.environ.get("MONGODB_DB")
    if explicit:
        return explicit

    # The Atlas URI used by this project carries no database in its path, and
    # mongoose.connect() then falls back to a database literally named "test".
    from pymongo import uri_parser

    try:
        return uri_parser.parse_uri(uri).get("database") or "test"
    except Exception:  # noqa: BLE001 - a malformed URI fails later with a better message
        return "test"


def build_spark(read_uri: str, write_uri: str):
    from pyspark.sql import SparkSession

    spark = (
        SparkSession.builder.appName("running-for-earning-heatmap")
        .master(os.environ.get("SPARK_MASTER", "local[4]"))
        # Connector-wide defaults; the reader/writer below pass the URIs again so
        # the job still works when an existing session owns the config.
        .config("spark.mongodb.read.connection.uri", read_uri)
        .config("spark.mongodb.write.connection.uri", write_uri)
        .getOrCreate()
    )
    spark.sparkContext.setLogLevel(os.environ.get("SPARK_LOG_LEVEL", "WARN"))
    return spark


def usable_activities(activities):
    """
    Runs that belong on the map.

    Rejected runs are anti-cheat failures and would poison the heatmap, so only
    `completed` counts — but `status` is absent on documents that predate the
    field (see backend/scripts/backfill-activity-status.js) and those must still
    be included, otherwise a missing backfill silently yields an empty map.
    """
    from pyspark.sql import functions as F

    return activities.where(
        F.col("status").isNull() | (F.col("status") == F.lit("completed"))
    )


def extract_points(activities):
    """
    One row per GPS fix: `userId`, `lat`, `lng`.

    `explode` discards nulls by itself, but the filter up front keeps the intent
    explicit and lets Spark prune activities that carry no route at all.
    """
    from pyspark.sql import functions as F

    coordinates = F.col(COORDINATES)

    routes = activities.where(F.col("routeGeoJSON").isNotNull() & (F.size(coordinates) > 0))

    exploded = routes.select(
        F.col("userId"),
        F.explode(coordinates).alias("point"),
    )

    return (
        exploded.select(
            F.col("userId"),
            # GeoJSON is [longitude, latitude]; H3 wants (lat, lng).
            F.col("point").getItem(1).cast("double").alias("lat"),
            F.col("point").getItem(0).cast("double").alias("lng"),
        )
        # A dropped GPS fix or a corrupted pair would otherwise become a bogus
        # hexagon off the coast of null island.
        .where(
            F.col("lat").isNotNull()
            & F.col("lng").isNotNull()
            & (F.col("lat").between(-90, 90))
            & (F.col("lng").between(-180, 180))
        )
    )


def aggregate_cells(points, resolution: int, min_users: int):
    """Map every point to an H3 cell, then count the cells that pass k-anonymity."""
    from pyspark.sql import functions as F
    from pyspark.sql.types import StringType

    import h3

    @F.udf(StringType())
    def to_h3(lat, lng):
        # h3 v4 API. The 3.x names (geo_to_h3 / h3_to_geo) no longer exist.
        return h3.latlng_to_cell(float(lat), float(lng), resolution)

    with_cell = points.withColumn("h3_index", to_h3(F.col("lat"), F.col("lng"))).where(
        F.col("h3_index").isNotNull()
    )

    # Coarser cells absorb more runners, so a cluster of one person's runs stays
    # invisible. Re-run with a higher --min-users to tighten it further.
    cells = with_cell.groupBy("h3_index").agg(
        F.count("*").alias("point_count"),
        F.approx_count_distinct("userId").alias("user_count"),
    )

    return cells.where(F.col("user_count") >= min_users)


def add_centers(cells):
    """Hexagon centres for the frontend, computed per cell rather than per point."""
    from pyspark.sql import functions as F
    from pyspark.sql.types import DoubleType

    import h3

    @F.udf(DoubleType())
    def cell_lat(h3_index):
        return h3.cell_to_latlng(h3_index)[0]

    @F.udf(DoubleType())
    def cell_lng(h3_index):
        return h3.cell_to_latlng(h3_index)[1]

    return cells.select(
        "h3_index",
        "point_count",
        "user_count",
        cell_lat(F.col("h3_index")).alias("center_lat"),
        cell_lng(F.col("h3_index")).alias("center_lng"),
    )


def ensure_index(uri: str, database: str, collection: str) -> None:
    """
    (Re)create the lookup index.

    `mode("overwrite")` drops the target collection, which takes its indexes with
    it, so this has to run after every write. create_index is idempotent.
    """
    from pymongo import ASCENDING, MongoClient

    client = MongoClient(uri, appname="running-for-earning-heatmap")
    try:
        client[database][collection].create_index([("h3_index", ASCENDING)], unique=True)
        client[database][collection].create_index([("point_count", ASCENDING)])
    finally:
        client.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="GPS heatmap -> heatmap_cells")
    parser.add_argument(
        "--mongo-uri",
        default=None,
        help="base connection string (default: MONGO_URI / MONGODB_URI, else mongodb://localhost:27017)",
    )
    parser.add_argument("--database", default=None, help="database (default: MONGO_DB, else the URI's, else test)")
    parser.add_argument("--read-uri", default=None, help="full read URI, e.g. mongodb://host/db.activities")
    parser.add_argument("--write-uri", default=None, help="full write URI, e.g. mongodb://host/db.heatmap_cells")
    parser.add_argument("--source-collection", default=SOURCE_COLLECTION)
    parser.add_argument("--target-collection", default=TARGET_COLLECTION)
    parser.add_argument("--resolution", type=int, default=DEFAULT_RESOLUTION, help="H3 resolution (default 8)")
    parser.add_argument("--min-users", type=int, default=DEFAULT_MIN_USERS, help="k-anonymity threshold (default 3)")
    args = parser.parse_args()

    load_env()

    try:
        import h3  # noqa: F401
    except ModuleNotFoundError:
        print("h3 is missing. Install it with:\n  python -m pip install h3")
        return 1

    base_uri = args.mongo_uri or os.environ.get("MONGO_URI") or os.environ.get("MONGODB_URI")
    if not base_uri:
        base_uri = "mongodb://localhost:27017"

    database = resolve_database(base_uri, args.database)
    read_uri = args.read_uri or with_database(base_uri, database, args.source_collection)
    write_uri = args.write_uri or with_database(base_uri, database, args.target_collection)

    print(f"Read             : {redact(read_uri)}")
    print(f"Write cells      : {redact(write_uri)}")
    print(f"H3 resolution    : {args.resolution}")
    print(f"k-anonymity      : user_count >= {args.min_users}")

    spark = build_spark(read_uri, write_uri)
    print(f"Spark            : {spark.version}")

    activities = spark.read.format("mongodb").option("connection.uri", read_uri).load()

    # Rejected runs are anti-cheat failures and would poison the map. `status` is
    # null on documents that predate the field (see
    # backend/scripts/backfill-activity-status.js) and those are still included,
    # otherwise a missing backfill would silently produce an empty heatmap.
    usable = usable_activities(activities)

    activity_count = usable.count()
    print(f"Activities       : {activity_count}")

    # --- areas -------------------------------------------------------------
    points = extract_points(usable)
    cells = aggregate_cells(points, args.resolution, args.min_users)
    heatmap = add_centers(cells).cache()

    published = heatmap.count()
    point_total = heatmap.agg({"point_count": "sum"}).collect()[0][0] or 0
    print(f"Cells published  : {published}")
    print(f"GPS points kept  : {point_total}")

    (
        heatmap.write.format("mongodb")
        .option("connection.uri", write_uri)
        .mode("overwrite")
        .save()
    )

    ensure_index(base_uri, database, args.target_collection)
    print(f"Wrote {published} cell(s) to {database}.{args.target_collection}")

    heatmap.unpersist()
    spark.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
