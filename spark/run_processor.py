#!/usr/bin/env python
"""
PySpark Structured Streaming processor for run events.

    # from the repository root (PowerShell)
    spark-submit --packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 ^
        spark/run_processor.py

Reads `run-events`, applies the anti-cheat rules, computes points, and writes the
outcome straight into MongoDB — the Spark equivalent of
`backend/scripts/run-processor.js`, but persisting instead of publishing.

Why `_2.13` / `4.3.0`: the Kafka connector is a separate Maven artifact per
Scala version, and this project runs **Spark 4.3 on Scala 2.13**. The `_2.12`
coordinates (`spark-sql-kafka-0-10_2.12:3.5.0`) belong to Spark 3.x and fail to
load. `--packages` caches the jars under ~/.ivy2.5.2 on the first run.

Writes go through pymongo inside `foreachBatch`, not through the MongoDB Spark
connector, for two reasons that matter here:

  * the ledger is a **hash chain** — each row must commit to that user's previous
    entry, which a plain DataFrame `append` cannot express; and
  * Kafka delivers at least once, so each activity must be **claimed** with a
    conditional `pending -> processing` update before any points are awarded.
    A blind upsert would pay a runner twice for the same run.

The collection is `pointledgers` (Mongoose pluralises the `PointLedger` model);
there is no `point_ledger` collection in this schema.

Stop `backend/scripts/run-processor.js` before starting this: both are readers of
`run-events`, and while the claim keeps the points correct, running both means
nondeterministic routing between the two processors.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_ENV = REPO_ROOT / "backend" / ".env"

GENESIS_HASH = "0" * 64
POINTS_PER_KM = 20
# Sprints (< 1 km) earn a flat award subject to a per-UTC-day cap. Normal runs
# (>= 1 km) stay 20 pts/km with no cap. The type is derived from distance.
SPRINT_MAX_DISTANCE_KM = 1.0
SPRINT_POINTS = 5
SPRINT_DAILY_CAP = 5
# (max distance km, fastest humanly possible average pace min/km). Mirrors
# backend/utils/antiCheat.js PACE_TIERS — keep the two in sync.
PACE_TIERS = (
    (0.2, 1.55),
    (0.4, 1.75),
    (0.8, 2.0),
    (1.5, 2.2),
    (5.0, 2.55),
    (float("inf"), 2.8),
)
MIN_PACE_MIN_PER_KM = 2.8  # sustained-run floor (> 5 km)

# Mongoose pluralises the model names: Activity -> activities,
# PointLedger -> pointledgers, User -> users.
ACTIVITIES = "activities"
POINT_LEDGER = "pointledgers"
USERS = "users"
SPRINT_QUOTAS = "sprint_quotas"

# `durationMinutes` is a double, not an int: the app sends fractional minutes
# (a 75-second run is 1.25 min) so that real short runs are not rounded up into
# an "impossible pace" rejection.
RUN_EVENT_SCHEMA = (
    "activityId string, userId string, distanceKm double, "
    "durationMinutes double, timestamp string"
)

REASON_INVALID = "Invalid data"
REASON_TOO_FAST = "Pace is physically impossible"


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
        # Real environment variables win over the file.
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


def _new_object_id():
    from bson import ObjectId

    return ObjectId()


def _as_object_id(value):
    from bson import ObjectId
    from bson.errors import InvalidId

    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError):
        return None


def _now_ms() -> int:
    return int(time.time() * 1000)


def utc_day_key() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


# ---------------------------------------------------------------------------
# MongoDB side of foreachBatch
# ---------------------------------------------------------------------------
class MongoWriter:
    """Holds one MongoClient for the life of the stream (foreachBatch runs on the driver)."""

    def __init__(self, uri: str, database: str) -> None:
        from pymongo import ASCENDING, MongoClient, DESCENDING

        self._client = MongoClient(uri, appname="running-for-earning-spark-processor")
        self.db = self._client[database]
        self.activities = self.db[ACTIVITIES]
        self.ledger = self.db[POINT_LEDGER]
        self.users = self.db[USERS]
        self.sprint_quotas = self.db[SPRINT_QUOTAS]
        # Idempotent; guarded inserts below rely on this unique index.
        self.sprint_quotas.create_index(
            [("userId", ASCENDING), ("day", ASCENDING)], unique=True
        )
        self._ledger_sort = [("createdAt", DESCENDING), ("_id", DESCENDING)]

    def close(self) -> None:
        self._client.close()

    # -- claim -------------------------------------------------------------
    def claim(self, activity_id):
        """
        Take ownership of a run: `pending -> processing` in one atomic update.

        The state check lives in the *filter*, so of N concurrent deliveries of
        the same event exactly one matches. Returns the pre-claim document, or
        None when someone else already owns it.
        """
        return self.activities.find_one_and_update(
            {"_id": activity_id, "status": "pending"},
            {"$set": {"status": "processing"}},
        )

    # -- sprint quota ------------------------------------------------------
    def reserve_sprint_slot(self, user_id, day: str) -> bool:
        """
        Atomically claim one of the runner's SPRINT_DAILY_CAP sprint awards for
        the UTC day. Mirrors reserveSprintSlot() in backend/utils/runProcessing.js.
        """
        from pymongo import ReturnDocument
        from pymongo.errors import DuplicateKeyError

        try:
            self.sprint_quotas.update_one(
                {"userId": user_id, "day": day},
                {"$setOnInsert": {"count": 0}},
                upsert=True,
            )
        except DuplicateKeyError:
            # Concurrent first insert of the day — the row exists now.
            pass

        reserved = self.sprint_quotas.find_one_and_update(
            {"userId": user_id, "day": day, "count": {"$lt": SPRINT_DAILY_CAP}},
            {"$inc": {"count": 1}},
            return_document=ReturnDocument.AFTER,
        )
        return reserved is not None

    def release_sprint_slot(self, user_id, day: str) -> None:
        self.sprint_quotas.update_one(
            {"userId": user_id, "day": day, "count": {"$gt": 0}},
            {"$inc": {"count": -1}},
        )

    # -- ledger ------------------------------------------------------------
    def append_ledger_entry(self, user_id, delta: int, reason: str, created_at_ms: int) -> str:
        """
        Append a hash-chained ledger row, byte-for-byte compatible with
        backend/utils/hashChain.js:

            currentHash = sha256({userId, delta, reason, prevHash, timestamp})
            timestamp   = createdAt in epoch milliseconds (an integer)
            keys        = sorted, JSON-encoded with no spaces

        Reimplemented in Python because verifyLedgerChain() re-derives every hash
        from the stored document — an entry written without the chain would show
        up in the admin ledger view as tampering.
        """
        latest = self.ledger.find_one({"userId": user_id}, sort=self._ledger_sort)
        prev_hash = (latest or {}).get("currentHash") or GENESIS_HASH

        block = {
            "userId": str(user_id),
            "delta": int(delta),
            "reason": reason,
            "prevHash": prev_hash,
            "timestamp": int(created_at_ms),
        }
        current_hash = hashlib.sha256(
            json.dumps(block, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()

        created_at = datetime.fromtimestamp(created_at_ms / 1000, tz=timezone.utc).replace(tzinfo=None)
        self.ledger.insert_one(
            {
                "_id": _new_object_id(),
                "userId": user_id,
                "delta": int(delta),
                "reason": reason,
                "prevHash": prev_hash,
                "currentHash": current_hash,
                "nonce": 0,
                "createdAt": created_at,
                "updatedAt": created_at,
            }
        )
        return current_hash

    # -- stats -------------------------------------------------------------
    def add_stats(self, user_id, distance_km: float, duration_minutes: float) -> None:
        """Mirror what the Node processor does, so dashboards stay in sync with the ledger."""
        self.users.update_one(
            {"_id": user_id},
            {
                "$inc": {
                    "stats.totalRuns": 1,
                    "stats.totalDistanceKm": float(distance_km),
                    "stats.totalTimeMinutes": float(duration_minutes),
                }
            },
        )

    # -- final state -------------------------------------------------------
    def settle(
        self,
        activity_id,
        status: str,
        earned_points: int,
        reason: str | None,
        cap_reached: bool = False,
    ) -> None:
        self.activities.update_one(
            {"_id": activity_id},
            {
                "$set": {
                    "status": status,
                    "earnedPoints": int(earned_points),
                    "processedAt": datetime.now(timezone.utc).replace(tzinfo=None),
                    "rejectionReason": reason,
                    "sprintCapReached": bool(cap_reached),
                }
            },
        )

    def fail(self, activity_id, message: str) -> None:
        """Close a row we could not process, instead of leaving it stuck in `processing`."""
        self.activities.update_one(
            {"_id": activity_id},
            {
                "$set": {
                    "status": "failed",
                    "processedAt": datetime.now(timezone.utc).replace(tzinfo=None),
                    "rejectionReason": message[:400],
                }
            },
        )


def build_verdict_frame(source):
    """
    Parse the Kafka payload and derive the verdict as Spark SQL expressions.

    Kept as DataFrame columns rather than a Python loop so the rules run in the
    engine and appear in the streaming query plan.
    """
    from pyspark.sql import functions as F

    parsed = (
        source.select(F.from_json(F.col("value").cast("string"), RUN_EVENT_SCHEMA).alias("event"))
        .select("event.*")
        # A message without ids can never be matched to a stored run.
        .filter(F.col("activityId").isNotNull() & F.col("userId").isNotNull())
    )

    # Division by zero would raise DIVIDE_BY_ZERO under Spark 4's default ANSI
    # mode, so the guard comes first: CASE branches are only evaluated for rows
    # that match their condition.
    with_pace = parsed.withColumn(
        "pace",
        F.when(
            (F.col("distanceKm") > 0) & (F.col("durationMinutes") > 0),
            F.col("durationMinutes") / F.col("distanceKm"),
        ),
    )

    # Distance-tiered pace floor: sprints may legitimately average faster than
    # the sustained-run floor of 2.8 min/km. Mirrors antiCheat.js PACE_TIERS.
    min_pace = F.lit(MIN_PACE_MIN_PER_KM)
    for max_km, floor in reversed(PACE_TIERS[:-1]):
        min_pace = F.when(F.col("distanceKm") <= F.lit(max_km), F.lit(floor)).otherwise(min_pace)

    with_reason = with_pace.withColumn(
        "rejectionReason",
        F.when(
            F.col("distanceKm").isNull()
            | F.col("durationMinutes").isNull()
            | (F.col("distanceKm") <= 0)
            | (F.col("durationMinutes") <= 0),
            F.lit(REASON_INVALID),
        ).when(F.col("pace") < (min_pace - F.lit(1e-9)), F.lit(REASON_TOO_FAST)),
    )

    return (
        with_reason.withColumn(
            "verdict",
            F.when(F.col("rejectionReason").isNull(), F.lit("approved")).otherwise(F.lit("rejected")),
        )
        .withColumn(
            "status",
            F.when(F.col("verdict") == F.lit("approved"), F.lit("completed")).otherwise(F.lit("rejected")),
        )
        .withColumn(
            "earnedPoints",
            F.when(
                F.col("verdict") == F.lit("approved"),
                F.when(
                    F.col("distanceKm") < F.lit(SPRINT_MAX_DISTANCE_KM),
                    F.lit(SPRINT_POINTS),
                ).otherwise(F.floor(F.col("distanceKm") * F.lit(POINTS_PER_KM))),
            )
            .otherwise(F.lit(0))
            .cast("int"),
        )
    )


def make_batch_handler(writer: MongoWriter, log=print):
    """Returns the `foreachBatch` callable: one claim per activity, then persist."""

    def process_batch(batch_df, batch_id: int) -> None:
        rows = batch_df.collect()

        if not rows:
            return

        approved = 0
        rejected = 0
        skipped = 0
        failed = 0
        capped = 0

        for row in rows:
            activity_id = _as_object_id(row["activityId"])
            user_id = _as_object_id(row["userId"])
            quota_day = None
            quota_reserved = False

            if activity_id is None or user_id is None:
                skipped += 1
                log(f"batch {batch_id}: skipping malformed ids {row['activityId']}/{row['userId']}")
                continue

            try:
                claimed = writer.claim(activity_id)

                if claimed is None:
                    # Redelivery, or a run another processor already settled.
                    skipped += 1
                    continue

                if row["status"] == "rejected":
                    writer.settle(activity_id, "rejected", 0, row["rejectionReason"])
                    rejected += 1
                    log(f"batch {batch_id}: run {activity_id} rejected ({row['rejectionReason']})")
                    continue

                distance_km = float(claimed.get("distanceKm") or 0)
                is_sprint = distance_km < SPRINT_MAX_DISTANCE_KM
                points = int(row["earnedPoints"])

                if is_sprint:
                    # Flat award, capped per UTC day; mirrors applyRunVerdict().
                    points = SPRINT_POINTS
                    quota_day = utc_day_key()
                    quota_reserved = writer.reserve_sprint_slot(user_id, quota_day)

                    if not quota_reserved:
                        writer.add_stats(
                            user_id, claimed["distanceKm"], claimed["durationMinutes"]
                        )
                        writer.settle(activity_id, "completed", 0, None, cap_reached=True)
                        capped += 1
                        log(
                            f"batch {batch_id}: sprint {activity_id} capped "
                            f"(daily cap reached, +0 points)"
                        )
                        continue

                # Order matters: the ledger row is the authoritative record of
                # points, so it is written before the activity is marked done.
                writer.append_ledger_entry(user_id, points, "run_earned", _now_ms())
                writer.add_stats(user_id, claimed["distanceKm"], claimed["durationMinutes"])
                writer.settle(activity_id, "completed", points, None)
                approved += 1
                log(
                    f"batch {batch_id}: run {activity_id} completed "
                    f"(+{points} points)"
                )

            except Exception as exc:  # noqa: BLE001 - one bad row must not kill the stream
                if quota_reserved and quota_day:
                    try:
                        writer.release_sprint_slot(user_id, quota_day)
                    except Exception:  # noqa: BLE001
                        pass
                failed += 1
                log(f"batch {batch_id}: run {activity_id} failed: {type(exc).__name__}: {exc}")
                try:
                    writer.fail(activity_id, f"{type(exc).__name__}: {exc}")
                except Exception:  # noqa: BLE001
                    pass

        log(
            f"batch {batch_id}: rows={len(rows)} approved={approved} "
            f"rejected={rejected} skipped={skipped} capped={capped} failed={failed}"
        )

    return process_batch


def main() -> int:
    parser = argparse.ArgumentParser(description="run-events -> MongoDB via Structured Streaming")
    parser.add_argument("--bootstrap", default=os.environ.get("KAFKA_BROKERS", "localhost:9092"))
    parser.add_argument("--topic", default="run-events")
    parser.add_argument("--checkpoint", default="./checkpoint/run_processor")
    parser.add_argument("--starting-offsets", default="latest", choices=["latest", "earliest"])
    parser.add_argument("--trigger", default="5 seconds", help='micro-batch interval, e.g. "5 seconds"')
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
        from pymongo import MongoClient
    except ModuleNotFoundError:
        print("pymongo is missing. Install it with:\n  python -m pip install pymongo")
        return 1

    try:
        from pyspark.sql import SparkSession
    except ModuleNotFoundError:
        print("pyspark is missing. Install it with:\n  python -m pip install pyspark")
        return 1

    uri = resolve_mongo_uri()
    writer = MongoWriter(uri, resolve_database(uri, args.db))

    print(f"MongoDB database : {writer.db.name}")
    print(f"Kafka bootstrap  : {args.bootstrap}")
    print(f"Topic            : {args.topic}")
    print(f"Checkpoint       : {args.checkpoint}")
    print(f"Starting offsets : {args.starting_offsets}")

    writer.db.command("ping")
    print(
        f"Collections      : {ACTIVITIES}={writer.activities.estimated_document_count()}, "
        f"{POINT_LEDGER}={writer.ledger.estimated_document_count()}, "
        f"{USERS}={writer.users.estimated_document_count()}"
    )

    spark = (
        SparkSession.builder.appName("running-for-earning-run-processor")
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
        .load()
    )

    stream = (
        build_verdict_frame(source)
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
