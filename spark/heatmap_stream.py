#!/usr/bin/env python
"""
PySpark Structured Streaming job: incremental GPS heatmap.

    # from the repository root (PowerShell)
    spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 ^
        spark/heatmap_stream.py

Reads `heatmap-events` — one small message per accepted run, published by
`POST /api/activities` — and folds each run's GPS track into H3 cells as it
arrives. `spark/heatmap_job.py` remains the full rebuild / backfill: this job is
what keeps the map fresh between rebuilds without re-scanning every stored
activity.

Why Kafka at all: the old batch model is O(total history) per refresh — every
run re-explodes every GPS fix ever recorded. Here the work is O(new runs): a
micro-batch only touches the activities named by the messages it reads, so more
runners mean more messages spread over the topic's partitions, not a slower map.
The stream is meant to run alongside the API (and the run processor); the two
consume different topics.

Why the message does not carry the track: a run's `routeGeoJSON` can be
thousands of GPS fixes. The event carries ids only; the job loads the route from
`activities` with one `$in` query per micro-batch, so the log stays small and
MongoDB stays the single source of truth for coordinates.

Why pymongo inside `foreachBatch` (same as `run_processor.py`): Kafka delivers at
least once and Spark replays a micro-batch after a crash, so the writes must be
idempotent. The job *claims* each activity in `heatmap_processed_activities`
(unique `activityId`) before touching any cell — only the first delivery gets
through, so a replay cannot double-count points. The batch handler runs on the
driver, one connection for the life of the stream.

The `_2.13:4.3.0` coordinates match Spark 4.3 on Scala 2.13; the `_2.12` /
Spark 3.x artifact fails to load. No MongoDB Spark connector is needed: every
Mongo operation is a pymongo call.

Data written (all in the same database as `activities`):

  heatmap_cells                 $inc point_count / user_count per H3 cell
  heatmap_cell_users            unique (h3_index, user_id) — exact distinct runners
  heatmap_processed_activities  unique activityId — the idempotency claim

k-anonymity is enforced by `GET /api/heatmap` (`user_count >= 3`), not by the
jobs: a cell below the floor is stored so that later runners can push it over
it. Both jobs must therefore write *every* cell they see.
"""
from __future__ import annotations

import argparse
import os
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_ENV = REPO_ROOT / "backend" / ".env"

DEFAULT_TOPIC = "heatmap-events"
DEFAULT_RESOLUTION = 10  # ~66 m hexagon edge — same as spark/heatmap_job.py
DEFAULT_MAX_OFFSETS = 1000  # messages per micro-batch; bounds latency under a burst

ACTIVITIES = "activities"
CELLS = "heatmap_cells"
CELL_USERS = "heatmap_cell_users"
PROCESSED = "heatmap_processed_activities"

# run_processor.py owns the verdict logic; importing the module is what keeps a
# single copy of the pace tiers. It has no import-time side effects (its helper
# imports are lazy), and it lives next to this file.
sys.path.insert(0, str(Path(__file__).resolve().parent))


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


def resolve_mongo_uri() -> str:
    uri = os.environ.get("MONGO_URI") or os.environ.get("MONGODB_URI")
    if not uri:
        raise SystemExit(
            "MONGO_URI / MONGODB_URI is not set.\n"
            "Put it in backend/.env (the job reads that file) or export it first."
        )
    return uri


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


def redact(uri: str) -> str:
    """Connection string without credentials, for logging."""
    parts = urlsplit(uri)
    netloc = parts.netloc.split("@")[-1] if "@" in parts.netloc else parts.netloc
    return urlunsplit((parts.scheme, netloc, parts.path, "", ""))


def _utcnow() -> datetime:
    # Naive UTC, matching how pymongo/Mongoose store dates here.
    return datetime.now(timezone.utc).replace(tzinfo=None)


def approved_events(source):
    """
    Keep only runs the anti-cheat rules would approve.

    Re-uses `build_verdict_frame` from `run_processor.py`, so the heatmap applies
    the exact same distance-tiered pace floors as the points pipeline: a message
    injected straight onto `heatmap-events` cannot put an impossible track on the
    map, and a `rejected` run never contributes a cell.
    """
    from pyspark.sql import functions as F

    from run_processor import build_verdict_frame

    return build_verdict_frame(source).where(F.col("verdict") == F.lit("approved")).select(
        "activityId", "userId"
    )


def fold_track(route, resolution: int):
    """
    Map one activity's GeoJSON track to {h3_index: point_count}.

    Coordinates are `[longitude, latitude]` (GeoJSON). Fixes outside the valid
    range are dropped before they can create a bogus hexagon — mirrors
    `extract_points` in `spark/heatmap_job.py`.
    """
    import h3

    if not isinstance(route, dict):
        return {}

    coordinates = route.get("coordinates")
    if not isinstance(coordinates, list):
        return {}

    counts: dict[str, int] = {}

    for point in coordinates:
        if not isinstance(point, (list, tuple)) or len(point) < 2:
            continue

        lng, lat = point[0], point[1]
        if not isinstance(lng, (int, float)) or not isinstance(lat, (int, float)):
            continue
        if not (-90 <= lat <= 90) or not (-180 <= lng <= 180):
            continue

        cell = h3.latlng_to_cell(float(lat), float(lng), resolution)
        counts[cell] = counts.get(cell, 0) + 1

    return counts


class HeatmapWriter:
    """MongoDB side of foreachBatch: one connection for the life of the stream."""

    def __init__(self, uri: str, database: str, resolution: int) -> None:
        from pymongo import ASCENDING, MongoClient

        self.resolution = resolution
        self._client = MongoClient(uri, appname="running-for-earning-heatmap-stream")
        self.db = self._client[database]
        self.activities = self.db[ACTIVITIES]
        self.cells = self.db[CELLS]
        self.cell_users = self.db[CELL_USERS]
        self.processed = self.db[PROCESSED]

        # Idempotent; the unique keys are what make the stream safe to replay.
        self.cells.create_index([("h3_index", ASCENDING)], unique=True)
        self.cells.create_index([("point_count", ASCENDING)])
        self.cell_users.create_index(
            [("h3_index", ASCENDING), ("user_id", ASCENDING)], unique=True
        )
        self.processed.create_index([("activityId", ASCENDING)], unique=True)

    def close(self) -> None:
        self._client.close()

    # -- claim -------------------------------------------------------------
    def claim(self, activity_id: str) -> bool:
        """
        True when this activity has not been folded into the heatmap yet.

        The insert IS the gate: `activityId` is unique, so of N deliveries of the
        same message exactly one wins and a replayed batch cannot double-count.
        """
        from pymongo.errors import DuplicateKeyError

        try:
            self.processed.insert_one(
                {"activityId": activity_id, "processedAt": _utcnow()}
            )
            return True
        except DuplicateKeyError:
            return False

    # -- read --------------------------------------------------------------
    def load_routes(self, activity_ids):
        """The claimed activities' GPS tracks, in one `$in` query."""
        from bson import ObjectId
        from bson.errors import InvalidId

        object_ids = []
        for value in activity_ids:
            try:
                object_ids.append(ObjectId(str(value)))
            except (InvalidId, TypeError):
                continue

        if not object_ids:
            return []

        return list(
            self.activities.find(
                {"_id": {"$in": object_ids}},
                {"userId": 1, "routeGeoJSON": 1},
            )
        )

    # -- write -------------------------------------------------------------
    def apply_cells(self, cells) -> tuple[int, int, int]:
        """
        Bump the counters for one micro-batch.

        `cells` is {h3_index: {"points": int, "users": set[str]}}. Two bulk writes:

          1. `heatmap_cell_users` — a (cell, runner) pair counts once, however
             many runs the runner adds later. Pairs that are inserted now (the
             upsert reports them) are the only ones that may raise `user_count`.
          2. `heatmap_cells` — `$inc` for both counters, so two writers can never
             lose an update, and the hexagon centre for the frontend.

        Returns (cells_written, new_pairs, points).
        """
        from pymongo import UpdateOne

        import h3

        if not cells:
            return 0, 0, 0

        now = _utcnow()
        pairs = [(cell, user) for cell, entry in cells.items() for user in entry["users"]]
        new_users: dict[str, int] = defaultdict(int)

        if pairs:
            result = self.cell_users.bulk_write(
                [
                    UpdateOne(
                        {"h3_index": cell, "user_id": user},
                        {
                            "$setOnInsert": {
                                "h3_index": cell,
                                "user_id": user,
                                "createdAt": now,
                            }
                        },
                        upsert=True,
                    )
                    for cell, user in pairs
                ],
                ordered=False,
            )
            # upserted_ids maps the operation index to the inserted _id; only an
            # insert means this runner is new to the cell.
            for index in (result.upserted_ids or {}):
                cell, _user = pairs[index]
                new_users[cell] += 1

        cell_ops = []
        points_total = 0

        for cell, entry in cells.items():
            lat, lng = h3.cell_to_latlng(cell)
            points_total += entry["points"]
            cell_ops.append(
                UpdateOne(
                    {"h3_index": cell},
                    {
                        "$inc": {
                            "point_count": entry["points"],
                            "user_count": new_users.get(cell, 0),
                        },
                        "$set": {
                            "center_lat": lat,
                            "center_lng": lng,
                            "updatedAt": now,
                        },
                        "$setOnInsert": {"createdAt": now},
                    },
                    upsert=True,
                )
            )

        self.cells.bulk_write(cell_ops, ordered=False)
        return len(cell_ops), sum(new_users.values()), points_total


def make_batch_handler(writer: HeatmapWriter, log=print):
    """Returns the `foreachBatch` callable: claim, load tracks, fold into cells."""

    def process_batch(batch_df, batch_id: int) -> None:
        rows = batch_df.dropDuplicates(["activityId"]).collect()

        if not rows:
            return

        claimed = [str(row["activityId"]) for row in rows if writer.claim(str(row["activityId"]))]

        if not claimed:
            log(f"batch {batch_id}: events={len(rows)} all already folded — skipped")
            return

        routes = writer.load_routes(claimed)

        cells: dict[str, dict] = {}
        for doc in routes:
            track = fold_track(doc.get("routeGeoJSON"), writer.resolution)
            if not track:
                continue

            user_id = str(doc.get("userId"))
            for cell, count in track.items():
                entry = cells.get(cell)
                if entry is None:
                    entry = cells[cell] = {"points": 0, "users": set()}
                entry["points"] += count
                entry["users"].add(user_id)

        written, new_pairs, points = writer.apply_cells(cells)

        log(
            f"batch {batch_id}: events={len(rows)} claimed={len(claimed)} "
            f"routes={len(routes)} cells={written} new_pairs={new_pairs} points={points}"
        )

    return process_batch


def main() -> int:
    parser = argparse.ArgumentParser(description="heatmap-events -> incremental H3 cells")
    parser.add_argument("--bootstrap", default=os.environ.get("KAFKA_BROKERS", "localhost:9092"))
    parser.add_argument("--topic", default=DEFAULT_TOPIC)
    parser.add_argument("--checkpoint", default="./checkpoint/heatmap_stream")
    parser.add_argument("--starting-offsets", default="latest", choices=["latest", "earliest"])
    parser.add_argument("--trigger", default="5 seconds", help='micro-batch interval, e.g. "5 seconds"')
    parser.add_argument(
        "--max-offsets-per-trigger",
        type=int,
        default=DEFAULT_MAX_OFFSETS,
        help="cap on messages per micro-batch (bounds latency while many runners submit)",
    )
    parser.add_argument("--resolution", type=int, default=DEFAULT_RESOLUTION)
    parser.add_argument(
        "--db", default=None, help="Mongo database (default: MONGO_DB, else the URI's, else test)"
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="drain everything currently retained and exit (verification mode)",
    )
    args = parser.parse_args()

    load_env()

    try:
        import pymongo  # noqa: F401
    except ModuleNotFoundError:
        print("pymongo is missing. Install it with:\n  python -m pip install pymongo")
        return 1

    try:
        import h3  # noqa: F401
    except ModuleNotFoundError:
        print("h3 is missing. Install it with:\n  python -m pip install h3")
        return 1

    try:
        from pyspark.sql import SparkSession
    except ModuleNotFoundError:
        print("pyspark is missing. Install it with:\n  python -m pip install pyspark")
        return 1

    uri = resolve_mongo_uri()
    database = resolve_database(uri, args.db)
    writer = HeatmapWriter(uri, database, args.resolution)

    print(f"MongoDB database : {writer.db.name}")
    print(f"Kafka bootstrap  : {args.bootstrap}")
    print(f"Topic            : {args.topic}")
    print(f"Checkpoint       : {args.checkpoint}")
    print(f"Starting offsets : {args.starting_offsets}")
    print(f"H3 resolution    : {args.resolution}")
    print(f"Max per trigger  : {args.max_offsets_per_trigger}")

    writer.db.command("ping")
    print(
        f"Collections      : {CELLS}={writer.cells.estimated_document_count()}, "
        f"{CELL_USERS}={writer.cell_users.estimated_document_count()}, "
        f"{PROCESSED}={writer.processed.estimated_document_count()}"
    )

    spark = (
        SparkSession.builder.appName("running-for-earning-heatmap-stream")
        .master(os.environ.get("SPARK_MASTER", "local[2]"))
        .getOrCreate()
    )
    spark.sparkContext.setLogLevel(os.environ.get("SPARK_LOG_LEVEL", "WARN"))
    print(f"Spark            : {spark.version}")

    source = (
        spark.readStream.format("kafka")
        .option("kafka.bootstrap.servers", args.bootstrap)
        .option("subscribe", args.topic)
        .option("startingOffsets", args.starting_offsets)
        .option("failOnDataLoss", "false")
        .option("maxOffsetsPerTrigger", str(args.max_offsets_per_trigger))
        .load()
    )

    stream = (
        approved_events(source)
        .writeStream.foreachBatch(make_batch_handler(writer))
        .option("checkpointLocation", args.checkpoint)
        .outputMode("append")
    )

    if args.once:
        handle = stream.trigger(availableNow=True).start()
        handle.awaitTermination()
        print("RESULT: PASS (drained the available messages)")
        writer.close()
        spark.stop()
        return 0

    handle = stream.trigger(processingTime=args.trigger).start()
    print("Stream running. Ctrl+C to stop.")
    try:
        handle.awaitTermination()
    except KeyboardInterrupt:
        print("\nStopping…")
        handle.stop()
    finally:
        writer.close()
        spark.stop()

    return 0


if __name__ == "__main__":
    sys.exit(main())
