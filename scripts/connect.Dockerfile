# syntax=docker/dockerfile:1.7
# Kafka Connect worker for the pipeline: Debezium 3.0 (Postgres CDC source) + Aiven S3 sink (bronze).
# Built by the `debezium` service in docker-compose.pipeline.yml (build context: ./scripts), so the source
# and the sink share ONE Connect JVM instead of running a second worker.
#
# Base: quay.io/debezium/connect:3.0 pinned by digest to the image the worker already ran, so rebuilding
# never silently changes the Debezium version under the stored connector offsets.
#
# Sink: Aiven "S3 sink connector for Apache Kafka" (Apache-2.0), from
# https://github.com/Aiven-Open/cloud-storage-connectors-for-apache-kafka, release v3.4.5 (2026-12-03).
# The release asset's sha256 (published on the GitHub release) is verified by ADD --checksum.
FROM quay.io/debezium/connect@sha256:5547ddf063d6c20c56b56d660eb6bc449b180e6a70b2d69fc981629672b1f213

ARG AIVEN_S3_VERSION=3.4.5
ARG AIVEN_S3_SHA256=a72bbec13a7c2f26b25c3d36241ca11f99b61e06c0f9b789828f3e05422b6201

USER root
ADD --checksum=sha256:${AIVEN_S3_SHA256} \
    https://github.com/Aiven-Open/cloud-storage-connectors-for-apache-kafka/releases/download/v${AIVEN_S3_VERSION}/s3-sink-connector-for-apache-kafka-${AIVEN_S3_VERSION}.tar \
    /tmp/aiven-s3-sink.tar
# plugin.path is /kafka/connect: each subdirectory is one isolated plugin.
RUN mkdir -p /kafka/connect/aiven-s3-sink \
 && tar -xf /tmp/aiven-s3-sink.tar -C /kafka/connect/aiven-s3-sink --strip-components=1 \
 && rm /tmp/aiven-s3-sink.tar \
 && chown -R kafka:kafka /kafka/connect/aiven-s3-sink
USER kafka
