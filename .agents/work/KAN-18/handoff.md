# Ticket: KAN-18 — Phase 5 follow-up: prune Dremio shim alias files + fix Dremio source-refresh incompatibility
- **Type:** Requirement (Task — follow-up from KAN-15, part of epic KAN-9)
- **Branch:** `fix/KAN-18-dremio-shim-pruning-refresh`
- **Current Stage:** BA
- **QA Retry Count:** 0 / 2

## BA Specification
- **Status:** READY

### Summary / Expected vs. Actual
Phase 5 follow-up (KAN-15 rework leftovers; plan §5 Phase 5 + the KAN-16 rework-loop-1 shim note). Two independent fixes, both confined to `analytics/dremio/` + `analytics/README.md`:

1. **Shim alias pruning.** `analytics/dremio/iceberg-fs-shim.sh` adds one `v<N>.metadata.json` alias (~380–390 KiB copy of the newest `000NN-<uuid>.metadata.json`) and updates `version-hint.text` on **every** new Spark metadata commit. Gold recomputes every 30 s (KAN-14), so each warehouse grows ~1.5 MB/min — ~2 GB/day per warehouse if left running. Expected: the shim (or a companion pruning pass in the same script) deletes obsolete `v<N>.metadata.json` aliases below a retention window while keeping Dremio serving.
2. **Dremio source metadata-refresh incompatibility.** On Dremio OSS 26.0.5 both `POST /api/v3/source/{id}/refresh` and `/refresh/refresh` return 404 (endpoint moved/removed); `provision.sh` currently degrades to a non-fatal warning and its working path (added in KAN-16 rework: per-dataset `POST /api/v3/catalog/{id}/refresh` + the source-level `DREMIO_SOURCE_REFRESH_MS` metadataPolicy) carries freshness. Expected: the dead source-level call is either replaced with a verified working endpoint or its fallback (restart / UI-refresh) is explicitly documented and the script's warning points to it.

BA decision — **retention = last-K-versions, default K=10** (not last-N-hours): K-versions bounds growth absolutely regardless of rewrite cadence (gold churns every 30 s, silver rarely — a time horizon would be either ~365 MB/h of gold aliases or starve slow-moving silver tables), and 10 versions ≈ 9 commits of safety margin behind Spark's newest (~8 tables × 10 × ~0.39 MB ≈ ~31 MB steady state per warehouse).

### Acceptance Criteria
- [ ] **AC-1 — Pruning bounds the alias growth.** Given the full stack running with gold recomputing every 30 s, when the shim runs its pass (continuous and `--once`) with pruning enabled, then after ≥ 2–3× more commits than K the number of `v<N>.metadata.json` files per table stays ≤ K + a small transient (≤ 1 in-flight write) — i.e. ~10 aliases/table ≈ ~31 MB/warehouse steady state — and total lake growth from the shim is bounded instead of the current ~2 GB/day/warehouse.
- [ ] **AC-2 — Prune safety invariants (race-safe by construction).** Given Spark is the single lake writer (JDBC-catalog `000NN-*.metadata.json` files) and the shim is the only writer of pointer files, when a prune pass executes, then it: (a) **never deletes the version referenced by `version-hint.text`**; (b) never deletes any `v<N>` where N ≥ the newest Spark-derived version (`maxnn`) — keeping the full K-window as safety margin behind Spark's newest; (c) deletes **only** files matching the shim-owned `^v[0-9]+\.metadata\.json$` pattern under each table's `metadata/` — never any Spark-written file (`000NN-<uuid>.metadata.json`, manifests, data) and never anything outside `lake-silver/` + `lake-gold/` `metadata/` dirs; (d) skips pruning entirely if `version-hint.text` is missing or unreadable, or if the hint does not equal `maxnn` (fail-safe against a mid-pass or stale state); (e) orders each pass so the newest alias + hint are written **before** any deletion. A mixed verification (prune pass interleaved with a gold commit and a `silver/gold` read from Spark) leaves Spark-written files byte-identical (mc diff before/after) and the tables readable.
- [ ] **AC-3 — Dremio keeps serving after a prune pass.** Given previously formatted `gold.*` and `silver.*` datasets in Dremio, when a prune pass runs (including a run that deletes the majority of existing aliases on a long-grown volume), then: `./analytics/dremio/provision.sh --verify` still exits 0, `SELECT * FROM gold.daily_points` (SQL runner or REST) still returns correct results, and formatting a **new** table via the documented UI Format flow still validates — Dremio only ever needs the hint target, which pruning preserves.
- [ ] **AC-4 — Pruning is observable and safe to try (dry-run).** Given an operator/qa wants to preview, when the prune mode is invoked in a dry-run form (e.g. `--once --dry-run` or an env flag), then it prints exactly which aliases it would delete (per table, with the kept set: hint target + K-window) and deletes nothing; the default continuous mode's behavior is unchanged from today except for pruning (additive-only writes otherwise). Prune actions log one line per deleted alias (table, version) for the runbook trail.
- [ ] **AC-5 — Source metadata-refresh resolved (either branch, verified).** Given Dremio OSS 26.0.5 with the 404ing `POST /api/v3/source/{id}/refresh`, when the fix lands, then **EITHER** (a) a working source-level refresh endpoint/payload for this build is found (probe candidates e.g. `POST /api/v3/source/{id}/refresh/refresh`, catalog-by-id refresh on the source entity, or the documented 26.0 replacement) and `provision.sh` uses it — verified by forcing new metadata (a fresh gold commit) and confirming `provision.sh` + `--verify` show the fresh data without the Format click — **OR** (b) the fallback is documented: the README Phase 5 section records the exact manual recovery (Dremio restart / UI catalog-refresh steps, referencing the KAN-16 `DREMIO_SOURCE_REFRESH_MS=60000` policy that already bounds automated freshness) and `provision.sh`'s 404 warning message names the README fallback instead of dead-ending. Either way the KAN-16 mechanism (metadataPolicy drift repair + per-dataset catalog refresh) is left functioning — this ticket may replace only the dead source-level attempt, not re-litigate the landed policy.
- [ ] **AC-6 — README/runbook documented.** Given `analytics/README.md`, then the Phase 5 section documents: the shim alias growth problem and the pruning retention rule (keep hint target + last K=10 versions; how to change K temporarily, e.g. `docker compose ... exec -e SHIM_KEEP_VERSIONS=<n>` or the script's env knob — compose itself untouched), the dry-run invocation, the bounded-growth numbers, and the resolution of the refresh 404 (working endpoint used, or the fallback steps). All commands copy-pasteable.
- [ ] **AC-7 — Non-regression.** `git diff main...HEAD` touches only `analytics/dremio/` + `analytics/README.md` (+ `analytics/.env.example` if a knob is documented): no compose changes, no changes under `src/`/`.devcontainer/`, no changes to Spark job code, connector configs, or the KAN-15/KAN-16 provisioning behavior beyond AC-5's scope; `docker compose --env-file analytics/.env -f analytics/docker-compose.yml --profile analytics config -q` exits 0; the KAN-16 freshness contract still holds (marker commit → dashboard-visible ≤ ~5 min); `cd src && npm test && npm run lint` pass (or are noted as not-run because `src/` is untouched); no credential literals committed (shim/provisioning still load `analytics/.env` only).

### Edge Cases & Non-Regression Scope
- **Prune vs. concurrent Spark commit:** Spark appends a new `000NN` file while the prune lists `v<N>` files — by construction safe: pruning only removes shim-owned aliases strictly below the K-window and never the hint target; the next pass picks up the new version normally.
- **Prune vs. a Dremio query in flight:** a slow Dremio read may hold the previous hint target's metadata; the K-window margin (9 commits ≈ ≥ 4.5 min of gold churn) covers it; Dremio re-reads the hint per metadata refresh (`DREMIO_SOURCE_REFRESH_MS=60000`).
- **Fresh/short tables:** fewer than K versions → prune is a no-op (nothing below the window); a table with no Spark metadata yet is skipped as today.
- **Version-hint temporarily absent or lagging `maxnn`** (shim killed between writes, manual deletion): prune must skip, never guess — the alias-adding logic then repairs the hint on the next pass.
- **Gap/non-contiguous v<N> series** (a failed alias write in a past pass): pruning must handle a sparse set of `v<N>` files (delete from the actually-listed set, not an assumed contiguous range).
- **Shim crash mid-prune:** worst case is too few old aliases (cosmetic) — never a lost hint target, because deletion ordering is oldest-first and the target is written before any prune in the same pass.
- **Multiple prune passes / re-run idempotency:** `--once` twice, or continuous + `--once`, produce no errors and no additional deletions beyond the window.
- **KAN-16 interplay:** `DREMIO_SOURCE_REFRESH_MS` metadataPolicy, its drift repair, and per-gold-dataset catalog refresh are shipped behavior — must keep working unchanged; if the dev finds the source-level refresh genuinely replaced, the dataset-level path stays as-is regardless.
- **Out of scope:** reflection-acceleration quirk (already tracked here in KAN-15 notes — resolving it is not required by this ticket), any Dremio source/dataset schema changes, MinIO lifecycle-rule alternatives, compose restructuring, Phase 6 dashboard assets, and app/`.devcontainer` changes.

### Open Questions
None — BA decisions recorded: retention model = last-K-versions with **K=10** (bounded size, cadence-independent, generous Dremio margin; a time-based window rejected), knob = optional `SHIM_KEEP_VERSIONS` env honored by the script but not wired into compose (default 10 stands in practice; compose untouched per non-regression), and AC-5 left as a verified either/or for the dev since both outcomes are acceptable if demonstrated.

## Dev Implementation
- **Root Cause / Design Approach:**
- **Files Changed:**
- **Tests Added & Executed:**
- **GitHub PR:**

## QA Verification
- **Verdict:** PENDING
- **AC Verification Notes:**
- **Regression Suite Status:**
- **Failure Details (if FAIL):**
