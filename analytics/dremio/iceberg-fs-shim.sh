#!/usr/bin/env bash
# KAN-15 (rework loop 1): Hadoop-style version-hint shim for the lake.
#
# Dremio's filesystem-Iceberg reader requires Hadoop-table-style pointer
# files (`version-hint.text` + `v<N>.metadata.json`); the KAN-13/KAN-14 Spark
# writers produce JdbcCatalog-style metadata trees
# (`000NN-<uuid>.metadata.json`, zero-based, no pointer files). This shim
# maintains the pointer files additively so Dremio can format/read the
# tables. It never modifies any Spark-written file — it only ADDS
# `v<N>.metadata.json` aliases and `version-hint.text` under each table's
# metadata/ dir.
#
# Usage:
#   iceberg-fs-shim.sh          # run continuously (sleep MC_SHIM_INTERVAL
#                               # seconds between passes; default 30)
#   iceberg-fs-shim.sh --once   # single pass (QA / cron wrappers)
#
# Semantics:
#   - Version mapping follows Hadoop convention: the first metadata file
#     (00000) is v1, so version = (zero-stripped index of the newest
#     numbered metadata file) + 1; the alias v<version>.metadata.json is a
#     copy of that newest file and version-hint.text contains <version>.
#   - Only rewrites alias/hint when the newest numbered metadata file
#     changed (new Spark commits append new versions; unchanged tables are
#     not touched).
#   - Additive only: Spark-written files are never overwritten or renamed.
#     The alias/hint files are shim-owned; an alias name is only written
#     once per version (new Spark metadata -> new version -> new alias).
#   - This is the lake's only additional writer besides the Spark jobs, and
#     it writes exclusively pointer files inside lake-silver/ and lake-gold/.
set -euo pipefail

MINIO_ROOT_USER="${MINIO_ROOT_USER:-}"
MINIO_ROOT_PASSWORD="${MINIO_ROOT_PASSWORD:-}"
INTERVAL="${MC_SHIM_INTERVAL:-30}"

if [ -z "$MINIO_ROOT_USER" ] || [ -z "$MINIO_ROOT_PASSWORD" ]; then
  echo "ERROR: MINIO_ROOT_USER / MINIO_ROOT_PASSWORD are empty (analytics/.env" >&2
  echo "not loaded?). Refusing to guess the lake credentials." >&2
  exit 1
fi

mc alias set shim http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1

shim_pass() {
  local wh table dir newest maxnn cur
  for wh in lake-silver lake-gold; do
    for table in $(mc ls "shim/$wh/" 2>/dev/null | sed 's/.*[[:space:]]//' | grep -v '^$'); do
      table="${table%/}"
      dir="$wh/$table"
      # Newest numbered metadata file (zero-padded names sort lexicographically).
      newest="$(mc ls "shim/$dir/metadata/" 2>/dev/null \
        | sed 's/.*[[:space:]]//' \
        | grep -E '^[0-9]+-[0-9a-fA-F-]+\.metadata\.json$' \
        | sort | tail -1 || true)"
      [ -n "$newest" ] || continue # no Spark metadata here — nothing to shim
      # Hadoop convention: 00000 is v1 -> version = index + 1.
      maxnn="$((10#${newest%%-*} + 1))"
      if ! mc stat "shim/$dir/metadata/v$maxnn.metadata.json" >/dev/null 2>&1; then
        if mc cp "shim/$dir/metadata/$newest" "shim/$dir/metadata/v$maxnn.metadata.json" >/dev/null 2>&1; then
          echo "shim: added v$maxnn.metadata.json ($dir)"
        else
          echo "shim: WARNING could not write the alias for $dir" >&2
        fi
      fi
      # Hint must equal the newest version (the Spark metadata file count).
      cur="$(mc cat "shim/$dir/metadata/version-hint.text" 2>/dev/null | tr -d '[:space:]' || true)"
      if [ "$cur" != "$maxnn" ]; then
        if printf '%s' "$maxnn" | mc pipe "shim/$dir/metadata/version-hint.text" >/dev/null 2>&1; then
          echo "shim: version-hint.text -> $maxnn ($dir)"
        else
          echo "shim: WARNING could not write version-hint.text for $dir" >&2
        fi
      fi
    done
  done
}

if [ "${1:-}" = "--once" ]; then
  shim_pass
  exit 0
fi

echo "iceberg-fs-shim: watching lake-silver/ + lake-gold/ (interval ${INTERVAL}s)"
while :; do
  # A failed pass (e.g. MinIO briefly down) must never kill the shim.
  shim_pass || echo "shim: pass failed — retrying on the next interval" >&2
  sleep "$INTERVAL"
done
