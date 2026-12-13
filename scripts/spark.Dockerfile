# syntax=docker/dockerfile:1.7
# PySpark runtime for the lakehouse jobs (scripts/pipeline.py, scripts/gold_aggregates.py).
# Built by the `spark` service in docker-compose.pipeline.yml (build context: ./scripts).
#
# Everything the jobs need is baked into /opt/spark/jars, so nothing is downloaded at start-up.
# Versions must stay aligned:
#   Spark 3.5.10 / Scala 2.12 / Hadoop 3.3.4 (bundled hadoop-client-api)
#   iceberg-spark-runtime-3.5_2.12  -> Iceberg for Spark 3.5 / Scala 2.12
#   hadoop-aws 3.3.4                -> must equal the bundled Hadoop version
#   aws-java-sdk-bundle 1.12.262    -> the SDK hadoop-aws 3.3.4 is built against (hadoop-project pom)
#   spark-sql-kafka-0-10_2.12 3.5.10 + its runtime deps (kafka-clients 3.4.1, commons-pool2 2.11.1)
#   postgresql JDBC                 -> Iceberg JdbcCatalog backend (catalog-db)
FROM apache/spark:3.5.10-scala2.12-java17-python3-ubuntu

ARG SPARK_VERSION=3.5.10
ARG SCALA_BINARY=2.12
ARG ICEBERG_VERSION=1.12.0
ARG HADOOP_AWS_VERSION=3.3.4
ARG AWS_SDK_BUNDLE_VERSION=1.12.262
ARG KAFKA_CLIENTS_VERSION=3.4.1
ARG COMMONS_POOL2_VERSION=2.11.1
ARG POSTGRES_JDBC_VERSION=42.7.15
ARG MAVEN=https://repo1.maven.org/maven2

ADD --chmod=644 ${MAVEN}/org/apache/iceberg/iceberg-spark-runtime-3.5_${SCALA_BINARY}/${ICEBERG_VERSION}/iceberg-spark-runtime-3.5_${SCALA_BINARY}-${ICEBERG_VERSION}.jar /opt/spark/jars/
ADD --chmod=644 ${MAVEN}/org/apache/hadoop/hadoop-aws/${HADOOP_AWS_VERSION}/hadoop-aws-${HADOOP_AWS_VERSION}.jar /opt/spark/jars/
ADD --chmod=644 ${MAVEN}/com/amazonaws/aws-java-sdk-bundle/${AWS_SDK_BUNDLE_VERSION}/aws-java-sdk-bundle-${AWS_SDK_BUNDLE_VERSION}.jar /opt/spark/jars/
ADD --chmod=644 ${MAVEN}/org/apache/spark/spark-sql-kafka-0-10_${SCALA_BINARY}/${SPARK_VERSION}/spark-sql-kafka-0-10_${SCALA_BINARY}-${SPARK_VERSION}.jar /opt/spark/jars/
ADD --chmod=644 ${MAVEN}/org/apache/spark/spark-token-provider-kafka-0-10_${SCALA_BINARY}/${SPARK_VERSION}/spark-token-provider-kafka-0-10_${SCALA_BINARY}-${SPARK_VERSION}.jar /opt/spark/jars/
ADD --chmod=644 ${MAVEN}/org/apache/kafka/kafka-clients/${KAFKA_CLIENTS_VERSION}/kafka-clients-${KAFKA_CLIENTS_VERSION}.jar /opt/spark/jars/
ADD --chmod=644 ${MAVEN}/org/apache/commons/commons-pool2/${COMMONS_POOL2_VERSION}/commons-pool2-${COMMONS_POOL2_VERSION}.jar /opt/spark/jars/
ADD --chmod=644 ${MAVEN}/org/postgresql/postgresql/${POSTGRES_JDBC_VERSION}/postgresql-${POSTGRES_JDBC_VERSION}.jar /opt/spark/jars/

# The jobs. Rebuild (`up -d --build spark`) after editing them. The directory is created first:
# COPY --chmod would otherwise apply 644 to the directory it creates, making it untraversable.
USER root
RUN mkdir -p /opt/rr/scripts && chmod 755 /opt/rr /opt/rr/scripts
COPY --chmod=644 lakehouse.py pipeline.py gold_aggregates.py verify_gold.py /opt/rr/scripts/

# Jobs run as `python3 <script>` (PySpark then starts the JVM as a child), not via spark-submit: that
# makes Python PID 1, so `docker stop` (SIGTERM) reaches the job's signal handler and the streaming
# query stops gracefully. With spark-submit the JVM is PID 1 and Python is killed by its shutdown hook.
ENV PYSPARK_PYTHON=python3 \
    PYTHONPATH=/opt/spark/python:/opt/spark/python/lib/py4j-0.10.9.7-src.zip \
    PYTHONUNBUFFERED=1
WORKDIR /opt/rr
USER spark
ENTRYPOINT []
CMD ["python3", "/opt/rr/scripts/pipeline.py"]
