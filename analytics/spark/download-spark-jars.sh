#!/usr/bin/env bash
# KAN-13 (Phase 3): fetch the pinned Iceberg/S3A/JDBC jars for the Spark
# silver streaming job into analytics/spark/jars/ (gitignored - no jars in
# the repo), following the KAN-12 download-s3-sink-plugin.sh pattern.
#
# The jars are mounted read-only into the spark container at
# /opt/spark/extra-jars (see the spark service in analytics/docker-compose.yml)
# and passed to spark-submit via --jars. The spark container fails fast on
# submit if the jars are missing; run this script first.
#
# Pinned versions (see .agents/work/KAN-13/handoff.md):
#   - org.apache.iceberg:iceberg-spark-runtime-3.5_2.12:1.5.2   (Iceberg 1.5.x line)
#   - org.apache.hadoop:hadoop-aws:3.3.4                        (matches the Hadoop 3.3.4
#     client bundled in apache/spark:3.5.1 - a mismatch is the classic s3a
#     NoSuchMethodError)
#   - com.amazonaws:aws-java-sdk-bundle:1.12.262                (matching SDK bundle)
#   - org.postgresql:postgresql:42.7.3                          (JDBC Iceberg catalog)
#
# Idempotent: skips jars already present. Override any version with the
# ICEBERG_VERSION / HADOOP_AWS_VERSION / AWS_SDK_VERSION / PG_JDBC_VERSION
# environment variables.
set -euo pipefail

ICEBERG_VERSION="${ICEBERG_VERSION:-1.5.2}"
HADOOP_AWS_VERSION="${HADOOP_AWS_VERSION:-3.3.4}"
AWS_SDK_VERSION="${AWS_SDK_VERSION:-1.12.262}"
PG_JDBC_VERSION="${PG_JDBC_VERSION:-42.7.3}"

MAVEN="https://repo1.maven.org/maven2"

# Maven Central path -> target jar file name
JARS=(
  "org/apache/iceberg/iceberg-spark-runtime-3.5_2.12/${ICEBERG_VERSION}/iceberg-spark-runtime-3.5_2.12-${ICEBERG_VERSION}.jar"
  "org/apache/hadoop/hadoop-aws/${HADOOP_AWS_VERSION}/hadoop-aws-${HADOOP_AWS_VERSION}.jar"
  "com/amazonaws/aws-java-sdk-bundle/${AWS_SDK_VERSION}/aws-java-sdk-bundle-${AWS_SDK_VERSION}.jar"
  "org/postgresql/postgresql/${PG_JDBC_VERSION}/postgresql-${PG_JDBC_VERSION}.jar"
)

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEST="$ROOT/analytics/spark/jars"
mkdir -p "$DEST"

for path in "${JARS[@]}"; do
  name="$(basename "$path")"
  target="$DEST/$name"
  if [ -s "$target" ]; then
    echo "already present: $name"
    continue
  fi
  echo "downloading $name ..."
  # -f: fail on 404; --retry for flaky links. The SDK bundle is ~290 MB -
  # this step needs network headroom the first time.
  curl -fsSL --retry 3 --retry-delay 2 --max-time 600 -o "$target" "$MAVEN/$path"
  # A truncated jar fails later at class-load time; verify the zip magic now.
  if ! head -c 2 "$target" | grep -q "PK"; then
    echo "ERROR: $name is not a valid jar (bad magic) - delete and re-run" >&2
    exit 1
  fi
done

echo
echo "Jars in $DEST:"
ls -lh "$DEST"/*.jar | awk '{print "  " $NF " (" $5 ")"}'
echo
echo "Next: (re)create the spark container:"
echo "  docker compose --env-file analytics/.env -f analytics/docker-compose.yml \\"
echo "    --profile analytics up -d --force-recreate spark"
