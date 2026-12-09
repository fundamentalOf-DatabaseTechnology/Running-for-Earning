#!/usr/bin/env bash
# KAN-12 (Phase 2): make the Confluent Amazon S3 sink plugin available to the
# kafka-connect container.
#
# DEVIATION (BA-documented fallback, recorded in .agents/work/KAN-12/handoff.md):
# the debezium/connect:2.7.3.Final image does NOT ship
# io.confluent.connect.s3.S3SinkConnector (pre-checked via /connector-plugins).
# Instead of changing the base image, the plugin is materialized locally into
# analytics/connect/plugins/s3-sink (gitignored — no jars in the repo) and
# mounted into kafka-connect as /kafka/plugins/zz-s3-sink (see the volume in
# analytics/docker-compose.yml). An empty/missing dir is harmless — the sink
# plugin is simply not available and register-s3-sink.sh fails fast.
#
# Two paths, tried in order:
#   1. Confluent Hub package zip (primary; needs access to the Hub CDN).
#   2. Fallback: resolve the plugin + its runtime dependencies from Confluent's
#      public Maven repo (packages.confluent.io) with a dockerized Maven
#      (docker run maven:...). Jars already provided by the Kafka Connect
#      worker (kafka-clients, slf4j, schema-registry/avro client stack) are
#      pruned to avoid classpath shadowing.
#
# Idempotent: skips when the plugin jar is already present.
# Override the pinned version with S3_SINK_PLUGIN_VERSION=<ver>.
set -euo pipefail

VERSION="${S3_SINK_PLUGIN_VERSION:-10.0.19}"
PKG="confluentinc-kafka-connect-s3-${VERSION}"
HUB_URL="https://d2p6pa21dvn84t.cloudfront.net/hub/confluentinc-kafka-connect-s3/versions/${VERSION}/${PKG}.zip"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEST="$ROOT/analytics/connect/plugins/s3-sink"

if ls "$DEST"/kafka-connect-s3-*.jar >/dev/null 2>&1; then
  echo "S3 sink plugin already present in $DEST — nothing to do."
  exit 0
fi

mkdir -p "$DEST"
TMP="$(mktemp -t s3sink.XXXXXX)"
WORK=""
trap 'rm -rf "$TMP" "$WORK"' EXIT

download_hub_zip() {
  # NOTE: called from an `if !` context, so `set -e` is suspended inside —
  # every failing step needs an explicit `|| return 1`.
  echo "Downloading ${PKG}.zip from Confluent Hub ..."
  curl -fsSL --retry 2 --max-time 300 -o "$TMP" "$HUB_URL" || return 1
  unzip -q -o "$TMP" -d "$DEST" || return 1
  # The zip may unpack with or without a top-level directory — flatten it.
  local top
  top="$(find "$DEST" -mindepth 1 -maxdepth 1 -type d | head -1 || true)"
  if [ -n "$top" ] && [ "$(ls -A "$DEST" | wc -l | tr -d ' ')" = "1" ]; then
    (shopt -s dotglob; mv "$top"/* "$DEST"/; rmdir "$top")
  fi
}

# Fallback: dockerized Maven resolution from packages.confluent.io (public
# Maven repo of Confluent — reachable where the Hub CDN/WAF is not).
# Jars the Kafka Connect worker already provides are pruned after the copy.
maven_fallback() {
  WORK="$(mktemp -d -t s3sinkmvn.XXXXXX)"
  trap 'rm -rf "$TMP" "$WORK"' EXIT
  cat > "$WORK/pom.xml" <<XML
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>local</groupId><artifactId>s3-sink-assembly</artifactId><version>1.0</version>
  <repositories>
    <repository><id>confluent</id><url>https://packages.confluent.io/maven/</url></repository>
  </repositories>
  <dependencies>
    <dependency>
      <groupId>io.confluent</groupId>
      <artifactId>kafka-connect-s3</artifactId>
      <version>${VERSION}</version>
    </dependency>
  </dependencies>
</project>
XML
  echo "Confluent Hub unreachable — assembling ${PKG} from packages.confluent.io via dockerized Maven ..."
  docker run --rm -v "$WORK":/work -w /work \
    maven:3.9-eclipse-temurin-17 \
    mvn -q org.apache.maven.plugins:maven-dependency-plugin:3.6.1:copy-dependencies \
    -DincludeScope=runtime -DoutputDirectory=/work/libs
  # Prune jars provided by the worker itself (child-first plugin loading would
  # otherwise shadow them with mismatched versions).
  (cd "$WORK/libs" && rm -f kafka-clients-*.jar slf4j-*.jar \
      kafka-avro-serializer-*.jar kafka-schema-registry-client-*.jar \
      kafka-schema-serializer-*.jar kafka-schema-converter-*.jar \
      kafka-connect-avro-data-*.jar)
  cp "$WORK"/libs/*.jar "$DEST"/
}

if ! download_hub_zip; then
  maven_fallback
fi

ls "$DEST"/*.jar | sed 's/^/installed: /'
echo
echo "Next: recreate kafka-connect so the plugin is picked up:"
echo "  docker compose --env-file analytics/.env -f analytics/docker-compose.yml \\"
echo "    --profile analytics up -d --force-recreate kafka-connect"
