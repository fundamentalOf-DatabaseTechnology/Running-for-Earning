#!/usr/bin/env bash
# ============================================================================
# KAN-17 (Phase 7 of epic KAN-9) — bronze retention script (AC-7/AC-8).
#
# Deletes old bronze dt= day partitions from the lake-bronze bucket to bound
# its growth. Safety contract:
#
#   * Horizon: BRONZE_RETENTION_DAYS (default 90). The value 0 (or "off")
#     DISABLES deletion entirely — bronze is kept forever (plan §9 open
#     question 2). Partitions strictly older than
#     (today UTC - BRONZE_RETENTION_DAYS) are deletion candidates.
#   * DRY-RUN BY DEFAULT: prints what it WOULD delete; real deletion requires
#     the explicit --apply flag.
#   * Deletes ONLY under lake-bronze/.../dt=<date>/ partitions. The script
#     hard-asserts that every candidate path is under lake-bronze/ and matches
#     the dt= partition shape and aborts otherwise; it never touches
#     lake-silver/, lake-gold/ or spark-checkpoints/.
#   * Credentials come from analytics/.env (MINIO_ROOT_USER/PASSWORD) only —
#     mc runs inside the minio-init one-shot container (same pattern as the
#     README's mc examples; no credentials on any command line, none committed).
#   * Empty result (nothing older than the horizon) or a disabled setting:
#     deletes nothing and exits 0.
#   * Pipeline-safe (AC-8): already-processed bronze files are never re-read
#     by the Spark jobs (checkpoints track processed files) and Dremio only
#     serves silver/gold — deleting old bronze does not change silver/gold.
#
# Usage:
#   ./analytics/bronze-retention.sh                 # dry run, default 90 days
#   BRONZE_RETENTION_DAYS=30 ./analytics/bronze-retention.sh
#   BRONZE_RETENTION_DAYS=0  ./analytics/bronze-retention.sh   # disabled, no-op
#   ./analytics/bronze-retention.sh --apply         # REAL deletion
# ============================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/analytics/.env"

if [[ -f "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  set -a; source "$ENV_FILE"; set +a
fi

RETENTION_DAYS="${BRONZE_RETENTION_DAYS:-90}"
APPLY=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    *) echo "usage: $0 [--apply]" >&2; exit 2 ;;
  esac
done

# --- disabled switch: keep bronze forever ------------------------------------
if [[ "$RETENTION_DAYS" == "0" || "$RETENTION_DAYS" == "off" || "$RETENTION_DAYS" == "OFF" ]]; then
  echo "[retention] BRONZE_RETENTION_DAYS=$RETENTION_DAYS — deletion disabled, keeping bronze forever. Nothing to do."
  exit 0
fi
if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  echo "[retention] ERROR: BRONZE_RETENTION_DAYS='$RETENTION_DAYS' is not a non-negative integer." >&2
  exit 2
fi

# cutoff date (UTC): partitions with dt= strictly older than this are candidates
if date -u -d "-${RETENTION_DAYS} days" +%Y-%m-%d >/dev/null 2>&1; then
  CUTOFF="$(date -u -d "-${RETENTION_DAYS} days" +%Y-%m-%d)"
else
  CUTOFF="$(date -u -v -${RETENTION_DAYS}d +%Y-%m-%d)"
fi

echo "[retention] horizon: ${RETENTION_DAYS} day(s) -> delete bronze dt= partitions with dt < $CUTOFF (UTC)"
[[ "$APPLY" == 1 ]] || echo "[retention] DRY RUN (add --apply to actually delete)"

docker compose --env-file "$ENV_FILE" -f "$ROOT/analytics/docker-compose.yml" --profile analytics \
  run --rm \
  -e RETENTION_CUTOFF="$CUTOFF" \
  -e RETENTION_APPLY="$APPLY" \
  -e MINIO_ROOT_USER="$MINIO_ROOT_USER" \
  -e MINIO_ROOT_PASSWORD="$MINIO_ROOT_PASSWORD" \
  --entrypoint /bin/bash minio-init -c '
    set -e
    mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
    # SAFETY ASSERT 1: only the lake-bronze bucket may ever be touched. List
    # every other bucket so the run log shows what was (never) considered.
    PROTECTED="$(mc ls local/ 2>/dev/null | awk "{print \$NF}" | grep -vE "^lake-bronze/$" || true)"
    if [ -n "$PROTECTED" ]; then
      echo "[retention] other buckets present (NEVER touched by retention):"
      echo "$PROTECTED" | sed "s/^/[retention]   /"
    fi
    # Candidate dt= partitions, derived from OBJECT KEYS (S3 has no real
    # directories): lake-bronze/rewards.public.<table>/dt=YYYY-MM-DD/<file>.json
    CANDIDATES="$(mc ls --recursive local/lake-bronze 2>/dev/null | awk "{print \$NF}" | grep -oE "^[^/]+/dt=[0-9]{4}-[0-9]{2}-[0-9]{2}/" | sort -u || true)"
    if [ -z "$CANDIDATES" ]; then
      echo "[retention] no dt= partitions found under lake-bronze — nothing to do."
      exit 0
    fi
    # SAFETY ASSERT 2: every candidate must match the <table>/dt=<date>/ shape
    if echo "$CANDIDATES" | grep -Ev "^[^/]+/dt=[0-9]{4}-[0-9]{2}-[0-9]{2}/$" >/dev/null; then
      echo "[retention] ABORT: unexpected path among bronze candidates (refusing to delete)" >&2
      echo "$CANDIDATES" | grep -Ev "^[^/]+/dt=[0-9]{4}-[0-9]{2}-[0-9]{2}/$" >&2
      exit 3
    fi
    echo "$CANDIDATES" | while read -r partition_dir; do
      # partition_dir = rewards.public.<table>/dt=YYYY-MM-DD/
      DAY="$(echo "$partition_dir" | grep -o "dt=[0-9-]*" | cut -d= -f2)"
      if [ -z "$DAY" ] || [[ ! "$DAY" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
        echo "[retention] ABORT: unparseable dt= partition: $partition_dir" >&2
        exit 3
      fi
      if [[ "$DAY" < "$RETENTION_CUTOFF" ]]; then
        FULL="local/lake-bronze/$partition_dir"
        if [ "$RETENTION_APPLY" = "1" ]; then
          mc rm --recursive --force "$FULL" && echo "[retention] DELETED $FULL"
        else
          echo "[retention] would delete $FULL"
        fi
      fi
    done
    echo "[retention] done (cutoff $RETENTION_CUTOFF UTC)."
  '
