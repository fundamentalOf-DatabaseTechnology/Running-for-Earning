#!/usr/bin/env bash
# KAN-15 (rework loop 1): Hadoop-style version-hint shim for the lake.
#
# Dremio's filesystem-Iceberg reader requires Hadoop-table-style pointer
# files (`version-hint.text` + `v<N>.metadata.json`); the KAN-13/KAN-14 Spark
# writers produce JdbcCatalog-style metadata trees
# (`000NN-<uuid>.metadata.json`, zero-based, no pointer files). This shim
# maintains the pointer files so Dremio can format/read the tables. It never
# modifies any Spark-written file — it only ADDS `v<N>.metadata.json` aliases
# and `version-hint.text` under each table's metadata/ dir, and (KAN-18)
# PRUNES obsolete shim-owned aliases below a retention window.
#
# Usage:
#   iceberg-fs-shim.sh              # run continuously (sleep MC_SHIM_INTERVAL
#                                   # seconds between passes; default 30)
#   iceberg-fs-shim.sh --once       # single pass (QA / cron wrappers)
#   iceberg-fs-shim.sh --once --dry-run   # preview pruning, write nothing
#   SHIM_DRY_RUN=1 iceberg-fs-shim.sh     # env-flag form of --dry-run
#
# Semantics:
#   - Version mapping follows Hadoop convention: the first metadata file
#     (00000) is v1, so version = (zero-stripped index of the newest
#     numbered metadata file) + 1; the alias v<version>.metadata.json is a
#     copy of that newest file and version-hint.text contains <version>.
#   - Only rewrites alias/hint when the newest numbered metadata file
#     changed (new Spark commits append new versions; unchanged tables are
#     not touched).
#   - Additive toward Spark: Spark-written files (000NN-<uuid>.metadata.json,
#     manifests, data) are never overwritten or renamed. The alias/hint
#     files are shim-owned; an alias name is only written once per version.
#   - Pruning (KAN-18): after the newest alias + hint are written, obsolete
#     shim-owned aliases are deleted. Per pass, per table:
#       * keep the version referenced by version-hint.text (the hint target
#         - Dremio only ever needs this one) AND the last K versions
#         (K = SHIM_KEEP_VERSIONS, default 10), i.e. everything >= maxnn-K+1
#         plus the hint target;
#       * never delete any v<N> where N >= maxnn (the newest Spark-derived
#         version) - the full K-window stays as safety margin behind
#         Spark's newest;
#       * delete ONLY files matching ^v[0-9]+\.metadata\.json$ under
#         lake-silver/*/metadata/ and lake-gold/*/metadata/ - never any
#         Spark-written file and never anything outside those metadata dirs;
#         sparse (non-contiguous) v<N> series are handled by deleting from
#         the actually-listed set, never an assumed range;
#       * SKIP pruning entirely when version-hint.text is missing/unreadable
#         or != maxnn (fail-safe against mid-pass or stale state - the
#         alias-adding logic repairs the hint on the next pass);
#       * ordering: the newest alias + hint are always written BEFORE any
#         deletion in the same pass, so a crash mid-prune can at worst leave
#         too few OLD aliases - never a lost hint target;
#       * dry-run prints exactly what would be deleted (per table, with the
#         kept set) and deletes nothing (it also skips the additive writes -
#         pure preview);
#       * each deleted alias logs one line (table, version) for the runbook
#         trail. Steady state is ~K aliases/table (~31 MB/warehouse) instead
#         of unbounded growth (~1.5 MB/min/warehouse with gold at 30 s).
#   - This is the lake's only additional writer besides the Spark jobs, and
#     it writes exclusively pointer files inside lake-silver/ and lake-gold/.
set -euo pipefail

MINIO_ROOT_USER="${MINIO_ROOT_USER:-}"
MINIO_ROOT_PASSWORD="${MINIO_ROOT_PASSWORD:-}"
INTERVAL="${MC_SHIM_INTERVAL:-30}"
KEEP="${SHIM_KEEP_VERSIONS:-10}"
DRY_RUN="${SHIM_DRY_RUN:-0}"

ONCE=0
for arg in "$@"; do
  case "$arg" in
    --once) ONCE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    *)
      echo "ERROR: unknown argument '$arg' (supported: --once, --dry-run)" >&2
      exit 1
      ;;
  esac
done

case "$KEEP" in
  ''|*[!0-9]*|0)
    echo "ERROR: SHIM_KEEP_VERSIONS must be a positive integer (got '$KEEP')." >&2
    exit 1
    ;;
esac

if [ -z "$MINIO_ROOT_USER" ] || [ -z "$MINIO_ROOT_PASSWORD" ]; then
  echo "ERROR: MINIO_ROOT_USER / MINIO_ROOT_PASSWORD are empty (analytics/.env" >&2
  echo "not loaded?). Refusing to guess the lake credentials." >&2
  exit 1
fi

mc alias set shim http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1

# list_alias_versions <dir> - prints the shim-owned alias versions actually
# present under <dir>/metadata/ (ascending numeric), one per line. Only files
# matching the shim-owned pattern are considered; sparse series are handled
# naturally by deleting from this listed set, never an assumed range.
list_alias_versions() {
  mc ls "shim/$1/metadata/" 2>/dev/null \
    | sed 's/.*[[:space:]]//' \
    | grep -E '^v[0-9]+\.metadata\.json$' \
    | sed -E 's/^v([0-9]+)\.metadata\.json$/\1/' \
    | sort -n || true
}

# prune_table <wh> <table> <maxnn> - delete obsolete shim-owned aliases for
# one table. Safety-first ordering: callers write the newest alias + hint
# BEFORE calling this. Never touches Spark-written files or anything outside
# the table's metadata/ dir.
prune_table() {
  local wh="$1" table="$2" maxnn="$3"
  local dir="$wh/$table" hint floor v n kept deleted
  hint="$(mc cat "shim/$dir/metadata/version-hint.text" 2>/dev/null | tr -d '[:space:]"' || true)"
  case "$hint" in
    ''|*[!0-9]*)
      echo "prune: skip ($dir) - version-hint.text missing/unreadable (fail-safe)"
      return 0
      ;;
  esac
  if [ "$hint" != "$maxnn" ]; then
    echo "prune: skip ($dir) - hint ($hint) != newest Spark version ($maxnn) (fail-safe)"
    return 0
  fi
  # Keep the K largest versions (>= floor) + the hint target; everything
  # else strictly below maxnn is a candidate for deletion.
  floor=$((maxnn - KEEP + 1))
  kept=""
  deleted=0
  for v in $(list_alias_versions "$dir"); do
    n="$((10#$v))"
    if [ "$n" -ge "$maxnn" ] || [ "$n" -eq "$hint" ] || [ "$n" -ge "$floor" ]; then
      kept="$kept v$n"
      continue
    fi
    if [ "$DRY_RUN" = "1" ]; then
      echo "prune(dry-run): would delete v$n.metadata.json ($dir)"
    else
      if mc rm "shim/$dir/metadata/v$n.metadata.json" >/dev/null 2>&1; then
        echo "prune: deleted v$n.metadata.json ($dir)"
      else
        echo "prune: WARNING could not delete v$n.metadata.json ($dir)" >&2
        continue
      fi
    fi
    deleted=$((deleted + 1))
  done
  if [ "$deleted" -gt 0 ]; then
    echo "prune: $dir kept the last $KEEP versions + hint target:$kept"
  fi
}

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
      if [ "$DRY_RUN" != "1" ]; then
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
      fi
      # KAN-18: prune obsolete shim-owned aliases (no-op in dry-run mode).
      # Runs AFTER the alias + hint writes above (ordering invariant).
      prune_table "$wh" "$table" "$maxnn"
    done
  done
}

if [ "$ONCE" = "1" ]; then
  if [ "$DRY_RUN" = "1" ]; then
    echo "iceberg-fs-shim: single DRY-RUN pass (keep=$KEEP, nothing written/deleted)"
  fi
  shim_pass
  exit 0
fi

if [ "$DRY_RUN" = "1" ]; then
  echo "iceberg-fs-shim: WARNING - dry-run only makes sense with --once; running the normal continuous pass with pruning (SHIM_DRY_RUN ignored)."
  DRY_RUN=0
fi

echo "iceberg-fs-shim: watching lake-silver/ + lake-gold/ (interval ${INTERVAL}s, keep=$KEEP)"
while :; do
  # A failed pass (e.g. MinIO briefly down) must never kill the shim.
  shim_pass || echo "shim: pass failed — retrying on the next interval" >&2
  sleep "$INTERVAL"
done
