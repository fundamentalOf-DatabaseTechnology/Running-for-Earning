# Big Data Pipeline Plan - Running for Earning Analytics

Goal: Build an offline analytics layer for the Running-for-Earning reward app that streams changes from PostgreSQL through a CDC pipeline into a lakehouse, and exposes aggregated insights on a BI dashboard.

Target Architecture:
PostgreSQL -> Debezium -> Kafka -> Kafka Connect S3 Sink -> MinIO (Bronze) -> PySpark (Silver/Gold Iceberg) -> Dremio -> Apache Superset

Phase 2 (MinIO + Iceberg):

Add MinIO to the pipeline compose file.

Create buckets: lake-bronze, lake-silver, lake-gold, spark-checkpoints.

Configure PySpark to write Apache Iceberg tables to MinIO.

Phase 3 (Silver Tables):

PySpark reads from Kafka (or Bronze), flattens the Debezium envelope, and upserts into Iceberg silver.runs.

Handle CDC deletes.

Phase 4 (Gold Aggregates):

Create gold.daily_points and gold.top_users tables from silver.runs.

Next Phases (Future): Dremio (SQL query engine) and Superset (BI dashboards).
