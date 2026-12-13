#!/usr/bin/env python
"""
Smoke test: can PySpark read this project's Kafka topics?

    # the connector is not bundled with pyspark, so Spark has to resolve it
    set PYSPARK_SUBMIT_ARGS=--packages org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0 pyspark-shell
    python scripts/kafka-smoke-test.py

    python scripts/kafka-smoke-test.py --topic run-events --bootstrap localhost:9092

Reads every retained message with Structured Streaming (`trigger(availableNow)`,
the batch-like trigger that finishes instead of running forever), decodes the JSON
payloads with an explicit schema, and prints a per-partition offset report plus
the aggregate. Exits 1 on any failure so it can gate a pipeline change.

Why the connector is not installed: `spark-sql-kafka-0-10` is a separate Maven
artifact per Spark/Scala version. `--packages` caches it under ~/.ivy2.5.2 on the
first run, so later runs work offline. Without it Spark raises
KAFKA_DATA_SOURCE_NOT_ENABLED — this script detects that and prints the fix.
"""
import argparse
import os
import sys

KAFKA_PACKAGE = "org.apache.spark:spark-sql-kafka-0-10_2.13:4.3.0"

# Matches the payload POST /api/activities publishes to `run-events`.
RUN_EVENT_SCHEMA = (
    "activityId string, userId string, distanceKm double, "
    "durationMinutes int, earnedPoints int"
)


def main() -> int:
    parser = argparse.ArgumentParser(description="PySpark -> Kafka smoke test")
    parser.add_argument("--bootstrap", default=os.environ.get("KAFKA_BOOTSTRAP", "localhost:9092"))
    parser.add_argument("--topic", default=os.environ.get("KAFKA_TOPIC", "run-events"))
    args = parser.parse_args()

    from pyspark.sql import SparkSession
    from pyspark.sql import functions as F

    spark = SparkSession.builder.appName("kafka-smoke-test").master("local[2]").getOrCreate()
    spark.sparkContext.setLogLevel("ERROR")

    print(f"spark {spark.version}  bootstrap={args.bootstrap}  topic={args.topic}")

    try:
        source = (
            spark.readStream.format("kafka")
            .option("kafka.bootstrap.servers", args.bootstrap)
            .option("subscribe", args.topic)
            .option("startingOffsets", "earliest")
            .option("failOnDataLoss", "false")
            .load()
        )
        raw = source.select("partition", "offset", F.col("value").cast("string").alias("json"))
        query = (
            raw.writeStream.format("memory")
            .queryName("raw_messages")
            .outputMode("append")
            .trigger(availableNow=True)
            .start()
        )
        query.awaitTermination()

        rows = spark.sql("SELECT * FROM raw_messages ORDER BY partition, offset").collect()
        if not rows:
            print(f"\nNo messages retained in '{args.topic}'.")
            print("Produce one with:")
            print('  echo \'{"activityId":"a1","userId":"u1","distanceKm":5.0,'
                  '"durationMinutes":28,"earnedPoints":100}\' | docker exec -i rfe-kafka '
                  "/opt/kafka/bin/kafka-console-producer.sh "
                  f"--bootstrap-server localhost:9092 --topic {args.topic}")
            return 0

        print(f"\n{len(rows)} message(s) read:")
        for row in rows:
            print(f"  p{row.partition} o{row.offset:<4} {(row.json or '')[:96]}")

        # Decode as run events when the topic carries them; skip otherwise so the
        # same script works for notification-events too.
        if args.topic == "run-events":
            decoded = spark.sql(
                f"SELECT from_json(json, '{RUN_EVENT_SCHEMA}') AS d FROM raw_messages"
            ).select("d.*")
            agg = decoded.agg(
                F.count("*").alias("runs"),
                F.sum("distanceKm").alias("km"),
                F.sum("earnedPoints").alias("points"),
            ).collect()[0]
            bad = decoded.filter(F.col("activityId").isNull()).count()
            print(
                f"\ndecoded: runs={agg.runs} distance={(agg.km or 0):.1f}km "
                f"points={agg.points or 0} unparseable={bad}"
            )
            if bad:
                print("  ! some rows did not match the schema — check for a UTF-8 BOM "
                      "on the producer side")
                return 1

        print("\nRESULT: PASS")
        return 0

    except Exception as exc:  # noqa: BLE001 - report anything and exit non-zero
        text = str(exc)
        print(f"\nRESULT: FAIL\n{type(exc).__name__}: {text[:600]}")
        if "KAFKA_DATA_SOURCE_NOT_ENABLED" in text:
            print(
                "\nThe Kafka connector is missing. Run it through Spark's submit args:\n"
                f"  set PYSPARK_SUBMIT_ARGS=--packages {KAFKA_PACKAGE} pyspark-shell\n"
                "  python scripts/kafka-smoke-test.py"
            )
        return 1
    finally:
        spark.stop()


if __name__ == "__main__":
    sys.exit(main())
