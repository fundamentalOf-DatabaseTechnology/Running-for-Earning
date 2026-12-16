#!/usr/bin/env bash
# Make the gold Iceberg tables readable by Dremio's S3 ("minio") source.
#
# The lakehouse uses an Iceberg JdbcCatalog (catalog-db), which names metadata files 0000N-<uuid>.metadata.json
# and writes no version-hint.text. Dremio's file-system Iceberg reader expects the Hadoop-catalog layout
# (metadata/vN.metadata.json + metadata/version-hint.text), so it reports "Failed to get iceberg metadata".
# This copies each gold table's CURRENT metadata file (from the catalog) to vN.metadata.json and points
# version-hint.text at it. Data/manifest files are untouched; the JDBC catalog stays the source of truth.
#
# Re-run after every scripts/gold_aggregates.py run, then in Dremio:
#   ALTER TABLE minio."lake-gold".gold.<table> REFRESH METADATA
#
# Usage (repo root, pipeline stack running):  bash scripts/dremio_publish_gold.sh
set -euo pipefail

NET=${LAKE_NETWORK:-running-for-earning_default}
MC_IMAGE=cgr.dev/chainguard/minio-client@sha256:968e5d0384070b670a1042207aed7f86eece5fb9e0f7cb5cfa81c9decb6b60e3
MC_HOST="http://${MINIO_ROOT_USER:-minioadmin}:${MINIO_ROOT_PASSWORD:-minioadmin}@minio:9000"
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.pipeline.yml)

tmp=$(mktemp -d); chmod 755 "$tmp"; trap 'rm -rf "$tmp"' EXIT

rows=$("${COMPOSE[@]}" exec -T catalog-db psql -U iceberg -d iceberg_catalog -Atc \
  "select table_name, metadata_location from iceberg_tables where table_namespace = 'gold' order by 1")
[ -n "$rows" ] || { echo "no gold tables in the catalog: run scripts/gold_aggregates.py first" >&2; exit 2; }

while IFS='|' read -r table loc; do
  key=${loc#s3a://}                       # lake-gold/gold/<table>/metadata/0000N-uuid.metadata.json
  dir=${key%/*}
  file=${key##*/}
  n=$((10#${file%%-*} + 1))               # 00001-... -> v2 (monotonic, never 0)
  echo "$n" > "$tmp/$table.hint"; chmod 644 "$tmp/$table.hint"
  docker run --rm --network "$NET" -e MC_HOST_lake="$MC_HOST" -v "$tmp:/w:ro" "$MC_IMAGE" \
    cp "lake/$key" "lake/$dir/v$n.metadata.json" >/dev/null
  docker run --rm --network "$NET" -e MC_HOST_lake="$MC_HOST" -v "$tmp:/w:ro" "$MC_IMAGE" \
    cp "/w/$table.hint" "lake/$dir/version-hint.text" >/dev/null
  echo "gold.$table -> $dir/v$n.metadata.json"
done <<< "$rows"
