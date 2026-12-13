# KAN-16 (Phase 6, ADR-6): custom Superset image with the pinned
# sqlalchemy-dremio driver, so the analytics stack's BI layer can query
# the Dremio semantic layer (gold.* datasets) out of the box.
#
# Pinned base + pinned driver: rebuilds are reproducible; bump the driver
# version deliberately, never implicitly.
FROM apache/superset:4.1.4

USER root
# sqlalchemy-dremio 2.0.2 — Flight-based dialect (ODBC variant deprecated).
# Driver patch (the ADR-6 "driver friction", resolved here once): 2.0.2
# hardcodes grpc+tls:// for the Flight client, but the local Dremio OSS
# stack serves plaintext Flight on 32010 — patch to grpc+tcp (upstream
# added a proper UseEncryption=false switch in 3.0.3+, which however
# requires SQLAlchemy 2.x, incompatible with Superset 4.1's 1.4.52 pin).
RUN pip install --no-cache-dir sqlalchemy-dremio==2.0.2 \
 && sed -i 's|grpc+tls://|grpc+tcp://|' \
      /usr/local/lib/python3.10/site-packages/sqlalchemy_dremio/db.py \
 && sed -i "s|^    name = 'dremio+flight'|    name = 'dremio+flight'\n    driver = 'dremio+flight'|" \
      /usr/local/lib/python3.10/site-packages/sqlalchemy_dremio/flight.py \
 && rm -rf /usr/local/lib/python3.10/site-packages/sqlalchemy_dremio/__pycache__

# KAN-16: container bootstrap (db upgrade -> admin from env -> init ->
# gunicorn). The bootstrap admin comes from the container environment
# (DREMIO_ADMIN_USER / DREMIO_ADMIN_PASSWORD via the compose superset
# service) — never literals. Idempotent: on an existing superset-data
# volume create-admin just updates the password of the existing admin.
COPY bootstrap.sh /usr/local/bin/bootstrap.sh
RUN chmod +x /usr/local/bin/bootstrap.sh

USER superset
ENTRYPOINT ["/usr/local/bin/bootstrap.sh"]
