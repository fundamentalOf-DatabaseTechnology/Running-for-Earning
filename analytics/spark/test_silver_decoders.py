# ============================================================================
# KAN-13: offline unit test for the silver_stream decoding/flatten logic.
#
# Runs with plain spark-submit (no MinIO/Iceberg/JDBC needed):
#
#   docker compose --env-file analytics/.env -f analytics/docker-compose.yml \
#     --profile analytics exec spark /opt/spark/bin/spark-submit \
#     --master local[1] --driver-memory 512m /opt/spark/jobs/test_silver_decoders.py
#
# The fixtures mirror the ACTUAL wire format observed in bronze/Kafka
# (bare Debezium envelope; TIMESTAMPTZ -> ISO string, DATE -> int days,
# NUMERIC -> io.debezium.data.VariableScaleDecimal {scale, base64 value}),
# so a pass here proves the users-table decode path (the path with no live
# bronze objects yet) before QA runs the end-to-end CRUD check.
#
# Exits non-zero on the first failed assertion.
# ============================================================================
import json
import os

from pyspark.sql import SparkSession

import silver_stream as ss


def rows_to_dicts(df):
    return [r.asDict(recursive=True) for r in df.orderBy("id", "op").collect()]


def main():
    # Python workers must be able to import silver_stream (the UDF is
    # cloudpickled by module reference when this test imports the job).
    os.environ.setdefault("PYTHONPATH", "/opt/spark/jobs")
    spark = (
        SparkSession.builder.master("local[1]")
        .appName("kan13-decoder-test")
        .config("spark.executorEnv.PYTHONPATH", "/opt/spark/jobs")
        .getOrCreate()
    )
    spark.sparkContext.setLogLevel("ERROR")

    failures = []

    def check(name, actual, expected):
        ok = actual == expected
        print(f"{'PASS' if ok else 'FAIL'} {name}: {actual!r}" + ("" if ok else f" != {expected!r}"))
        if not ok:
            failures.append(name)

    # --- 1. VariableScaleDecimal decoder (pure function) --------------------
    d = ss.decode_variable_scale_decimal
    check("vsdecimal 72 scale 0", float(d({"scale": 0, "value": "SA=="})), 72.0)
    check("vsdecimal 178", float(d({"scale": 0, "value": "ALI="})), 178.0)
    check("vsdecimal 34", float(d({"scale": 0, "value": "Ig=="})), 34.0)
    check("vsdecimal 40.25", float(d({"scale": 2, "value": "D7k="})), 40.25)
    check("vsdecimal -7.5", float(d({"scale": 1, "value": "tQ=="})), -7.5)  # -75 unscaled, signed byte
    check("vsdecimal None", d(None), None)
    check("vsdecimal null value", d({"scale": 0, "value": None}), None)

    # --- 2. flatten() over a synthetic users micro-batch --------------------
    users_cols = ss.TABLES["users"]["columns"]
    # weight 72.5 -> unscaled 725 (0x2D5) scale 1; height 178.0 scale 0;
    # date_of_birth 6829 days after epoch = 1988-09-08; real snapshot shape.
    line_c = json.dumps({
        "before": None,
        "after": {
            "id": 9001, "display_name": "kan13_ut", "gender": "other",
            "date_of_birth": 6829,
            "weight_kg": {"scale": 1, "value": "AtU="},
            "height_cm": {"scale": 0, "value": "ALI="},
            "weekly_goal_km": {"scale": 2, "value": "D7k="},
            "is_onboarded": True,
            "created_at": "2026-12-09T23:16:15.811900Z",
            "email": "kan13_ut@example.invalid", "password_hash": None,
        },
        "source": {"ts_ms": 1000, "lsn": 100, "snapshot": "false"},
        "op": "c", "ts_ms": 1001,
    })
    # later UPDATE (higher ts_ms/lsn) for the same PK, in a "newer" file
    line_u = json.dumps({
        "before": {"id": 9001},
        "after": {
            "id": 9001, "display_name": "kan13_ut2", "gender": None,
            "date_of_birth": 6829,
            "weight_kg": {"scale": 1, "value": "Arw="},  # 700 -> 70.0
            "height_cm": {"scale": 0, "value": "ALI="},
            "weekly_goal_km": None,
            "is_onboarded": False,
            "created_at": "2026-12-09T23:20:00.000000Z",
            "email": "kan13_ut2@example.invalid", "password_hash": None,
        },
        "source": {"ts_ms": 2000, "lsn": 200, "snapshot": "false"},
        "op": "u", "ts_ms": 2001,
    })
    # STALE update (lower ts_ms/lsn) arriving after the newer one — must lose
    line_stale = json.dumps({
        "before": {"id": 9001},
        "after": {
            "id": 9001, "display_name": "kan13_STALE", "gender": None,
            "date_of_birth": None, "weight_kg": None, "height_cm": None,
            "weekly_goal_km": None, "is_onboarded": False,
            "created_at": "2026-12-09T23:00:00.000000Z",
            "email": "stale@example.invalid", "password_hash": None,
        },
        "source": {"ts_ms": 500, "lsn": 50, "snapshot": "false"},
        "op": "u", "ts_ms": 501,
    })
    # DELETE envelope (op=d, only before image populated)
    line_d = json.dumps({
        "before": {"id": 9001}, "after": None,
        "source": {"ts_ms": 3000, "lsn": 300, "snapshot": "false"},
        "op": "d", "ts_ms": 3001,
    })
    # null-value tombstone that reached bronze despite the sink filter — skip
    null_tombstone = "null"

    schema = ss.envelope_schema(users_cols)

    # Scenario A: c + newer u + stale u -> dedupe keeps ONLY the newest event
    df_a = spark.read.schema(schema).json(
        spark.sparkContext.parallelize([line_c, line_u, line_stale])
    )
    rows_a = ss.flatten(df_a, "users").collect()
    check("dedupe keeps newest row only", len(rows_a), 1)
    u = rows_a[0].asDict()
    check("stale event loses (op)", u["op"], "u")
    check("latest value wins (display_name)", u["display_name"], "kan13_ut2")
    check("vsdecimal decoded 70.0", float(u["weight_kg"]), 70.0)
    check("vsdecimal decoded 178.0", float(u["height_cm"]), 178.0)
    check("null vsdecimal stays None", u["weekly_goal_km"], None)
    check("date from epoch days", str(u["date_of_birth"]), "1988-09-12")  # 6829 days after 1970-01-01
    check("timestamptz parsed", str(u["created_at"]), "2026-12-09 23:20:00")
    check("audit ts_ms", u["_source_ts_ms"], 2000)
    check("audit lsn", u["_source_lsn"], 200)

    # Scenario B: same batch plus a DELETE -> the delete is the newest event
    df_b = spark.read.schema(schema).json(
        spark.sparkContext.parallelize([line_c, line_u, line_stale, line_d, null_tombstone])
    )
    rows_b = ss.flatten(df_b, "users").collect()
    check("dedupe keeps newest row only (delete wins)", len(rows_b), 1)
    d_row = rows_b[0].asDict()
    check("delete op", d_row["op"], "d")
    check("delete pk from before image", d_row["id"], 9001)
    check("delete keeps audit columns", (d_row["_source_ts_ms"], d_row["_source_lsn"]), (3000, 300))

    spark.stop()
    if failures:
        print(f"\nFAILED: {len(failures)} check(s): {failures}")
        raise SystemExit(1)
    print("\nAll checks passed.")


if __name__ == "__main__":
    main()
