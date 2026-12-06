> **Sprint 3 COMPLETE** (2026-12-06, PO signed off). No active ticket; Sprint 3 is at the [end of this file](#sprint-3).

# Sprint 2 — Run logging, anti-cheat speed gate, +20 PTS/km run credit (Epic E6)

| Field | Value |
|---|---|
| Ticket | S2 (Sprint 2, one epic: **E6 Run logging and run credit**) |
| Status | **SPRINT 2 COMPLETE** (2026-12-06). QA passed (82/82 integration, 43/43 component tests on real PostgreSQL 16) and the PO signed off. The items under S2 QA results → not covered carry over to the backlog. |
| Owner (current) | PO |
| Next role | **None**: Sprint 2 is closed. The BA picks up Sprint 3 when the PO assigns it. |
| Date | 2026-12-06 |
| Stack | Unchanged from Sprint 1: React 18 + Vite, Express + Node 22 (TypeScript), PostgreSQL 16, `pg` driver, no ORM, parameterized SQL only |
| Sources | **Deck p.6** ("05 · Core ledger and complete data flow"; its **NEXT** boxes are the future scope): "Run ingest + anti-cheat — reject > 25 km/h, GPS jumps; 20 pts per km", arrow `run_credit` into `point_ledger`. **PO fixed scope** for Sprint 2 (4 items: `runs` table, `POST /api/runs`, > 25 km/h rejection, 20 PTS/km ledger credit). **Sprint 1 ticket** (archived below in this file; commit `58e0d35`) for conventions §0, R3.1–R3.4, R3.9, R4.3–R4.4. Doc §13 ("a future story could add GPS-sync based earning"). |
| Precedence | PO fixed scope > Sprint 1 conventions (§0, as built) > Deck. BA assumptions are marked **[S2-A-n]**; open questions **[S2-Q-n]** are listed at the end of this Sprint 2 section. |

> Sprint 1 is closed. Its full ticket, UX/Dev/QA records and sign-off are kept **unchanged** below the line "ARCHIVE — Sprint 1 ticket". Rule ids such as §0, R3.4 or R4.4 in this Sprint 2 section refer to that archive.

---

## S2.0 Conventions inherited from Sprint 1 (still binding)
- `/api` base, `credentials: 'include'`, CORS as built. Error envelope `{ "error", "code", "fields"? , ...extra }` on every non-2xx; no stack traces (§0, A-1).
- Identity comes only from the `rr_session` cookie via `requireSession` (sliding 24 h expiry). No endpoint reads a `user_id` from the body or query. Missing, invalid or expired session: `401 UNAUTHENTICATED` (§0, E1).
- **Ledger write rule (§0, A-2)**: every transaction that INSERTs into `point_ledger` first runs `SELECT … FROM users WHERE id = $1 FOR UPDATE`. Run logging takes **only** the `users` lock (no `reward_items` lock), so the lock order users → reward_items is preserved.
- `point_ledger` is append-only (R3.1, triggers); balance = `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id = $1` (R3.2), never cached. The FIFO expiry pass `applyExpiryAdjustments(userId)` (R3.4) runs inside the transaction before any balance that is returned.
- Earning rows get `expires_at = now() + interval '12 months'` at insert (R3.3). The `reason` value `run_credit` already exists in `point_ledger_reason_chk` and `point_ledger_sign_chk` (delta > 0); **no change to `point_ledger` DDL is needed**.
- `NUMERIC` → JSON number (type parser 1700 as built). Timestamps ISO-8601 UTC in responses.
- `schema.sql` stays idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER`), applied by `ensureSchema()`. Test reset = `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` + `ensureSchema()` (A-14).
- Idempotency key format and transport are **identical to R4.4**: body field `idempotency_key` **or** header `Idempotency-Key`; if both are present they must be equal; format `^[A-Za-z0-9_-]{1,128}$`; client sends `crypto.randomUUID()`.

---

## Epic E6 — Run logging and run credit

### User stories
- **E6-S1** (Deck p.2 "Every kilometre pays"; Deck p.6 NEXT "Run ingest"): As a runner, I want to log a completed run (distance, duration, start time) so that I earn points for the kilometres I ran.
- **E6-S2** (Deck p.6 "20 pts per km"): As a runner, I want 20 PTS per km credited to my balance immediately, so that I can see my progress toward a reward.
- **E6-S3** (Deck p.6 "anti-cheat: reject > 25 km/h"; Deck p.2 "Trust: … no cheating"): As a System Admin, I need physically implausible runs (average speed above 25 km/h) rejected with no points awarded.
- **E6-S4** (CLAUDE.md idempotency; BRD §5 "Network Drop" by analogy with E4): As a runner, I want a retried or double-clicked submission never to credit the same run twice.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R6.1 | **Input units**: `distance_km` is a JSON **number** in kilometres with **at most 3 decimal places** (metre precision), `0.1 <= distance_km <= 250`. `duration_seconds` is a JSON **integer**, `1 <= duration_seconds <= 86400` (24 h). `started_at` is an ISO-8601 timestamp string **with an explicit offset** (`Z` or `±hh:mm`), e.g. `"2026-12-05T07:30:00+01:00"`; seconds and up to 3 fractional digits optional. Numbers sent as strings, extra decimals, NaN/Infinity, naive timestamps (no offset) and impossible dates are 400. | PO scope item 1–2; strict typing as in Sprint 1 A-3; limits **[S2-A-1]** |
| R6.2 | **Internal distance** `distance_m = Math.round(distance_km * 1000)` (integer metres). A value is accepted as "≤ 3 decimals" iff `Math.abs(distance_km * 1000 - Math.round(distance_km * 1000)) < 1e-9`. All anti-cheat and points arithmetic below uses the integer `distance_m` and `duration_seconds`, never floating-point division. The DB stores `distance_km = distance_m / 1000` as `NUMERIC(6,3)` (pass `distance_m` as an integer parameter and compute `$n::numeric / 1000` in SQL). | **[S2-A-2]** (exactness) |
| R6.3 | **Anti-cheat speed gate.** Average speed `speed_kmh = distance_km / (duration_seconds / 3600)`. A run is **rejected iff `speed_kmh > 25`**. **Exactly 25 km/h is allowed.** Exact integer test used by the server: **reject iff `distance_m * 18 > duration_seconds * 125`** (equivalent to `distance_km * 144 > duration_seconds`, because 3600 / 25 = 144). Examples: 10.000 km in 1440 s (24:00) = 25.00 km/h → accepted; 10.000 km in 1439 s → 25.02 km/h → rejected. | PO scope item 3; Deck p.6 "reject > 25 km/h" (strictly greater) |
| R6.4 | **A rejected run persists nothing**: no `runs` row, no `point_ledger` row, no expiry adjustment committed, and its idempotency key is **not** consumed (the same key may be reused for a corrected submission, as in E4 "failed attempts persist nothing"). Response `422 SPEED_LIMIT_EXCEEDED`. | PO scope item 3; E4 pattern; **[S2-A-3]** (no rejected-run audit table, see S2-Q-1) |
| R6.5 | **Points**: `points_awarded = FLOOR(distance_km × 20)` = **`Math.floor(distance_m / 50)`** (1 point per full 50 m; fractional km earn proportionally, always **rounded down**, never up). Examples: 5.000 → 100; 5.049 → 100; 5.050 → 101; 42.195 → 843; 0.100 → 2. Because `distance_km >= 0.1`, every accepted run earns ≥ 2 points, so every accepted run has exactly one ledger row. | PO scope item 4; Deck p.6 "20 pts per km"; rounding **[S2-A-4]** (confirmed by PO 2026-12-06, S2-Q-2) |
| R6.6 | **Ledger credit**: one row `INSERT INTO point_ledger (user_id, delta, reason, expires_at) VALUES ($u, points_awarded, 'run_credit', now() + interval '12 months')`. `source_ledger_id` NULL. Expiry is counted from the credit's `created_at`, not from `started_at` (R3.3). | R3.3, R3.9; Deck p.6 arrow `run_credit` |
| R6.7 | **Atomicity**: the `users` lock, the expiry pass, the ledger INSERT and the `runs` INSERT happen in **one** transaction. Any failure rolls back both inserts (no run without its credit, no credit without its run). `runs.ledger_id` (NOT NULL, UNIQUE) links each run 1:1 to its `run_credit` row. | PO scope item 4; CLAUDE.md; R4.1 pattern |
| R6.8 | **Idempotency**: the key is **required**. Unique `(user_id, idempotency_key)` on `runs`. A repeat with the same key and the **same payload** returns the original run with **200**, `replayed: true` and header `Idempotent-Replayed: true`, crediting nothing. The same key with a **different payload** returns `422 IDEMPOTENCY_KEY_MISMATCH`. "Same payload" = equal `distance_m`, equal `duration_seconds`, and `started_at` equal **as an instant** (`"…T07:30:00+01:00"` equals `"…T06:30:00Z"`). Keys are scoped per user. | CLAUDE.md; R4.3, R4.4, A-17, A-18 |
| R6.9 | **Duplicate-run guard**: a user cannot log two runs with the same `started_at` instant, even with different keys (two tabs, a new key after editing nothing). Unique `(user_id, started_at)`; violation → `409 RUN_ALREADY_LOGGED`, nothing persisted. Overlapping (non-identical) time ranges are **not** detected in Sprint 2 (S2-Q-5). | **[S2-A-5]** |
| R6.10 | **Time window** (checked against the DB's `now()` inside the transaction): `started_at >= now() - interval '30 days'` and `started_at + duration_seconds * interval '1 second' <= now() + interval '5 minutes'` (the run must have finished; 5 min tolerance for client clock skew). Violations → `400 VALIDATION_ERROR` with `fields.started_at`. | **[S2-A-6]** (S2-Q-3) |
| R6.11 | **Onboarding required**: a user with `is_onboarded = false` gets `409 ONBOARDING_INCOMPLETE` (same code as PATCH `/profile`), nothing persisted. | A-11 pattern; **[S2-A-7]** |
| R6.12 | **`runs` is immutable**: rows are only INSERTed; a trigger rejects UPDATE, DELETE and TRUNCATE with `RUN_IMMUTABLE`. `user_id` is `ON DELETE RESTRICT` (as `point_ledger`, Q-19). | CLAUDE.md append-only spirit; Deck p.2 "Every point traceable"; **[S2-A-8]** |
| R6.13 | Server is authoritative. The client may preview speed and points, but `points_awarded` and the speed decision always come from the server. Request fields such as `points`, `points_awarded`, `user_id`, `ledger_id` are ignored and never read. | §0 Identity; Mock "+20 PTS per km" |

### API contract — **POST `/api/runs`** (cookie `rr_session`)
```http
POST /api/runs
Content-Type: application/json
Idempotency-Key: 3b0e6f0c-6c1e-4f0a-9a52-8f9d3c1b2e77      (optional if provided in body)
```
```json
{ "distance_km": 5.25,
  "duration_seconds": 1800,
  "started_at": "2026-12-05T07:30:00+01:00",
  "idempotency_key": "3b0e6f0c-6c1e-4f0a-9a52-8f9d3c1b2e77" }
```
**201 Created**: a new run was stored and credited.
```json
{ "run": {
    "id": 7,
    "distance_km": 5.25,
    "duration_seconds": 1800,
    "started_at": "2026-12-05T06:30:00.000Z",
    "points_awarded": 105,
    "ledger_id": 58,
    "created_at": "2026-12-06T10:00:00.000Z" },
  "balance": 1355,
  "replayed": false }
```
- `balance` = settled `SUM(delta)` after the expiry pass and the credit, read inside the transaction.
- **200 OK (replay)**: `run` identical to the original (same `id`, `ledger_id`, `created_at`, `points_awarded`), `balance` = the **current** settled balance, `"replayed": true`, header `Idempotent-Replayed: true`.

| Status | code | When | Extra body fields | Side effects |
|---|---|---|---|---|
| 400 | `VALIDATION_ERROR` (+ `fields`) | R6.1 shape/range/type violations (`fields.distance_km`, `fields.duration_seconds`, `fields.started_at`); R6.10 time window (`fields.started_at`) | – | none |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | No key in body or header | – | none |
| 400 | `IDEMPOTENCY_KEY_INVALID` | Key breaks the format, or body and header keys differ | – | none |
| 400 | `MALFORMED_JSON` | Global handler (as built) | – | none |
| 401 | `UNAUTHENTICATED` | No valid `rr_session` | – | none |
| 409 | `ONBOARDING_INCOMPLETE` | `is_onboarded = false` (R6.11) | – | none (rolled back) |
| 409 | `RUN_ALREADY_LOGGED` | Another run of this user has the same `started_at` instant (R6.9) | – | none (rolled back) |
| 422 | `SPEED_LIMIT_EXCEEDED` | R6.3: `distance_m * 18 > duration_seconds * 125`. Message: "This run is faster than 25 km/h and can't be credited. No points were awarded." | `"speed_kmh"`: `Math.round(distance_m * 3.6 / duration_seconds * 100) / 100` (display only), `"max_speed_kmh": 25` | none; key not consumed |
| 422 | `IDEMPOTENCY_KEY_MISMATCH` | Key already used by this user for a different payload (R6.8) | – | none |
| 500 | `ROLLED_BACK` | Any unexpected error inside the transaction | – | none (rolled back) |

### Exact server algorithm (`src/server/runs.ts → logRun`; router mounted at `/api/runs`)
1. `requireSession` → `req.userId` (401).
2. Validate the body per R6.1/R6.2 (400 `VALIDATION_ERROR`, collect all field errors). Validate the key per R4.4 (400). Do not open a transaction yet. These checks are time-independent.
3. **Anti-cheat** (R6.3): if `distance_m * 18 > duration_seconds * 125` → 422 `SPEED_LIMIT_EXCEEDED`. No DB access.
4. **Fast-path replay** (outside a transaction): `SELECT … FROM runs WHERE user_id = $u AND idempotency_key = $k`. Found and payload equal (R6.8) → 200 replay (read current settled balance the same way as Sprint 1 deviation 4). Found and different → 422 `IDEMPOTENCY_KEY_MISMATCH`.
5. `BEGIN` (READ COMMITTED).
6. `SELECT is_onboarded FROM users WHERE id = $u FOR UPDATE` (§0 ledger write rule).
7. **Re-check idempotency inside the lock**: repeat step 4's SELECT. If found → `ROLLBACK` and return 200 or 422 as in step 4.
8. If `is_onboarded = false` → `ROLLBACK`, 409 `ONBOARDING_INCOMPLETE`.
9. Time window (R6.10) with the DB clock: `SELECT ($s::timestamptz >= now() - interval '30 days') AS not_too_old, ($s::timestamptz + make_interval(secs => $d) <= now() + interval '5 minutes') AS finished`. Either false → `ROLLBACK`, 400 `VALIDATION_ERROR` with `fields.started_at` ("Run must have started within the last 30 days." / "Run can't end in the future.").
10. Duplicate guard (R6.9): `SELECT 1 FROM runs WHERE user_id = $u AND started_at = $s::timestamptz`. Found → `ROLLBACK`, 409 `RUN_ALREADY_LOGGED`.
11. `applyExpiryAdjustments(userId)` (R3.4) in this transaction.
12. `points = Math.floor(distance_m / 50)`. `INSERT INTO point_ledger (user_id, delta, reason, expires_at) VALUES ($u, $points, 'run_credit', now() + interval '12 months') RETURNING id` → `ledger_id`.
13. Test seam `runHooks.afterLedgerInsert?.()` (in-process fault injection, same pattern as `redeemHooks`).
14. `INSERT INTO runs (user_id, distance_km, duration_seconds, started_at, points_awarded, ledger_id, idempotency_key) VALUES ($u, $distance_m::numeric / 1000, $d, $s::timestamptz, $points, $ledger_id, $k) RETURNING …`. On SQLSTATE 23505 for `idx_runs_user_idempotency` → `ROLLBACK`, replay (step 4). On 23505 for `idx_runs_user_started_at` → `ROLLBACK`, 409 `RUN_ALREADY_LOGGED`. (Both are defensive; the users lock makes them unreachable in practice.)
15. `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id = $u` → `balance`.
16. `COMMIT`. Return **201**.
17. Any other exception (including 23514 CHECK violations): `ROLLBACK`, release the client in `finally`, 500 `ROLLED_BACK`.

Static rule: the only statement touching `point_ledger` in `runs.ts` is the INSERT in step 12 (plus the SUM in step 15 and whatever `ledger.ts` does). The Sprint 1 grep gate stays green.

### DB changes (add to `src/server/schema.sql` after `point_ledger`)
```sql
CREATE TABLE IF NOT EXISTS runs (
  id                SERIAL       PRIMARY KEY,
  user_id           INT          NOT NULL REFERENCES users(id) ON DELETE RESTRICT,           -- as point_ledger (Q-19)
  distance_km       NUMERIC(6,3) NOT NULL
                      CONSTRAINT runs_distance_chk CHECK (distance_km >= 0.1 AND distance_km <= 250), -- positive (R6.1)
  duration_seconds  INT          NOT NULL
                      CONSTRAINT runs_duration_chk CHECK (duration_seconds > 0 AND duration_seconds <= 86400),
  started_at        TIMESTAMPTZ  NOT NULL,
  points_awarded    INT          NOT NULL
                      CONSTRAINT runs_points_chk CHECK (points_awarded > 0 AND points_awarded = FLOOR(distance_km * 20)),
  ledger_id         INT          NOT NULL CONSTRAINT runs_ledger_id_key UNIQUE
                      REFERENCES point_ledger(id) ON DELETE RESTRICT,
  idempotency_key   VARCHAR(128) NOT NULL
                      CONSTRAINT runs_idem_fmt CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- R6.3 anti-cheat, defence in depth: average speed <= 25 km/h  <=>  distance_km * 144 <= duration_seconds
  CONSTRAINT runs_speed_chk CHECK (distance_km * 144 <= duration_seconds)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_user_idempotency ON runs (user_id, idempotency_key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_user_started_at  ON runs (user_id, started_at);   -- R6.9; also serves per-user history by start time

-- R6.12: runs are immutable
CREATE OR REPLACE FUNCTION runs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'RUN_IMMUTABLE: % on runs is not allowed', TG_OP
    USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS runs_no_update_delete ON runs;
CREATE TRIGGER runs_no_update_delete BEFORE UPDATE OR DELETE ON runs
  FOR EACH ROW EXECUTE FUNCTION runs_immutable();
DROP TRIGGER IF EXISTS runs_no_truncate ON runs;
CREATE TRIGGER runs_no_truncate BEFORE TRUNCATE ON runs
  FOR EACH STATEMENT EXECUTE FUNCTION runs_immutable();
```
- **No change** to `users`, `sessions`, `login_attempts`, `point_ledger`, `reward_items`, `redemptions`.
- `runs_ledger_id_key` mirrors `redemptions_ledger_id_key`. The ledger row's `reason = 'run_credit'` is enforced by the app (a cross-table CHECK is not possible without a trigger; not required).
- Seed/demo `run_credit` rows without a `runs` row remain valid (the demo user's +1000). Nothing requires every `run_credit` to have a run.
- Constraint, index, function and trigger names above are exact; QA checks them.

### Acceptance criteria (each maps to a Vitest integration test on real PostgreSQL 16 via the Sprint 1 harness `tests/integration/helpers.ts`; new file `tests/integration/08-runs.test.ts`)
Fixture: an onboarded user (balance 250 from the welcome bonus) unless stated; `started_at` = `now() - 2 hours` unless stated; a fresh UUID key per request unless stated.

**Happy path and points**
- **AC-6.1** Given an onboarded user with balance 250, when they POST `{distance_km: 5.25, duration_seconds: 1800}`, then 201; `run.points_awarded = 105`; `balance = 355`; exactly one new `point_ledger` row `(delta=105, reason='run_credit', source_ledger_id NULL, expires_at ≈ created_at + 12 months)`; exactly one `runs` row with `distance_km = 5.250`, `duration_seconds = 1800`, `started_at` equal to the sent instant, `ledger_id` = that ledger row's id, `idempotency_key` = the sent key; response `started_at` is ISO-8601 UTC (`…Z`).
- **AC-6.2 (rounding)** Table-driven, one run each (distinct `started_at` such as `now() - 1 day - i minutes` so every run has ended, durations ≥ `distance_km * 144` s so each passes the gate, e.g. 250 km with 36000 s): `5.000 → 100`, `5.049 → 100`, `5.050 → 101`, `42.195 → 843`, `0.100 → 2`, `250 → 5000`. For each, `points_awarded` and the ledger `delta` equal the expected value, and `runs.points_awarded = FLOOR(distance_km*20)` in SQL.
- **AC-6.3 (ledger balance correctness)** Given a user with welcome bonus 250, after three accepted runs (100, 101, 843 points), one redemption (−600) and one rejected run (AC-6.5), the `balance` in the last response, `/auth/me`, `/profile` and an independent `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id = $u` are all `694`; the number of `run_credit` rows equals the number of `runs` rows for the user (3); `/profile` lists the run credits newest first with label "Run credit".

**Anti-cheat boundary**
- **AC-6.4 (exactly 25 km/h allowed)** `{10.000 km, 1440 s}` → 201, 200 points. Also `{5.000, 720}` → 201 and `{0.100, 15}` (24 km/h) → 201.
- **AC-6.5 (> 25 km/h rejected)** `{10.000 km, 1439 s}` → 422 `SPEED_LIMIT_EXCEEDED`, `speed_kmh = 25.02`, `max_speed_kmh = 25`; also `{0.100, 14}` → 422 and `{42.195, 3600}` → 422. For each: `runs` row count and `point_ledger` row count for the user unchanged, `SUM(delta)` unchanged.
- **AC-6.6 (rejection does not consume the key)** POST `{10.000, 1439}` with key K → 422; then POST `{10.000, 1440}` with the same K → 201.
- **AC-6.7 (DB gate)** A direct SQL INSERT into `runs` with `distance_km = 10.000, duration_seconds = 1439` (valid ledger_id) fails with `runs_speed_chk`; with `1440` it succeeds.

**Invalid input** (each → 400 `VALIDATION_ERROR` with the named `fields` key, and no `runs`/`point_ledger` rows written)
- **AC-6.8** `distance_km`: missing, `"5"` (string), `0`, `-1`, `0.099`, `250.001`, `5.0001` (4 decimals), `null` → `fields.distance_km`.
- **AC-6.9** `duration_seconds`: missing, `"1800"`, `0`, `-5`, `1800.5`, `86401` → `fields.duration_seconds`.
- **AC-6.10** `started_at`: missing, `"2026-12-05T07:30:00"` (no offset), `"2026-02-30T07:30:00Z"`, `"yesterday"`, more than 30 days ago, and a run whose end (`started_at + duration`) is more than 5 minutes in the future → `fields.started_at`. A body with several bad fields returns all of them in one `fields` object.
- **AC-6.11** No key → 400 `IDEMPOTENCY_KEY_REQUIRED`; key `"bad key!"` → 400 `IDEMPOTENCY_KEY_INVALID`; header key ≠ body key → 400 `IDEMPOTENCY_KEY_INVALID`. Extra fields `user_id: <other user>`, `points_awarded: 99999` are ignored: the run belongs to the session user and earns the computed points.
- **AC-6.12** Not onboarded → 409 `ONBOARDING_INCOMPLETE`, no rows written.

**Unauthenticated**
- **AC-6.13** No cookie, an unknown cookie, or an expired session → 401 `UNAUTHENTICATED` JSON envelope; no rows written.

**Idempotent resubmit**
- **AC-6.14 (sequential)** Same key and same payload sent 4× → one 201 then three 200 with `replayed: true`, header `Idempotent-Replayed: true`, and a `run` object identical to the 201's (`id`, `ledger_id`, `created_at`, `points_awarded`); exactly 1 `runs` row and 1 `run_credit` row; `balance` in every response equals SUM(delta).
- **AC-6.15 (instant equality)** Replaying the same key with `started_at` re-expressed in another offset (same instant) → 200 replay.
- **AC-6.16 (mismatch)** Same key, different `distance_km` (or `duration_seconds`, or `started_at` instant) → 422 `IDEMPOTENCY_KEY_MISMATCH`, nothing changes.
- **AC-6.17 (parallel)** Same key and payload, 10 parallel requests (separate connections; repeat ×5 on a fresh schema) → exactly one 201 and nine 200 replays with identical `run.id`; 1 `runs` row, 1 `run_credit` row.
- **AC-6.18 (per-user scope)** The same key used by two different users → 201 and 201, independent rows.
- **AC-6.19 (duplicate run, different keys)** Two sequential requests with the same `started_at` instant and different keys → 201 then 409 `RUN_ALREADY_LOGGED`; 5 parallel such requests → exactly one 201, four 409; 1 `runs` row, 1 credit.

**Atomicity and immutability**
- **AC-6.20 (rollback)** With `runHooks.afterLedgerInsert` throwing → 500 `ROLLED_BACK`; `runs` and `point_ledger` row counts and SUM unchanged; the same key then succeeds with 201.
- **AC-6.21 (concurrent different runs)** 5 parallel valid runs of one user with different keys and different `started_at` → five 201; final SUM = 250 + Σ points; each `runs.ledger_id` distinct and pointing at a `run_credit` row with matching `delta`.
- **AC-6.22 (expiry inside the run txn)** Given a back-dated unspent +100 earning whose `expires_at` has passed, when the user logs a 5.000 km run, then the same transaction inserts the −100 `expiry_adjustment` and the response `balance` = SUM(delta) (250 + 100 − 100 + 100 = 350).
- **AC-6.23 (immutability)** Direct SQL `UPDATE runs SET distance_km = 1`, `DELETE FROM runs`, `TRUNCATE runs` each raise `RUN_IMMUTABLE`; rows unchanged. Static gate: `grep -RniE "update\s+runs|delete\s+from\s+runs|truncate\s+runs" src/` returns nothing; the Sprint 1 `point_ledger` grep gate still returns nothing.
- **AC-6.24 (schema)** `ensureSchema()` twice on the same DB succeeds; the objects `runs`, `runs_distance_chk`, `runs_duration_chk`, `runs_points_chk`, `runs_speed_chk`, `runs_idem_fmt`, `runs_ledger_id_key`, `idx_runs_user_idempotency`, `idx_runs_user_started_at`, `runs_immutable()`, `runs_no_update_delete`, `runs_no_truncate` exist with these exact names.

### Edge cases
- Floating-point input such as `5.1` (5.1×1000 = 5099.999…) is accepted as 3 decimals by the R6.2 tolerance and becomes `distance_m = 5100`.
- A replay arriving after the 30-day window: step 4 (replay) runs before step 9 (window), so a committed run replays with 200 instead of failing validation.
- A rejected (422) run followed by the same key with a valid payload: 201 (R6.4).
- `started_at` with a non-UTC offset is stored as the instant; the response always shows UTC.
- A user whose balance is negative cannot exist (FIFO, R3.4); a run credit only increases it.
- Double-click on Submit: the client disables the button while in flight and reuses the key; the server is idempotent anyway.
- Pool hygiene: release the `pg` client on every path; `ROLLBACK` before release on error.
- Performance: `POST /api/runs` responds in < 500 ms (BRD §6 target applied to the new endpoint).

<a id="s2-ux-notes"></a>
### S2 UX notes (what UX must deliver next)
Presentational React 18 + TS + Tailwind components in `src/client/components/Runs/`, props and callbacks only (same rules as Sprint 1 UX deliverables), reusing `shared/` (`Button`, `TextField`, `Modal`, `Alert`, `Spinner`) and the existing tokens.
1. **Entry point**: a "Log a run" action on the Home/Profile dashboard and/or the `AppShell` nav. UX decides placement; state it.
2. **`RunLogForm`** (in a page or `Modal`):
   - Fields: distance (km, up to 3 decimals), duration (h / min / s inputs, converted to `duration_seconds`), start date + time (local picker; the client sends ISO-8601 **with the local offset**).
   - Client validators mirroring R6.1 and R6.10 added to `shared/validation.ts`; per-field errors keyed `distance_km`, `duration_seconds`, `started_at` (server `fields` map directly).
   - Live preview: average speed (km/h) and pace (min/km), and "You'll earn N PTS" with `N = Math.floor(distance_m / 50)`; when the preview speed is > 25 km/h, show an inline warning that the run will be rejected (submit stays enabled; the server decides).
3. **States**: idle; field errors; submitting (double-submit locked, `aria-busy`); network retry in progress; **success** ("+N PTS credited", new balance, run summary; identical for a 200 replay); **rejected** `SPEED_LIMIT_EXCEEDED` (show `speed_kmh` and the 25 km/h limit, "No points were awarded", let the user correct values); `RUN_ALREADY_LOGGED` ("You've already logged a run that started at this time"); `ONBOARDING_INCOMPLETE`; `ROLLED_BACK` / `NETWORK_ERROR` with "Try again" (reuses the key); `IDEMPOTENCY_KEY_MISMATCH` (generic error, should not occur in normal use).
4. **Balance update**: after success the `AppShell` balance pill and `BalanceCard` show the returned `balance`; the ledger list shows the new "Run credit" row on next load.
5. **Marketing copy**: Sprint 1 UX decision 3 replaced the "+20 PTS per km" pill because earning was out of scope. UX may restore it now.
6. **Notes for Dev** (UX to confirm in the props): generate the idempotency key at the first submit of a given set of values; reuse it for automatic retries and "Try again"; generate a **new** key when any field value changes or after success. Never render the key.
7. **Not in UX scope**: run history list, weekly-goal progress (stays the 0% placeholder), maps/GPS.

### Out of scope for Sprint 2
From **Deck p.6 NEXT** (deliberately deferred):
- **Activity sources sync** (Apple Health, Google Fit, phone GPS). Sprint 2 is **manual entry** only (S2-Q-4).
- **GPS-jump anti-cheat** (needs track points; Sprint 2 has only distance/duration). Only the average-speed gate (> 25 km/h) is in scope.
- **Object storage** (S3/MinIO for reward images, GPX tracks, voucher PDFs).
- **Data warehouse** (nightly ELT, `fact_runs`, `fact_points`, `fact_redemptions`, `dim_*`) and **BI dashboards** (retention, km per week, partner ROI).
- **Telemetry** (OpenTelemetry → Prometheus/Grafana, rollback-rate and 409 metrics, alerts on expiry job failures); scheduled expiry job.

Also out of scope:
- `GET /api/runs` (run history), editing or deleting runs, run detail in the ledger (`/profile` keeps label "Run credit", no run fields joined) (S2-Q-6).
- Real weekly-goal progress (stays 0% placeholder; S2-Q-6), daily/weekly earning caps, rate limiting, overlapping-run detection (S2-Q-5), storing rejected runs for audit (S2-Q-1).
- Sprint 1 carry-over backlog (not part of the PO's fixed Sprint 2 scope unless the PO adds it): QA not-covered items (Q14/AC-5.5 cross-user 404, AC-4.7, validation 400s, PATCH /profile, AC-5.2–5.4/5.12, component/browser tests, performance), Q-16, Q-17, Q-18, Q-28 placeholder catalog, product-name decision, npm audit findings.

### S2 Definition of Done
- [ ] AC-6.1 – AC-6.24 pass as Vitest integration tests on real PostgreSQL 16, stable across 3 consecutive runs; the Sprint 1 suite (54 tests) stays green.
- [ ] Component tests for every `RunLogForm` state in S2 UX notes.
- [ ] `schema.sql` applies idempotently; every object in "DB changes" exists with its exact name.
- [ ] Grep gates for `point_ledger` and `runs` are clean; all SQL parameterized; every error uses the JSON envelope.
- [ ] `npm run lint`, `npm test`, `npm run build` pass.
- [ ] QA signs off in this file; S2 open questions resolved or deferred by the PO.

### S2 Open questions / assumptions
| # | Question | BA default (used in this spec) |
|---|---|---|
| S2-Q-1 | Should rejected (> 25 km/h) runs be stored for audit/fraud review? | No. Nothing persisted [S2-A-3]. A `run_rejections` table can follow with telemetry. |
| S2-Q-2 | Rounding for fractional km: proportional floor (1 pt per full 50 m) vs whole km only (5.9 km → 100). | **RESOLVED (PO, 2026-12-06):** proportional floor, never round up (5.049 km → 100 PTS, 5.050 km → 101 PTS) [S2-A-4 confirmed]. |
| S2-Q-3 | Back-fill window and clock-skew tolerance. | 30 days back; end ≤ now + 5 min [S2-A-6]. |
| S2-Q-4 | Deck p.6 shows runs arriving from activity-source **sync**, but Sprint 2 accepts **manual** entry, which the speed gate alone cannot make cheat-proof (a runner can type any plausible distance). | **RESOLVED (PO, 2026-12-06):** risk of manual entry accepted for now. Do **not** build GPS / activity-source sync in Sprint 2. |
| S2-Q-5 | Should overlapping runs (different start times, intersecting ranges) be rejected? | Not in Sprint 2; only identical `started_at` is blocked [S2-A-5]. Overlap needs a `btree_gist` exclusion constraint. |
| S2-Q-6 | Should the 0% weekly-goal placeholder now use logged runs, and is a run history list wanted? | Not in Sprint 2. Natural Sprint 3 candidates. |
| S2-Q-7 | Limits 0.1–250 km and 1 s–24 h. | As stated [S2-A-1]. |
| S2-Q-8 | Should non-onboarded users be able to log runs? | No, 409 `ONBOARDING_INCOMPLETE` [S2-A-7]. |

<a id="s2-po-decisions"></a>
### S2 PO decisions (2026-12-06)
1. **Rounding (S2-Q-2):** accepted. `points_awarded = Math.floor(distance_m / 50)`; 5.049 km → 100 PTS, 5.050 km → 101 PTS. R6.5 and `runs_points_chk` stand as written.
2. **Manual entry risk (S2-Q-4):** accepted for now. The > 25 km/h average-speed gate is the only anti-cheat in Sprint 2.
3. **GPS sync:** not to be built in Sprint 2 (activity-source sync and GPS-jump checks stay out of scope).
4. **Pipeline:** Status set to READY FOR DEV. S2-Q-1, Q-3, Q-5 – Q-8 proceed with the BA defaults above.

Assumptions: **S2-A-1** input limits; **S2-A-2** integer-metre arithmetic; **S2-A-3** rejected runs not stored; **S2-A-4** floor rounding; **S2-A-5** unique `(user_id, started_at)`; **S2-A-6** time window; **S2-A-7** onboarding required; **S2-A-8** `runs` immutable via trigger, `ON DELETE RESTRICT`.

---
*Sprint 2 complete: QA passed and PO signed off (2026-12-06).*

<a id="s2-ux-deliverables"></a>
## S2 UX deliverables

**Owner:** UX · **Date:** 2026-12-06 · **Location:** `src/client/components/Runs/` (+ small, backward-compatible additions to `shared/`, `Dashboard/`, `Auth/`, `types.ts`, `constants.ts`, `index.ts`, `README.md`) · Nothing committed to git.

Same rules as Sprint 1: presentational React 18 + TS + Tailwind, props and callbacks only (no fetch, no global state, no router). Error props take the API envelope `{ code, error?, fields?, ...extra }` as-is; `NETWORK_ERROR` is the client-only code for a rejected fetch. The idempotency key is **never** a prop and never rendered. Codes and messages follow what Dev built in `src/server/runs.ts` / `src/server/validation.ts`.

### Files
| Path | Change |
|---|---|
| `Runs/RunLogForm.tsx` (new) | The form + every S2 state (`phase` state machine). Exports `RunLogForm`, `RunLogFormProps`, `RunLogPhase`. |
| `Runs/LogRunModal.tsx` (new) | `RunLogForm` inside `Modal` (bottom sheet on mobile), locked while busy. |
| `Runs/RunPreview.tsx` (new) | Avg speed, pace, "You'll earn N PTS", > 25 km/h warning. |
| `Runs/DurationField.tsx`, `Runs/StartDateTimeField.tsx` (new) | h / min / s group; local date + time group. |
| `Runs/RunSummary.tsx` (new) | Run summary on success. |
| `Runs/runErrorCopy.ts` (new) | `getRunErrorCopy(error)` → banner title/body/`canRetry` per code. |
| `shared/validation.ts` | Run validators and helpers (below). |
| `shared/format.ts` | `formatDistanceKm`, `formatDuration`, `formatPace`, `formatSpeedKmh`. |
| `types.ts` | `LoggedRun`, `RunLogResult`, `RunLogErrorCode`, `RunLogError` (`speed_kmh?`, `max_speed_kmh?`), `RunLogFormValues`, `RunPayload`. |
| `constants.ts` | `RUN_LIMITS` (mirror of the server's), `createRunLogFormValues(now?)`. |
| `shared/AppShell.tsx` | New optional `onLogRun`. |
| `Dashboard/ProfileHeader.tsx`, `Dashboard/WeeklyGoalProgress.tsx` | New optional `onLogRun` ("Log a run" button in the weekly-goal card); copy updated when present. Weekly goal stays the 0% placeholder. |
| `Auth/AuthScreen.tsx` | Marketing pill restored to the Mock's "+20 PTS / Per kilometre" (S2 UX note 5). |
| `index.ts`, `README.md` | Exports and props reference for `Runs/`. |

All new props on existing components are optional, so current views compile unchanged.

### Entry-point placement (decision)
1. **Dashboard (primary)**: a "Log a run" button in the Weekly running goal card header (`ProfileHeader onLogRun` → `WeeklyGoalProgress`), the exact spot of the Mock's "Log Sample 5km Run" button, with the line "Every logged run earns 20 PTS per km."
2. **AppShell (global)**: a volt "Log a run" button directly under the Available Points box in the desktop sidebar, and a compact indigo "+ Log run" button next to the balance pill in the mobile header (`AppShell onLogRun`). It is an **action, not a nav section**: `AppSection` is unchanged and the form opens as `LogRunModal` over whatever section is showing (Dashboard, Catalog or My Rewards).
3. Not on `BalanceCard` (it already has two actions; a third would crowd the card on mobile).

### Props: `RunLogForm` (and `LogRunModal`)
```ts
type RunLogPhase = 'idle' | 'submitting' | 'retrying' | 'success' | 'error';

interface RunLogFormProps {
  values: RunLogFormValues;                 // controlled; start with createRunLogFormValues()
  onChange: (values: RunLogFormValues) => void;
  phase: RunLogPhase;
  error?: RunLogError | null;               // read when phase === 'error'
  retryAttempt?: number;                    // phase 'retrying': "Attempt n of m"
  maxRetries?: number;
  result?: RunLogResult | null;             // read when phase === 'success' (201 or 200 replay)
  onSubmit: (payload: RunPayload) => void;  // only called with valid values; payload has NO key
  onTryAgain: () => void;                   // ROLLED_BACK / NETWORK_ERROR / INTERNAL_ERROR / MALFORMED_JSON
  onCancel?: () => void;
  onDone: () => void;                       // success "Done", onboarding "Close"
  onLogAnother?: () => void;                // success "Log another run"
  onCompleteOnboarding?: () => void;        // ONBOARDING_INCOMPLETE "Complete setup"
  now?: Date;                               // clock for validation/picker bounds (tests)
  className?: string;
}
// LogRunModalProps = Omit<RunLogFormProps, 'onCancel' | 'onDone' | 'className'> & { open: boolean; onClose: () => void }
// (Cancel, Done, Close, Escape, backdrop all call onClose; never while submitting/retrying.)

interface RunLogFormValues { distance_km: string; duration_h: string; duration_min: string; duration_s: string;
                             start_date: string /* YYYY-MM-DD local */; start_time: string /* HH:MM local */ }
interface RunPayload { distance_km: number; duration_seconds: number; started_at: string /* ISO-8601 + local offset */ }
interface RunLogResult { run: LoggedRun; balance: number; replayed: boolean }
interface RunLogError extends ApiError<RunLogErrorCode> { speed_kmh?: number; max_speed_kmh?: number }
```

### Client validation (`shared/validation.ts`; keys match the API `fields`)
| Key | Rule (mirrors R6.1 / R6.10 and Dev's `validation.ts`) | Message |
|---|---|---|
| `distance_km` | required; a number (`,` accepted as decimal separator); ≤ 3 decimals (trailing zeros ignored); 100 ≤ `distance_m` ≤ 250 000 | "Enter the distance in km." / "Enter a number of kilometres, like 5 or 5.25." / server's "Distance can have at most 3 decimal places." / server's "Distance must be between 0.1 and 250 km." |
| `duration_seconds` | h / min / s whole numbers (empty = 0, all empty = required); min and s 0–59 (UX rule, catches h/min swaps); total 1 … 86 400 | "Enter how long the run took." / "Use whole numbers for hours, minutes and seconds." / "Minutes and seconds must be between 0 and 59." / server's "Duration must be between 1 second and 24 hours." |
| `started_at` | date + time required and real; start ≥ now − 30 days; start + duration ≤ now + 5 min (client clock; the server re-checks with the DB clock) | "Enter the date and time your run started." / "Enter a valid date and time." / server's "Run must have started within the last 30 days." / server's "Run can't end in the future." |

Helpers: `validateRunLog(values, now?)`, `toRunPayload(values)` (`distance_km = distance_m / 1000`, integer `duration_seconds`, `started_at` via `toLocalISOWithOffset`, e.g. `2026-12-05T07:30:00+01:00`, DST-correct for that date), `getRunPreview(values)`, `runPointsFor(distance_m) = Math.floor(distance_m / 50)` (5.049 → 100, 5.050 → 101), `exceedsRunSpeedLimit(m, s) = m * 18 > s * 125` (identical to the server; exactly 25 km/h allowed), `parseDistanceInput`, `parseDurationInput`, `parseLocalStart`, `RUN_ERROR_MESSAGES`.

### States (S2 UX note 3)
| State | How it is driven | What the user sees |
|---|---|---|
| idle | `phase='idle'` | Distance (km), Duration (h / min / s), Start date + time (native pickers, bounds = last 30 days), live preview, Cancel + "Log run" |
| live preview | from `values` | Avg speed (2 decimals, rounded like the server's `speed_kmh`), pace (m:ss /km), "You'll earn N PTS". Above 25 km/h: amber warning "That's faster than 25 km/h … will be rejected and no points will be awarded"; earn shows 0 PTS; **submit stays enabled** |
| field errors | client errors on submit (focus moves to the first invalid field), or `phase='error'` + `VALIDATION_ERROR` with `fields` | inline errors under Distance / Duration group / Start group, `aria-invalid` |
| submitting | `phase='submitting'` | inputs and buttons disabled, form `aria-busy`, button "Logging run…", modal not dismissible, repeat submits ignored |
| retrying | `phase='retrying'` + `retryAttempt`/`maxRetries` | amber "Connection interrupted. Retrying safely… Attempt n of m. Your run will only be credited once." Locked |
| success | `phase='success'` + `result` (201 **or** 200 replay, rendered identically) | "+N PTS credited" (`run.points_awarded`), "New balance" (`result.balance`), run summary (distance, duration, start in local time, avg speed, pace), "Log another run" + "Done" |
| rejected `SPEED_LIMIT_EXCEEDED` | `phase='error'` | red banner "Run not credited: faster than 25 km/h. Your average speed was {speed_kmh} km/h. The limit is {max_speed_kmh} km/h. No points were awarded. Check the distance and duration, then submit again." Form stays editable |
| `RUN_ALREADY_LOGGED` | `phase='error'` | banner "Run already logged … No points were awarded. If this is a different run, change the start time." + the server message inline on the Start group |
| `ONBOARDING_INCOMPLETE` | `phase='error'` | own view "Finish setting up first", server message + "No points were awarded.", Close (+ "Complete setup" if `onCompleteOnboarding`) |
| `ROLLED_BACK` | `phase='error'` | "Your run wasn't saved … No points were awarded. Trying again is safe …" + **Try again** |
| `NETWORK_ERROR` | `phase='error'` | "We couldn't confirm your run … Trying again is safe …" + **Try again** (does not claim "no points", the request may have committed) |
| `INTERNAL_ERROR` / `MALFORMED_JSON` | `phase='error'` | generic server error + **Try again** |
| `IDEMPOTENCY_KEY_MISMATCH` (and `IDEMPOTENCY_KEY_REQUIRED` / `_INVALID`, unknown codes) | `phase='error'` | generic "Something went wrong. We couldn't log this run. No points were awarded. Check your run and submit again." No Try again |
| `UNAUTHENTICATED` | `phase='error'` | "Your session has expired" (the global 401 handler in `api.ts` normally unmounts the app first) |

Server errors appear as a banner at the top of the form that receives focus (`role="alert"`); the success heading and onboarding heading receive focus too.

<a id="s2-ux-wiring"></a>
### Wiring notes for Dev
**1. Container.** Create `src/client/views/LogRunContainer.tsx`, rendered **once** inside `MainApp` (`src/client/App.tsx`) so it works from every section:
```tsx
// MainApp
const [logRunOpen, setLogRunOpen] = useState(false);
const [lastRun, setLastRun] = useState<RunLogResult | null>(null);
<AppShell … onLogRun={() => setLogRunOpen(true)}>
  {section === 'dashboard' ? <DashboardView … onLogRun={() => setLogRunOpen(true)} lastRun={lastRun} /> : null}
  …
</AppShell>
<LogRunContainer open={logRunOpen} onClose={() => setLogRunOpen(false)}
  onLogged={(r) => { onBalance(r.balance); setLastRun(r); }}
  onCompleteOnboarding={/* optional: re-run GET /auth/me so App routes to onboarding */} />
```
`DashboardView` passes `onLogRun` to `ProfileHeader`.

**2. Container state.** `values` (`createRunLogFormValues()`), `phase`, `error: RunLogError | null`, `result: RunLogResult | null`, `retryAttempt`; refs `keyRef: { key: string; sig: string } | null` and `payloadRef: RunPayload | null`. `sig = \`${Math.round(p.distance_km * 1000)}|${p.duration_seconds}|${Date.parse(p.started_at)}\`` (the server's "same payload" definition, R6.8).

**3. Idempotency-key lifecycle (never rendered, never a prop).**
- `onSubmit(payload)`: if `keyRef` is null or `keyRef.sig !== sig(payload)` → `keyRef = { key: newIdempotencyKey(), sig }` (reuse `newIdempotencyKey()` from `CatalogView`, i.e. `crypto.randomUUID()` with the hex fallback). Set `payloadRef = payload`, then `send()`.
- Automatic retries inside `send()` and `onTryAgain()` → resend `payloadRef` with the **same** `keyRef.key`.
- `onChange(values)`: `setValues(values)`; `keyRef = null` (any field change = new key); if `phase === 'error'` → `phase = 'idle'`, `error = null` (this also removes the Try again banner, so Try again can only ever resend the unchanged payload).
- After success (201 or 200): `keyRef = null`, `payloadRef = null`.
- After `IDEMPOTENCY_KEY_MISMATCH`, `IDEMPOTENCY_KEY_REQUIRED` or `IDEMPOTENCY_KEY_INVALID`: `keyRef = null` (the next submit gets a fresh key).
- `onClose` / `onLogAnother`: reset `values = createRunLogFormValues()`, `phase = 'idle'`, `error = null`, `result = null`, `retryAttempt = 0`, `keyRef = null`, `payloadRef = null` (`onLogAnother` keeps the modal open). Closing after a `NETWORK_ERROR` and re-entering the same run gets a new key; if the first request had committed, the server answers `409 RUN_ALREADY_LOGGED` (R6.9), so it is still never double-credited.

**4. The call.** Same pattern as `CatalogView.send()`:
```ts
const { data } = await api<RunLogResult>('/api/runs', {
  method: 'POST',
  body: { ...payloadRef.current, idempotency_key: key },
  headers: { 'Idempotency-Key': key },
  timeoutMs: 15_000,
});
```
`phase = 'submitting'` before the first attempt. Up to `MAX_ATTEMPTS = 3`; on `ApiFailure` with code `NETWORK_ERROR` and attempts left: `phase = 'retrying'`, `retryAttempt = attempt`, back-off (800 ms × (attempt − 1)), retry with the same key. Pass `maxRetries={MAX_ATTEMPTS}`. Do not send `started_at` in UTC: send `payload.started_at` exactly as `toRunPayload` produced it.

**5. Response → props.**
| Response | Container action | Props |
|---|---|---|
| 201, or 200 with `replayed: true` | `onLogged(data)`; clear key/payload | `phase='success'`, `result=data` (do not branch on `replayed`; the UI is identical) |
| 400 `VALIDATION_ERROR` | keep key | `phase='error'`, `error=body` (`fields.distance_km` / `duration_seconds` / `started_at` show inline) |
| 422 `SPEED_LIMIT_EXCEEDED` | keep key (not consumed server-side; dropped anyway on the first edit) | `phase='error'`, `error=body` (`speed_kmh`, `max_speed_kmh` read from the body) |
| 409 `RUN_ALREADY_LOGGED` | keep key | `phase='error'`, `error=body` |
| 409 `ONBOARDING_INCOMPLETE` | – | `phase='error'`, `error=body`; optional `onCompleteOnboarding` |
| 500 `ROLLED_BACK`, `NETWORK_ERROR` after the last retry, 500 `INTERNAL_ERROR`, 400 `MALFORMED_JSON` | keep key and payload for Try again | `phase='error'`, `error=body`; `onTryAgain` resends with the same key |
| 422 `IDEMPOTENCY_KEY_MISMATCH`, 400 `IDEMPOTENCY_KEY_REQUIRED` / `_INVALID` | `keyRef = null` | `phase='error'`, `error=body` (generic copy) |
| 401 `UNAUTHENTICATED` | nothing (`api()` already calls the session-expired handler) | `phase='error'`, `error=body` |
Use `toApiError<RunLogError>(err)` for every failure (it creates a fresh object, so the banner focus effect re-runs).

**6. Balance updates (S2 UX note 4).** Use `result.balance` exactly as returned (never `old balance + points_awarded`; the server's expiry pass may have changed it).
- **AppShell pill**: `onLogged` → `onBalance(r.balance)` (already updates `session.balance`, which feeds `AppShell balance`).
- **BalanceCard**: `DashboardView` currently feeds it `profile.balance`. Add a `lastRun?: RunLogResult | null` prop; in a `useEffect` on `lastRun`: `setProfile(p => p ? { ...p, balance: lastRun.balance } : p)` immediately, then reload `GET /api/profile` **silently** (do not set `status='loading'` when already `ready`, so the card does not flash a skeleton) so `LedgerList` shows the new "Run credit" row. If the user is on Catalog/Wallet when logging, the dashboard loads fresh data on its next mount anyway.

**7. Render.**
```tsx
<LogRunModal open={open} onClose={reset+close} values={values} onChange={onChange} phase={phase} error={error}
  retryAttempt={retryAttempt} maxRetries={MAX_ATTEMPTS} result={result}
  onSubmit={onSubmit} onTryAgain={onTryAgain} onLogAnother={reset} onCompleteOnboarding={…} />
```

**8. Component tests (S2 DoD).** Pass `now={new Date('…')}` for deterministic window checks. Useful fixtures: 10.000 km + 0:24:00 → 25.00 km/h, no warning, 200 PTS; 10.000 km + 0:23:59 → warning, 25.02 km/h; 5.049 → 100 PTS; 5.050 → 101 PTS; `5.0001` → decimals error; start 31 days ago → "Run must have started within the last 30 days."

### Design decisions
1. The form lives in a modal (`LogRunModal`) so it can be opened from any section; `RunLogForm` also works on a page (`className` for padding; `onCancel` optional).
2. Distance is a text input with `inputMode="decimal"` (not `type="number"`), so the validator sees exactly what was typed (e.g. 4 decimals) and `,` decimals work on European keyboards.
3. Start is two native inputs (date + time) rather than `datetime-local`, for consistent browser support and clear "local time" labelling. Seconds are not collected (`HH:MM`, sent as `:00`).
4. Errors keep the form editable (unlike Sprint 1's terminal error view) so the user can correct a rejected run in place; only `ONBOARDING_INCOMPLETE` replaces the form.
5. The preview speed is never displayed as "25.00" for a run the server would reject (hairline case shown as 25.01); exactly 25 km/h shows "25.00 km/h" with no warning.
6. "+20 PTS / Per kilometre" pill restored on the auth brand panel (replacing "+250 PTS Welcome bonus"; the Create Account subtitle still mentions the +250 bonus).

### Not done / limits
- **Not type-checked or rendered**: UX has no shell access in this session, so `tsc --noEmit` / `npm run lint` / a browser check have not been run on the new files. Dev's first lint run is the first compile.
- No component tests written (S2 DoD item; Dev/QA owns tests).
- No change under `src/server/`, `tests/integration/` or `src/client/views/`/`App.tsx` (container wiring is Dev's).

<a id="s2-dev-deliverables"></a>
## S2 Dev deliverables

**Owner:** Dev · **Date:** 2026-12-06 · **Status:** READY FOR QA (on hold until PO approves): backend done, UI wired (see [Wiring pass](#s2-dev-wiring)) · Nothing has been committed to git.

**Scope delivered (PO decision: backend only):** the `runs` table and its DB objects, the > 25 km/h anti-cheat gate, and `POST /api/runs` with the full contract and the 17-step algorithm. **Not built** (out of scope for Dev this sprint): `RunLogForm` and any other change under `src/client/`, the client validators in `shared/validation.ts` (UX owns them; the server validators live in `src/server/validation.ts`), GPS or activity-source sync, `GET /api/runs`, run edit or delete, and `tests/integration/08-runs.test.ts` (QA owns it).

### Files changed
| Path | Change |
|---|---|
| `src/server/schema.sql` | E6 DDL inserted **after `point_ledger`**, verbatim from "DB changes": table `runs`; CHECKs `runs_distance_chk`, `runs_duration_chk`, `runs_points_chk`, `runs_speed_chk`, `runs_idem_fmt`; UNIQUE `runs_ledger_id_key` with FK to `point_ledger(id) ON DELETE RESTRICT`; FK `user_id → users(id) ON DELETE RESTRICT`; unique indexes `idx_runs_user_idempotency`, `idx_runs_user_started_at`; function `runs_immutable()`; triggers `runs_no_update_delete` and `runs_no_truncate` (`RUN_IMMUTABLE`). Header comment updated to E1–E6. |
| `src/server/runs.ts` (new) | `runsRouter` (`requireSession` on every route), `POST /` implementing steps 1–17, the `logRunInTransaction` helper (steps 6–15), and the `runHooks.afterLedgerInsert` test seam (same shape as `redeemHooks`: `(client) => Promise<void>`). |
| `src/server/app.ts` | Mounts `api.use('/runs', runsRouter)`. |
| `src/server/validation.ts` | Adds `RUN_LIMITS`, `parseDistanceKm` (R6.1/R6.2, returns integer `distance_m`), `durationSecondsError`, `parseStartedAt` (explicit offset required, real calendar date, normalized to a UTC ISO string), `validateRunInput` (collects all field errors), `exceedsSpeedLimit` (`distance_m * 18 > duration_seconds * 125`) and `runPoints` (`Math.floor(distance_m / 50)`). |
| `src/server/rewards.ts` | `readIdempotencyKey` is now **exported** so runs reuse the R4.4 key transport unchanged. There is no behaviour change for redeem (the Sprint 1 suite is green). |

### Implementation notes for QA
- **Order of checks:** field validation (400 `VALIDATION_ERROR`, every bad field in one `fields` object), then key (400 `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID`), then the speed gate (422 `SPEED_LIMIT_EXCEEDED` with `speed_kmh`, `max_speed_kmh: 25`; no DB access at all), then the fast-path replay, then the transaction.
- **Transaction:** `BEGIN` → `SELECT is_onboarded FROM users WHERE id=$1 FOR UPDATE` → in-lock key re-check → onboarding (409) → time window with the DB `now()` (400 `fields.started_at`) → duplicate `started_at` guard (409 `RUN_ALREADY_LOGGED`) → `applyExpiryAdjustments` → `INSERT … point_ledger … 'run_credit', now() + interval '12 months'` → `runHooks.afterLedgerInsert` → `INSERT INTO runs … $2::int::numeric / 1000 …` → `SUM(delta)` → `COMMIT` → 201. Any other error: `ROLLBACK`, 500 `ROLLED_BACK`; the client is released in `finally`. Only the users lock is taken (no `reward_items`).
- **Replays (fast path, in-lock, or the defensive 23505 on `idx_runs_user_idempotency`):** `ROLLBACK` first, then payload equality is checked (`distance_m`, `duration_seconds`, `started_at` as an epoch-ms instant). Equal: 200 with `replayed: true`, header `Idempotent-Replayed: true`, and `balance` = current settled balance (`settledBalance`, as Sprint 1 deviations 4/8). Different: 422 `IDEMPOTENCY_KEY_MISMATCH`.
- **Server-authoritative:** the body is read only for `distance_km`, `duration_seconds`, `started_at` and `idempotency_key`; `user_id`, `points_awarded`, `ledger_id` etc. are ignored.
- **Fault injection:** `import { runHooks } from 'src/server/runs.ts'`; set `runHooks.afterLedgerInsert = async () => { throw … }`, then reset it to `undefined`. Expected stderr: `[runs] rolled back: Error: …`.

### Deviations / interpretations (with reasons)
1. **`started_at` parsing details** (R6.1 leaves them open): the format is `YYYY-MM-DDTHH:MM[:SS[.f{1,3}]]` + `Z` or `±hh:mm`. Only an uppercase `T` and `Z` are accepted. Hour 24, a second of 60 (leap second), an offset hour > 23 and offset minutes > 59 are rejected. The validated instant is passed to SQL as a normalized UTC ISO string (`$n::timestamptz`), so PostgreSQL never parses the client's offset text.
2. **Pre-DB sanity bounds on `started_at`:** an instant before 2000-01-01Z returns the R6.10 message "Run must have started within the last 30 days.", and an instant after 9000-01-01Z returns "Run can't end in the future." Both are 400 `VALIDATION_ERROR` with `fields.started_at`, as the DB check would give. The bounds keep JS `Date.UTC` year 0–99 mapping and out-of-range `timestamptz` years from turning into 500s. The authoritative 30-day / +5 min window still uses the DB clock inside the transaction (step 9).
3. **Validation order:** when both the fields and the key are bad, `VALIDATION_ERROR` wins (same order as redeem). The ticket lists both in step 2 without an order.
4. **Defensive 401:** if the session is valid but the `users` row is missing at step 6 (unreachable: `ON DELETE RESTRICT`/`CASCADE` on sessions), the response is 401 `UNAUTHENTICATED`.
5. **Messages** not fixed by the ticket: `ROLLED_BACK` "The run could not be saved. No points were awarded."; `RUN_ALREADY_LOGGED` "You've already logged a run that started at this time."; `ONBOARDING_INCOMPLETE` "Please complete onboarding before logging a run."; `IDEMPOTENCY_KEY_MISMATCH` "This idempotency key was already used for a different run." `SPEED_LIMIT_EXCEEDED` uses the ticket's message verbatim.
6. **`readIdempotencyKey` exported** from `rewards.ts` rather than duplicated, so the key rules for runs and redeem cannot drift.

No deviation from the DDL: the object names, constraints and placement are exactly as in "DB changes".

### Verification results (actual, 2026-12-06)
| Check | Result |
|---|---|
| Schema idempotency (dev DB `rr-dev-pg`, PostgreSQL **16.15**, `running_rewards`) | `ensureSchema()` run twice: both OK. Catalog: constraints `runs_distance_chk, runs_duration_chk, runs_idem_fmt, runs_ledger_id_fkey, runs_ledger_id_key, runs_pkey, runs_points_chk, runs_speed_chk, runs_user_id_fkey`; indexes `idx_runs_user_idempotency, idx_runs_user_started_at, runs_ledger_id_key, runs_pkey`; triggers `runs_no_truncate, runs_no_update_delete`; function `runs_immutable`; FKs `ledger_id → point_ledger(id) ON DELETE RESTRICT`, `user_id → users(id) ON DELETE RESTRICT`. |
| `npm run lint` (= typecheck, client + server) | **exit 0**, zero errors |
| `npm run build` | **exit 0** (server via `tsc` plus `schema.sql` copy; client via Vite; the existing > 500 kB chunk warning only) |
| `npm test` | **exit 0**, "No test files found" (unchanged; integration suites are excluded) |
| Sprint 1 integration suite (`npm run test:integration`, `rr-qa-pg` PG 16.15, `rr_test`) | **7 files, 54 passed / 0 failed** (45.5 s) |
| Grep gates | `grep -RniE "update\s+runs\|delete\s+from\s+runs\|truncate\s+runs" src/` and the `point_ledger` gate: **no matches** for either |
| Manual smoke test of `POST /api/runs` (throwaway script **outside the repo**; in-process `createApp()` on an ephemeral port, real TCP, `rr_test` reset first) | **66 passed / 0 failed** |

Smoke coverage (by AC; this is not a substitute for QA's suite):
- 6.1: 5.25 km / 1800 s gives 201, 105 PTS, balance 355, the ledger row fields, a UTC `started_at`, and the injected `user_id`/`points_awarded` ignored.
- 6.2: 5.000 → 100, 5.049 → 100, 5.050 → 101, 42.195 → 843, 0.100 → 2, 250 → 5000, 5.1 → 102.
- 6.4: 10 km / 1440 s gives 201 with 200 PTS; 0.1 km / 15 s gives 201.
- 6.5: 10 km / 1439 s gives 422 with `speed_kmh` 25.02 and `max_speed_kmh` 25; 0.1/14 and 42.195/3600 give 422. Ledger and runs counts and SUM are unchanged.
- 6.6: a key rejected with 422 is then accepted with 201.
- 6.7: the `runs_speed_chk` DB gate fails at 1439 and succeeds at 1440.
- 6.8 – 6.10: every listed bad input gives 400 with the right `fields` key, including the multi-field case, 31 days old, start in the future, and an end more than 5 min in the future.
- 6.11: no key, a bad key, and header ≠ body all give 400; a header-only key gives 201.
- 6.12: 409 `ONBOARDING_INCOMPLETE`, no rows.
- 6.13: no cookie or an unknown cookie gives 401.
- 6.14: sequential replay ×3 with an identical `run`, the header, and 1 row.
- 6.15: the same instant in a +01:30 offset replays.
- 6.16: 422 mismatch.
- 6.17: 10 parallel same-key requests ×5 give 1×201 + 9×200, one `run.id`, 1 run, 1 credit.
- 6.18: the same key for two users gives 201/201.
- 6.19: sequential 201 then 409; 5 parallel give 1×201 + 4×409.
- 6.20: the hook gives 500 `ROLLED_BACK` with nothing persisted; the same key then gives 201.
- 6.21: 5 parallel different runs give 5×201 with SUM correct.
- 6.22: an expired +100 inside the run transaction gives balance 350 and one −100 adjustment.
- 6.23: UPDATE, DELETE and TRUNCATE all raise `RUN_IMMUTABLE`.

**Not verified:**
- AC-6.3 (the combined run and redemption balance walk), the 30-day boundary at the exact edge, and the performance target (< 500 ms) were not measured.
- No browser or UI checks, because there is no UI.
- The smoke run reset `rr_test` on the QA container, which every QA run does anyway.

### Notes for UX (wiring `RunLogForm`)
- `POST /api/runs` with `credentials: 'include'`. CORS already allows `Idempotency-Key` and exposes `Idempotent-Replayed`.
- On 201 or 200 replay, use `body.balance` for the balance pill and `body.run.points_awarded` for "+N PTS".
- Error `fields` keys match the input names: `distance_km`, `duration_seconds`, `started_at`.
- Send `started_at` with the browser's local offset, e.g. `2026-12-05T07:30:00+01:00`. The server rejects naive timestamps.

<a id="s2-dev-wiring"></a>
### Wiring pass (UI → `POST /api/runs`, 2026-12-06)
**Owner:** Dev · Nothing committed to git. No change under `src/server/` (no server bug found).

#### Files changed
| Path | Change |
|---|---|
| `src/client/views/LogRunContainer.tsx` (new) | Container for `LogRunModal`. Owns `values`, `phase`, `error`, `result`, `retryAttempt`; refs `keyRef: { key, sig }` (sig = `distance_m|duration_seconds|epoch ms of started_at`), `payloadRef`, `phaseRef` (synchronous double-submit guard) and `genRef` (responses that arrive after a reset are ignored). `POST /api/runs` with `{ ...payload, idempotency_key }` + `Idempotency-Key` header, 3 attempts, 15 s timeout, network failures retried with the same key after 800 ms × (attempt − 1), `retrying` phase. 201 and 200 replay → `success` + `onLogged`; key/payload cleared. Any field change → key dropped, `error` → `idle`. `IDEMPOTENCY_KEY_*` → key dropped. Close / "Log another run" → full reset. |
| `src/client/views/idempotency.ts` (new) | `newIdempotencyKey()` moved out of `CatalogView` (identical code) so both views share it. |
| `src/client/views/CatalogView.tsx` | Imports `newIdempotencyKey` from `./idempotency` (local copy removed). No behaviour change. |
| `src/client/App.tsx` | `MainApp`: `logRunOpen` + `lastRun` state; `AppShell onLogRun`; `DashboardView onLogRun` + `lastRun`; `<LogRunContainer>` rendered once next to `AppShell`; `onLogged` → `onBalance(r.balance)` (AppShell pill = server balance) + `setLastRun(r)`; `onCompleteOnboarding` → new `onReloadSession` prop = App's `loadMe()` (re-reads `/auth/me`, App routes to `OnboardingView`). |
| `src/client/views/DashboardView.tsx` | New props `onLogRun` (→ `ProfileHeader onLogRun`) and `lastRun`. On a new `lastRun`: `profile.balance = lastRun.balance` at once, then `load(true)` (quiet: no `loading` skeleton, failures ignored) so `LedgerList` shows the new "Run credit" row. The `lastRun` present at mount is skipped (the mount load already covers it). |

#### UX compile fixes
**None needed.** `npm run lint` (tsc on all of `src/client`, which includes `components/Runs/`) and `npm run build` both passed on the UX code exactly as delivered. No UX file was edited in this pass.

#### Verification results (actual, 2026-12-06)
| Check | Result |
|---|---|
| `npm run lint` before wiring (UX code as delivered) | exit 0, zero errors |
| `npm run lint` after wiring | exit 0, zero errors |
| `npm run build` after wiring | exit 0 (the existing > 500 kB chunk warning only) |
| `npm test` | exit 0, "No test files found" (unchanged) |
| Sprint 1 integration suite (`npm run test:integration`, `rr-qa-pg`, `rr_test`) | **7 files, 54 passed / 0 failed** (44.0 s) |
| UI ↔ real API wiring check (throwaway script kept **outside the repo**; not the S2 test suite) | **2/2 scenarios passed**, see below |

Wiring check setup: the real `<App />` rendered in jsdom (Vitest + Testing Library), against a separate real API process (`tsx src/server/index.ts`, port 4100, `rr_test` reset first; the docker stack on :4000 was not touched). A `fetch` wrapper kept the `rr_session` cookie and recorded each `/api/runs` request; for the network cases it let the request reach the server and then dropped the response. Each step also asserted DB rows. Results:
1. Valid run (Dashboard "Log a run"; 3 entry points found: sidebar, mobile header, weekly-goal card): preview "105 PTS"; request `{"distance_km":5.25,"duration_seconds":1800,"started_at":"2026-12-06T17:18:00+05:30"}` + key, header key = body key → **201**; "+105 PTS credited", New balance 355; after Done the pill and BalanceCard show 355 and the "Run credit" row appears; DB SUM 355, 1 run, 1 credit. Key not in the DOM.
2. 10 km in 0:23:59: preview warning shown → **422 SPEED_LIMIT_EXCEEDED**, `speed_kmh` 25.02; banner "Your average speed was 25.02 km/h. The limit is 25 km/h. No points were awarded. …"; DB unchanged.
3. Field change after that error: banner cleared at once (idle); resubmit at 0:24:00 used a **new key** → 201, +200, balance 555.
4. "Log another run" (form reset): first response dropped → "Retrying safely… Attempt 2 of 3" → same key → **200 replay** → success "+100 PTS", balance 655; DB 3 runs / 3 credits (no double credit).
5. All 3 responses dropped → "We couldn't confirm your run" + Try again → same key → 200 replay → success (+60); requests 201(lost), 200(lost), 200(lost), 200, one key; DB 4 runs.
6. Same start instant as run 1, different distance → **409 RUN_ALREADY_LOGGED** banner.
7. Simulated `422 IDEMPOTENCY_KEY_MISMATCH` (mocked response): generic banner, no Try again; resubmitting identical values used a **new key** → 201 (+80).
8. Re-submitting the same rejected (> 25 km/h) values without editing reused the same key (not consumed server-side) → 422 again.
9. Final: DB SUM 795, 5 runs, 5 credits, 5 "Run credit" rows on screen; pill and card 795; no UUID anywhere in the DOM.
10. `is_onboarded` set to false in the DB after the dashboard loaded → **409 ONBOARDING_INCOMPLETE** view "Finish setting up first"; "Complete setup" closed the modal, re-read `/auth/me` and App showed onboarding; no points.

**Not verified:** no real browser (no Playwright/Puppeteer installed), so no visual/layout, mobile bottom-sheet or focus check in a real engine; the 15 s timeout path (the jsdom `AbortSignal` is not accepted by Node's `fetch`, so the wrapper dropped the signal); `500 ROLLED_BACK` from the UI (the fault hook is in-process only); `VALIDATION_ERROR` returned by the server (client validation stops those first); 401 mid-modal.

#### Deviations from the wiring notes
1. `newIdempotencyKey()` moved to `views/idempotency.ts` instead of being exported from `CatalogView` (same code, shared by both views).
2. Added a `phaseRef` double-submit guard and a `genRef` generation counter (stale responses after a reset are ignored). Neither changes the documented behaviour.
3. `onTryAgain` with no key (cannot happen in normal use, since Try again is only offered for errors that keep the key) creates one for the stored payload instead of doing nothing.
4. "Complete setup" closes and resets the modal, then calls `onCompleteOnboarding` (App `loadMe()`).

#### Observations for UX / PO (not changed)
- **Catalog balance:** `CatalogView` keeps its own `balance` state, so if a run is logged while on Catalog, the catalog's affordability ("Need N more points") stays stale until the catalog reloads (the pill is correct; the server stays authoritative on redeem). The wiring notes only cover Dashboard; a small follow-up could pass `lastRun` to `CatalogView` as well.
- In the onboarding-incomplete view the modal's visually hidden title and the visible `h3` both read "Finish setting up first" (announced twice by screen readers).
- In MainApp, a user whose `is_onboarded` flips to false is normally routed to onboarding by the next `/profile` load, before the modal can be used; the 409 view is a fallback.

### Follow-up fixes before QA (PO request, 2026-12-06)
1. **Stale catalog balance: fixed.** `CatalogView` takes a new optional `lastRun` prop (passed from `MainApp`). When a run is logged while the catalog is open, its local balance is set to the run's returned `balance` (never old + points), so the "Need N more points" figures and item detail update. The `lastRun` present at mount is ignored, because the catalog fetches a fresher balance on load.
2. **Duplicate screen-reader heading: fixed.** In `LogRunModal`, the onboarding-incomplete view keeps the dialog's screen-reader-only title as "Log a run"; the visible `h3` "Finish setting up first" is now the only place that text appears.
- Verification: `npm run lint` exit 0, `npm run build` exit 0 (existing >500 kB chunk warning only). Client-only changes; the integration suite was not re-run for this step (QA re-runs it).

<a id="s2-qa-results"></a>
## S2 QA results

**Owner:** QA · **Date:** 2026-12-06 · **Verdict:** **QA PASSED** (awaiting PO sign-off). **No product bugs found.** Code under test: commit `3e3455b` on `master`. No product code was changed. Nothing has been committed to git.

### Environment
- Same disposable DB as Sprint 1: `rr-qa-pg` (official `postgres:16`, PostgreSQL 16.15), `postgres://postgres:postgres@127.0.0.1:55432/rr_test`, fsync off (throwaway instance only). Harness unchanged: `tests/integration/helpers.ts` (real `createApp()` on an ephemeral port, real TCP per request, schema recreated per test).
- Component tests: Vitest 2.1.9 + jsdom 25 + Testing Library (React 16, user-event 14, jest-dom 6), all already in `devDependencies`. They run under `npm test` (`vite.config.ts` already includes `tests/**/*.test.{ts,tsx}`). The file opts in with `// @vitest-environment jsdom`. No config change was needed.

### New files
| File | Tests | What it covers |
|---|---|---|
| `tests/integration/08-runs.test.ts` | 28 | AC-6.1 – AC-6.24, the 30-day / +5 min window edge, a lock barrier, and performance |
| `tests/components/RunLogForm.test.tsx` | 43 | Every `RunLogForm` / `LogRunModal` state in S2 UX note 3 and in the UX "States" table, with a pinned `now` |

### Results (real output)
| Command | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| `npm run test:integration` (8 files) | **82 passed / 0 failed**, 49.6 s | **82 / 0**, 50.1 s | **82 / 0**, 49.6 s |
| of which `08-runs.test.ts` | 28 / 28 | 28 / 28 | 28 / 28 |
| of which Sprint 1 files 01–07 | 54 / 54 (2 + 5 + 12 + 9 + 14 + 8 + 4) | 54 / 54 | 54 / 54 |
| `npm test` (component) | **43 passed / 0 failed** | 43 / 0 | 43 / 0 |
| `npm run lint` | exit 0 | – | – |
| `npm run build` | exit 0 (only the existing > 500 kB chunk warning) | – | – |
| Grep gates (`runs`, `point_ledger`) over `src/` | no matches (grep exit 1) | – | – |
| Type-check of the new test files (throwaway tsconfig, scratch dir; the test files are not in `tsconfig*.json`) | 0 errors | – | – |

All three runs were consecutive and stable, with no flakes and no retries. Races repeat ×5 on a fresh schema in every run. The `[runs] rolled back: Error: QA injected fault …` line on stderr is expected (AC-6.20).

### Per-AC results (`08-runs.test.ts`)
| AC | Test (summary) | Result |
|---|---|---|
| 6.1 | 5.25 km / 1800 s with a `+01:00` input offset: 201, 105 PTS, balance 355; one ledger row (`run_credit`, `source_ledger_id` NULL, `expires_at = created_at + 12 months` exactly); one runs row (`5.250`, 1800, same instant, `ledger_id`, key); response `started_at` is `…Z`; no replay header | PASS |
| 6.2 | 5.000→100, 5.049→100, 5.050→101, 42.195→843, 0.100→2, 250→5000, and 5.1→102 (float edge case). Each `points_awarded` = ledger `delta`, and SQL `points_awarded = FLOOR(distance_km*20)` holds | PASS |
| 6.3 | 250 + 100 + 101 + 843 − 600 (redemption), plus 2 rejected runs: redeem response balance, `/auth/me`, `/profile` and SQL `SUM(delta)` are all **694**; 3 `run_credit` rows = 3 runs; `/profile` lists credits newest first, labelled "Run credit" | PASS |
| 6.4 | 10/1440 (exactly 25.00) → 201 with 200 PTS; 5/720 → 201; 0.1/15 → 201 | PASS |
| 6.5 | 10/1439 → 422 `SPEED_LIMIT_EXCEEDED`, `speed_kmh` **25.02**, `max_speed_kmh` 25, exact ticket message; 0.1/14 → 25.71; 42.195/3600 → 42.2. Runs count, ledger count and SUM unchanged after each | PASS |
| 6.6 | Same key: 10/1439 → 422, then 10/1440 → 201 | PASS |
| 6.7 | Direct INSERT with 10.000 / 1439 fails on `runs_speed_chk`; with 1440 it succeeds | PASS |
| 6.8 | distance missing, `"5"`, 0, −1, 0.099, 250.001, 5.0001, null, `true`, `[5]`, `{}` → 400 `fields.distance_km`; no rows | PASS |
| 6.9 | duration missing, `"1800"`, 0, −5, 1800.5, 86401, null → 400 `fields.duration_seconds`; no rows | PASS |
| 6.10 | started_at missing, naive, `2026-02-30…Z`, `"yesterday"`, 31 days ago, a number, and an end more than 5 min in the future → 400 `fields.started_at` with the exact R6.10 messages. A body with 3 bad fields returns all 3 keys | PASS |
| 6.10 edge | Against the DB `now()`: start at 30 d − 60 s → 201; 30 d + 60 s → 400; end at now + 4 min → 201; end at now + 6 min → 400 | PASS |
| 6.11 | No key → `IDEMPOTENCY_KEY_REQUIRED`; `"bad key!"` → `IDEMPOTENCY_KEY_INVALID`; empty, 129 chars and non-ASCII keys → 400; header ≠ body → `IDEMPOTENCY_KEY_INVALID`; header-only key → 201 (key stored); injected `user_id` (another user), `points_awarded: 99999`, `points`, `ledger_id` are ignored | PASS |
| 6.12 | Not onboarded → 409 `ONBOARDING_INCOMPLETE`; 0 runs, 0 ledger rows | PASS |
| 6.13 | No cookie, unknown cookie, expired session → 401 `UNAUTHENTICATED` JSON envelope; nothing written | PASS |
| 6.14 | Same key and payload ×4 → [201, 200, 200, 200]; replays have `replayed: true`, `Idempotent-Replayed: true` and a `run` deep-equal to the 201's; 1 run, 1 credit; every `balance` = SUM | PASS |
| 6.15 | Replays with the same instant written as `Z` without ms, `-05:00`, `+05:30` and `+01:30`, plus a header-only key → 200 with the same `run.id` | PASS |
| 6.16 | Same key with a different distance (5.251), duration (1801) or instant (+1 s) → 422 `IDEMPOTENCY_KEY_MISMATCH`; nothing changes | PASS |
| 6.17 | 10 parallel same-key requests ×5 (fresh schema each) → 1×201 + 9×200 replays, one `run.id`, 1 run, 1 credit, SUM 355 | PASS |
| 6.17 barrier | A test connection holds the `users` row lock; **10 requests were seen blocked on it at the same time** in `pg_stat_activity`; on release → 1×201 + 9×200, 1 run (proves the in-lock re-check) | PASS |
| 6.18 | The same key for two users, in parallel → 201 / 201, independent rows and balances | PASS |
| 6.19 | Same instant (second request uses another offset), different keys → 201 then 409 `RUN_ALREADY_LOGGED`; 5 parallel ×5 → 1×201 + 4×409, 1 run, 1 credit | PASS |
| 6.20 | `runHooks.afterLedgerInsert` throws → 500 `ROLLED_BACK` (no stack); runs and ledger counts (user and global) and SUM unchanged; the same key then → 201, balance 355 | PASS |
| 6.21 | 5 parallel different runs ×5 → 5×201; points [20, 50, 100, 200, 422]; SUM = 250 + Σ; 5 distinct `ledger_id`s, each a `run_credit` row of the same user with `delta = points_awarded` | PASS |
| 6.22 | Back-dated unspent +100 (expired) → one −100 `expiry_adjustment` (`source_ledger_id` = that row); balance **350** = SUM. The adjustment, credit and run share the same `created_at` (`now()` is constant per transaction, so they were written in one transaction). A later `/auth/me` adds nothing | PASS |
| 6.23 | UPDATE, DELETE and TRUNCATE on `runs` → `RUN_IMMUTABLE`, rows byte-identical; deleting the user fails (RESTRICT). Static gates (in the test and via `grep -RniE` on `src/`): no matches for `runs` or `point_ledger` | PASS |
| 6.24 | `ensureSchema()` ×2 more on an existing schema succeeds. Exact names exist: CHECKs `runs_distance_chk`, `runs_duration_chk`, `runs_points_chk`, `runs_speed_chk`, `runs_idem_fmt`; UNIQUE `runs_ledger_id_key`; unique indexes `idx_runs_user_idempotency (user_id, idempotency_key)` and `idx_runs_user_started_at (user_id, started_at)`; function `runs_immutable`; triggers `runs_no_truncate`, `runs_no_update_delete`; both FKs `ON DELETE RESTRICT`. A run then logs with 201 | PASS |
| Perf | 10 sequential POSTs: median 21.7 / 22.4 / 24.9 ms and max 24.0 / 28.6 / 26.7 ms across the 3 runs (target < 500 ms). AC-6.1's single request was also asserted < 500 ms | PASS |

### Component tests (`tests/components/RunLogForm.test.tsx`, 43 tests)
| State (S2 UX note 3) | Covered by | Result |
|---|---|---|
| idle | All inputs enabled; picker bounds `min 2026-11-06` / `max 2026-12-06` from `now`; Cancel + "Log run"; preview placeholders | PASS |
| live preview | 10 km in 24:00 → "25.00 km/h", "2:24 /km", "200 PTS", no warning. 10 km in 23:59 → warning, 25.02 km/h, "0 PTS", submit still enabled (and it submits). 5.049 → 100, 5.050 → 101, 42.195 → 843, 0.1 → 2 PTS. Typing with `,` as the decimal separator updates the preview | PASS |
| field errors (client) | Empty submit: 3 required messages, `aria-invalid`, focus on Distance, no `onSubmit`. 5.0001 (decimals), 250.001 (range), "five", minutes 75, start 31 days ago ("Run must have started within the last 30 days."), end in the future: each gives the exact message, focus on the first invalid group | PASS |
| field errors (server `VALIDATION_ERROR`) | `fields` shown inline under all 3 groups with `aria-invalid`, no banner | PASS |
| valid submit | Payload is exactly `{distance_km: 5.25, duration_seconds: 1800, started_at: "2026-12-06T07:30:00±hh:mm"}` (same instant as local 07:30), **no key**. 10 km / 24:00 is submitted | PASS |
| submitting | Form `aria-busy`, all inputs and Cancel disabled, "Logging run…" disabled + `aria-busy`, repeated submit events ignored | PASS |
| retrying | "Connection interrupted. Retrying safely…", "Attempt 2 of 3. Your run will only be credited once.", locked, submit ignored | PASS |
| success | "+105 PTS credited" (focused), "New balance" 1,355, run summary (distance, duration, started, 10.50 km/h, pace), "Log another run" and "Done" callbacks. **A 200 replay renders byte-identical HTML** to the 201 | PASS |
| `SPEED_LIMIT_EXCEEDED` | Banner "Run not credited: faster than 25 km/h … Your average speed was 25.02 km/h. The limit is 25 km/h. No points were awarded."; banner focused; form editable; no Try again | PASS |
| `RUN_ALREADY_LOGGED` | Banner + the server message inline once on the Start group (`aria-invalid`); no Try again | PASS |
| `ONBOARDING_INCOMPLETE` | Own view; heading "Finish setting up first" focused; message + "No points were awarded."; Close → `onDone`, Complete setup → `onCompleteOnboarding`; only Close when that prop is absent | PASS |
| `ROLLED_BACK` | "Your run wasn't saved", "No points were awarded.", "Trying again is safe"; Try again → `onTryAgain` | PASS |
| `NETWORK_ERROR` | "We couldn't confirm your run", Try again; does **not** say "No points" | PASS |
| `INTERNAL_ERROR`, `MALFORMED_JSON` | "Something went wrong on our side" + Try again | PASS |
| `IDEMPOTENCY_KEY_MISMATCH` / `_REQUIRED` / `_INVALID` / unknown code | Generic "Something went wrong … No points were awarded. Check your run and submit again.", no Try again, form editable | PASS |
| `UNAUTHENTICATED` | "Your session has expired" | PASS |
| editing after an error | Calls `onChange` (the container then resets to idle and drops the key) | PASS |
| `LogRunModal` | Closed renders nothing. Idle: dialog named "Log a run" with the "Earn 20 PTS …" description; Cancel, Escape and the close button each call `onClose`. Submitting/retrying: no close button, Escape ignored. Success: dialog named "Run logged", Done → `onClose` | PASS |
| **Onboarding view announced once** | Dialog accessible name is **"Log a run"** (not "Finish setting up first"); "Finish setting up first" appears **exactly once** in `document.body` and as exactly one heading; Close and Complete setup work (verifies Dev follow-up fix 2) | PASS |
| Key never rendered | No UUID in the DOM in the idle, success or error views | PASS |

Three test bugs were fixed while writing these tests (my selectors; no product change): a regex also matched the neutral hint "Runs faster than 25 km/h aren't credited."; the success `h3` has `role="status"`, so it is queried by text, not by role heading; and the alert title and body are adjacent without a space.

### Bugs found
**None** (no product bug: every failure was one of the test bugs above, and all were fixed in the tests).

Observations (not bugs, for UX/PO):
1. **Success heading semantics:** in `RunLogForm.tsx` the success `h3` ("+N PTS credited") has `role="status"`, which replaces its heading role, so screen-reader heading navigation will not find it. It is focused and announced, which meets the S2 UX note. Low priority, a11y polish.
2. The empty-string key returns `IDEMPOTENCY_KEY_REQUIRED` or `_INVALID`; the test accepts either, since the ticket does not specify which.

### Not covered (by this QA pass)
- **Container and wiring** (`src/client/views/LogRunContainer.tsx`, `App.tsx`, `DashboardView`, `CatalogView lastRun`): the key lifecycle (new key on change, reuse on retry and Try again), automatic retries, the 15 s timeout, stale-response guard and balance propagation have no automated tests in the repo. Dev's out-of-repo wiring check covered them once. The component tests cover only the presentational `RunLogForm` / `LogRunModal`.
- **Real browser:** no Playwright or Puppeteer, so there is no visual, layout, mobile bottom-sheet or real-engine focus or screen-reader check. Date and time pickers were tested only as jsdom inputs.
- **Exact microsecond window edges:** R6.10 was tested at ±60 s around the DB clock, not at the exact boundary instant (`now()` is evaluated per transaction, so the exact instant cannot be pinned through HTTP).
- **Defensive paths** that the users lock makes unreachable: the 23505 handlers for `idx_runs_user_idempotency` / `idx_runs_user_started_at` in `runs.ts` step 14, and the missing-user 401 at step 6.
- **Performance:** measured on a local Docker PG with fsync off, sequential requests only (not under load).
- **Sprint 1 carry-over "Not covered"** items are still not covered (not in Sprint 2 scope).

- **Resolved after sign-off (2026-12-06):** observation 1 fixed. `role="status"` removed from the success `h3`, so it keeps its heading role; it is still focused on success, so it is still announced.

- **2026-12-06:** QA PASSED (82/82 integration, 43/43 component), signed off by the PO. Status set to SPRINT 2 COMPLETE.

---
---

# ARCHIVE — Sprint 1 ticket (closed 2026-12-06; read-only reference for §0 and R-rules)

# Sprint 1 — Auth, Onboarding, Profile/Ledger, Atomic Redemption, My Rewards Wallet

| Field | Value |
|---|---|
| Ticket | S1 (Sprint 1, five epics: E1 Auth, E2 Onboarding, E3 Profile/Ledger, E4 Atomic Redemption, E5 Wallet) |
| Status | **SPRINT 1 COMPLETE** (2026-12-06). QA passed (54/54 integration tests on real PostgreSQL 16) and the PO signed off. The gaps listed under [QA results → Not covered](#qa-not-covered) carry over to the Sprint 2 backlog. |
| Owner (current) | PO |
| Next role | **None**: Sprint 1 is closed. The BA picks up Sprint 2 (carry-over: the QA not-covered list; open Q-16, Q-17, Q-18, Q-28; the npm audit findings on build/test tooling). |
| Date | 2026-12-06 |
| Stack | React 18 + Vite, Express + Node 22 (TypeScript per Doc §2), PostgreSQL 16, `pg` driver, no ORM, parameterized SQL only |
| Sources | **BRD** = `project-docs/running_rewards_app_brd_v1_0.html` (content v1.2). **ER** = `project-docs/WhatsApp Image 2026-12-06 at 01.09.11.jpeg` (Physical ER, as built). **Doc** = `project-docs/running_earning_documentation.html`. **Mock** = `project-docs/running_rewards_web_application_mvp.html`. **Deck** = `project-docs/Running for Earning — Midterm Architecture Review.pdf` |
| PO decisions (2026-12-06) | Q-1 rebuild from scratch; Q-4 **no pagination** (D6 stands); Q-8 lock `users` then `reward_items`; Q-9 **FIFO expiry, deduct unspent only**; Q-22 wallet in scope (E5); Q-31 voucher expiry computed live from the join (no snapshot column in Sprint 1); Q-32 repeat mark-as-used returns 409 `ALREADY_USED`; Q-33 `created_at`; Q-34 both fulfillment types can be marked used. See [Open Questions](#open-questions--assumptions). |
| Precedence | BRD and ER are authoritative. Each conflict is logged in [Open Questions](#open-questions--assumptions). Every item marked **[A-n]** is a BA assumption, explained there. |

---

## 0. Cross-cutting conventions (all epics)

- **Base URL**: `/api` (Doc §5). The API runs on `:4000` and the Vite client on `:5173`. Every client `fetch` uses `credentials: 'include'`. CORS reflects the allowed origin `http://localhost:5173` with `credentials: true` (Doc §7, §8).
- **Error envelope** (every non-2xx response; Doc §5 says errors are always JSON objects with `error`):
  ```json
  { "error": "Human-readable message", "code": "MACHINE_CODE", "fields": { "email": "Invalid email" } }
  ```
  `fields` appears only on validation errors. A global error handler converts malformed JSON into `400 MALFORMED_JSON`, and any unhandled error into `500 INTERNAL_ERROR`. Responses never carry stack traces or HTML (Doc §8; Deck p.3 "JSON error handler"). The `code` field is **[A-1]**.
- **Identity** always comes from the session and never from a request body or query (Doc §6.1, §8). No endpoint may accept a `user_id` parameter.
- **Guarded endpoints**: a missing, invalid or expired session returns `401 UNAUTHENTICATED`.
- **Serialization**: `date_of_birth` is a `"YYYY-MM-DD"` string with no timezone shift (Doc §9 dob-serialization test). Configure `pg` type parser 1082 to return the raw string. `NUMERIC` columns are emitted as JSON numbers, not strings. Timestamps are ISO-8601 UTC.
- **Schema bootstrap**: `src/server/schema.sql` is idempotent (`CREATE … IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`, `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER`) and runs at server startup through `ensureSchema()` (Doc §1, §3; ADR-0010). The project is greenfield, so the backfill `UPDATE point_ledger …` in Doc §4.3 is **forbidden** (see Q-20).
- **Ledger write rule (global invariant)**: every transaction that INSERTs into `point_ledger` must first run `SELECT id FROM users WHERE id = $1 FOR UPDATE`. This serializes all balance-changing work per user. The lock order is always **users → reward_items** to avoid deadlocks **[A-2]** (Q-8, decided).

---

## Epic E1 — Authentication and sessions

### User stories
- **US-01** (BRD §3): As a runner, I want to log in with my email and password so that I can securely access my account.
- **E1-S2** (BRD §4.1 note "Registration (Create Account) … delivered"; Doc §5): As a new runner, I want to create an account with my email, password and display name so that I can start onboarding.
- **E1-S3** (BRD FR-1.4): As a runner, I want my session to persist until I log out or stay inactive for 24 h, so that I don't have to log in on every visit.
- **E1-S4** (BRD FR-1.2): As a runner, I want my account protected against password guessing.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R1.1 | Password must have ≥ 8 characters, ≥ 1 uppercase letter `[A-Z]`, ≥ 1 digit `[0-9]`, and at most 128 characters **[A-3]**. Validated live on the client and re-validated on the server. | BRD FR-1.2, §4.1 note |
| R1.2 | Email is normalized with `trim()` and then lowercased. Uniqueness is case-insensitive. Maximum 254 characters with a basic `local@domain.tld` format **[A-3]**. | Doc §4.3, §6.1 |
| R1.3 | Passwords are hashed with scrypt N=16384, r=8, p=1, a 64-byte key and a random 16-byte salt. The stored format is `scrypt$16384$8$1$<saltHex>$<hashHex>`. Verification uses `crypto.timingSafeEqual`. | Doc §8; ADR-0005 |
| R1.4 | Session token: 32 random bytes (`crypto.randomBytes(32)`), base64url-encoded in the cookie. The DB stores only `sha256(token)` as 64 lowercase hex characters. | Doc §6.1, §8; ADR-0004; ER `sessions.token_hash CHAR(64)` |
| R1.5 | Cookie: `rr_session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`, plus `Secure` when `NODE_ENV=production` **[A-4]**. No JWT anywhere. | CLAUDE.md; Doc §6.1, §8, §13; BRD FR-1.4 |
| R1.6 | Sliding expiry: every authenticated request runs `UPDATE sessions SET expires_at = now() + interval '24 hours'` and re-sends the cookie with `Max-Age=86400` **[A-5]**. | Doc §4.2, §6.1 |
| R1.7 | Lockout: 5 consecutive failures for one `email_norm` lock that email for 15 minutes. A success resets the counter. Unknown emails are tracked the same way, so the lock reveals nothing. While locked, even a correct password is rejected. After `locked_until` passes, the next failure starts again at count 1. | BRD FR-1.2, §4.1 note; Doc §4.2, §8; ADR-0006 |
| R1.8 | Login failures are enumeration-safe: a wrong password and an unknown email return the same status, body and approximate timing. For an unknown email the server still runs a scrypt verify against a dummy hash. | BRD §4.1 note; Doc §8 |
| R1.9 | Registration creates the user with `is_onboarded = false`, starts a session immediately, and the client routes into onboarding. | Doc §5, §6.2 |

### API contract

**POST `/api/auth/register`** (no auth)
```json
// request
{ "email": "alex@example.com", "password": "Runner123", "display_name": "Alex Rivera" }
// 201 Created  + Set-Cookie: rr_session=…
{ "user": { "id": 1, "email": "alex@example.com", "display_name": "Alex Rivera", "gender": null,
            "date_of_birth": null, "weight_kg": null, "height_cm": null, "weekly_goal_km": null,
            "is_onboarded": false, "created_at": "2026-12-06T10:00:00.000Z" },
  "balance": 0 }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` (with `fields`) | Email missing or malformed, password breaks R1.1, display_name empty or longer than 50 characters after trim **[A-3]** |
| 409 | `EMAIL_TAKEN` | `lower(email)` already exists. The `users_email_uq` violation (SQLSTATE 23505) is mapped to this code, including under a race. |

**POST `/api/auth/login`** (no auth)
```json
// request
{ "email": "alex@example.com", "password": "Runner123" }
// 200 OK + Set-Cookie: rr_session=…
{ "user": { …same shape… }, "balance": 250 }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Email or password missing, or not a string |
| 401 | `INVALID_CREDENTIALS` | Wrong password or unknown email. Message: "Invalid email or password." |
| 423 | `ACCOUNT_LOCKED` | `locked_until > now()`. Body adds `"retry_after_seconds": <int>`. Doc §5 calls this "423-style" **[A-6]**. |

The algorithm runs in this order:
1. Normalize the email.
2. Read `login_attempts`. If `locked_until > now()`, return 423 without incrementing.
3. Look up the user.
4. Verify the password with scrypt (using the dummy hash for an unknown email).
5. On failure, run one atomic UPSERT on `login_attempts` that increments `failed_count`, resets it to 1 if a previous lock has expired, and sets `locked_until = now() + interval '15 minutes'` when the new count reaches 5. Then return 401. The 5th failure itself returns 401, and later attempts return 423.
6. On success, `DELETE FROM login_attempts WHERE email_norm = $1`.
7. If the request carried a valid `rr_session`, delete that old session row (session rotation **[A-7]**).
8. Insert a new session and set the cookie.

**POST `/api/auth/logout`** (cookie optional)
- `204 No Content`. Deletes the session row matching the cookie's hash and clears the cookie (`Max-Age=0`). This call is idempotent: with no cookie or an invalid one it still returns 204 and clears the cookie **[A-8]**.

**GET `/api/auth/me`** (cookie)
```json
// 200 OK (sliding expiry renewed, cookie re-issued)
{ "user": { …same shape… }, "balance": 250 }
```
- `401 UNAUTHENTICATED`: no cookie, unknown hash, or `expires_at <= now()`. On an expired or unknown token the server also deletes any matching row and clears the cookie.
- `balance` = `COALESCE(SUM(delta),0)`, computed after the expiry-adjustment pass (E3 R3.4) (Doc §5 "Current user (+ balance)").

**Auth middleware** (`requireSession`): hash the cookie, then run `SELECT s.id, s.user_id FROM sessions s WHERE s.token_hash = $1 AND s.expires_at > now()`, then slide the expiry, then set `req.userId`.

### DB tables touched (PostgreSQL 16 DDL spec; ER "users", "sessions", "login_attempts")
```sql
CREATE TABLE IF NOT EXISTS users (
  id              SERIAL       PRIMARY KEY,
  email           TEXT         NOT NULL,                       -- stored normalized (trim+lower)
  password_hash   TEXT         NOT NULL,                       -- scrypt$N$r$p$salt$hash
  display_name    VARCHAR(50)  NOT NULL,
  gender          VARCHAR(20)  NULL
    CONSTRAINT users_gender_chk CHECK (gender IN ('female','male','non_binary','prefer_not_to_say')),
  date_of_birth   DATE         NULL,                           -- NULL until onboarding (ER "DATE NULL")
  weight_kg       NUMERIC(5,1) NULL CONSTRAINT users_weight_chk CHECK (weight_kg BETWEEN 20 AND 300),
  height_cm       NUMERIC(5,1) NULL CONSTRAINT users_height_chk CHECK (height_cm BETWEEN 50 AND 272),
  weekly_goal_km  NUMERIC(5,1) NULL CONSTRAINT users_goal_chk   CHECK (weekly_goal_km BETWEEN 1 AND 200),
  is_onboarded    BOOLEAN      NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT users_onboarded_profile_chk CHECK (
    NOT is_onboarded OR (date_of_birth IS NOT NULL AND weight_kg IS NOT NULL
                         AND height_cm IS NOT NULL AND weekly_goal_km IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_uq ON users (lower(email));

CREATE TABLE IF NOT EXISTS sessions (
  id          SERIAL      PRIMARY KEY,
  user_id     INT         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  CHAR(64)    NOT NULL CONSTRAINT sessions_token_hash_chk CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sessions_token_hash_idx ON sessions (token_hash);
CREATE INDEX        IF NOT EXISTS sessions_user_idx       ON sessions (user_id);

CREATE TABLE IF NOT EXISTS login_attempts (            -- keyed by email, deliberately no FK (ER)
  email_norm    TEXT        PRIMARY KEY,
  failed_count  INT         NOT NULL DEFAULT 0 CONSTRAINT login_attempts_count_chk CHECK (failed_count >= 0),
  locked_until  TIMESTAMPTZ NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
```
The ER defines the column names and types. The doc defines the unique `lower(email)` index, sessions `ON DELETE CASCADE`, and `token_hash` unique. CHECK ranges, VARCHAR lengths, and gender values are **[A-3]**. The gender values come from the Mock's select options.

### Acceptance criteria
- **AC-1.1** Given no account exists for `alex@example.com`, when I POST `/auth/register` with a valid password, then I get 201, a `rr_session` cookie with `HttpOnly`, `SameSite=Lax`, `Path=/` and `Max-Age=86400`, `is_onboarded=false`, and `balance=0`. A `sessions` row exists whose `token_hash` equals sha256 of the cookie value, and the raw token appears nowhere in the DB.
- **AC-1.2** Given `Alex@Example.com ` is already registered as `alex@example.com`, when I register `ALEX@example.com`, then I get 409 `EMAIL_TAKEN`.
- **AC-1.3** Given a password `runner12` (no uppercase), when I register, then I get 400 `VALIDATION_ERROR` with `fields.password`, and no user row is created.
- **AC-1.4** Given valid credentials, when I log in, then I get 200, a new session cookie, and `login_attempts` for that email is cleared.
- **AC-1.5** Given a registered email and a wrong password, or an unknown email, when I log in, then both responses are 401 `INVALID_CREDENTIALS` with identical bodies.
- **AC-1.6** Given 4 consecutive failures, when the 5th failure occurs, then I get 401 and `locked_until ≈ now()+15 min`. When I then try again with the **correct** password within 15 minutes, I get 423 `ACCOUNT_LOCKED` with `retry_after_seconds` between 1 and 900.
- **AC-1.7** Given a lock that has expired, when I log in correctly, then I get 200 and the counter is reset.
- **AC-1.8** Given a valid session, when I call GET `/auth/me`, then I get 200 with the user and balance, `sessions.expires_at` moves forward to about now()+24 h, and the cookie is re-issued.
- **AC-1.9** Given a session whose `expires_at` is in the past, when I call `/auth/me`, then I get 401 `UNAUTHENTICATED` and the cookie is cleared.
- **AC-1.10** Given a logged-in user, when I POST `/auth/logout`, then I get 204, the session row is deleted, the cookie is cleared, and a later `/auth/me` with the old cookie returns 401.
- **AC-1.11** Given any guarded endpoint, when it is called without a cookie, then it returns 401 `UNAUTHENTICATED` as a JSON envelope.

### Edge cases
- Two registrations race for the same email: exactly one gets 201 and the other gets 409, because the unique index is the arbiter.
- Parallel failed logins: the counter must use an atomic UPSERT and never read-modify-write in JS. The 5th concurrent failure locks the email.
- A body with extra fields such as `user_id` or `is_onboarded` on register: those fields are ignored and never trusted.
- A password with Unicode characters or longer than 128 characters: 400, with no scrypt call on oversized input.
- A cookie that is present but malformed (not base64url, wrong length): 401 with no DB error.
- An expired session row: it is invalidated on read. No cleanup job runs in Sprint 1 (Doc §13).
- The user has multiple devices: each login creates a separate session row, and logout deletes only the current one.

---

## Epic E2 — Onboarding

### User stories
- **US-02** (BRD §3): As a new user, I want a brief guided setup to enter my basic running profile so that the app personalizes my experience.
- **E2-S2** (BRD §5 "Incomplete Onboarding"): As a new user who abandons setup, I want to resume where I left off at my next login.
- **E2-S3** (BRD §4.2 note; ADR-0007): As a new user, I want a one-time +250 Welcome Bonus when I finish onboarding.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R2.1 | Onboarding is shown only while `is_onboarded = false`, and it appears immediately after the first account creation. Onboarded users bypass it. | BRD FR-2.1, §5 flowchart |
| R2.2 | Step 1 is a 3-slide carousel: "Track Runs", "Earn Points", "Claim Rewards". It uses one panel with dots and Back/Next buttons. **Skip** skips the carousel only and goes to the profile form, never out of onboarding. | BRD FR-2.2 + note |
| R2.3 | Step 2 is the profile form. **Required**: display_name (pre-filled from registration), date_of_birth, weight_kg, height_cm, weekly_goal_km. **Optional**: gender (default `prefer_not_to_say`). | BRD FR-2.3 (prevails over Doc §5, see Q-5) |
| R2.4 | date_of_birth must be a valid `YYYY-MM-DD` date strictly in the past, and ≥ 1900-01-01 **[A-3]**. | Doc §5, §6.2 |
| R2.5 | Step 3 has two permission toggles, "Fitness Tracking (HealthKit / Google Fit)" and "Push Notifications". Both default to ON and neither blocks progress. Turning one off shows "Skipped — you can enable later in Settings". The choices are **client-only and not persisted** (the ER has no column for them) **[A-9]**. | BRD FR-2.4 + note; ER |
| R2.6 | Submitting sets `is_onboarded = true`, grants a one-time +250 `welcome_bonus` ledger row with `expires_at = now() + 12 months`, and routes the user to the Home/Profile dashboard. The balance is then 250. | BRD FR-2.5 + note; Doc §6.2 |
| R2.7 | The welcome bonus is granted at most once per user, even under racing submissions. The partial unique index enforces this. | BRD §4.2 note; Doc §4.3; ADR-0007 |
| R2.8 | Resume: the client keeps a draft in `localStorage` keyed by user id (current step plus form values). On the next login, `/auth/me` returns `is_onboarded=false`, the client routes back to onboarding, and the draft is restored. The client clears the draft when onboarding succeeds. | BRD §5; Doc §7 |

### API contract

**POST `/api/onboarding`** (cookie)
```json
// request
{ "display_name": "Alex Rivera", "gender": "prefer_not_to_say", "date_of_birth": "1995-04-12",
  "weight_kg": 68, "height_cm": 175, "weekly_goal_km": 15 }
// 200 OK
{ "user": { …is_onboarded: true… }, "balance": 250,
  "welcome_bonus": { "ledger_id": 1, "delta": 250, "expires_at": "2027-12-06T10:00:00.000Z" } }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` (with `fields`) | A required field is missing or empty, the date is invalid, not past, or before 1900, a number is outside its range, or gender is not in the enum |
| 401 | `UNAUTHENTICATED` | No valid session |
| 409 | `ALREADY_ONBOARDED` | The user is already onboarded. Doc §6.2 says "repeats … rejected before reaching the insert". |

Transaction (one transaction):
1. `BEGIN`.
2. `SELECT is_onboarded FROM users WHERE id=$1 FOR UPDATE`. If the user is already onboarded, `ROLLBACK` and return 409.
3. `UPDATE users SET display_name=…, gender=…, date_of_birth=…, weight_kg=…, height_cm=…, weekly_goal_km=…, is_onboarded=true WHERE id=$1`.
4. `INSERT INTO point_ledger (user_id, delta, reason, expires_at) VALUES ($1, 250, 'welcome_bonus', now() + interval '12 months') ON CONFLICT (user_id) WHERE reason = 'welcome_bonus' DO NOTHING RETURNING id`.
5. `COMMIT`.

### DB tables touched
- `users`: UPDATE of the profile columns and `is_onboarded` (DDL in E1).
- `point_ledger`: INSERT of the welcome bonus (DDL in E3), including the index `point_ledger_welcome_bonus_uq`.

### Acceptance criteria
- **AC-2.1** Given I have just registered, when the app loads, then I land on the onboarding carousel at slide 1 of 3.
- **AC-2.2** Given I am on the carousel, when I click Skip, then I land on the profile form (step 2) and I am still in onboarding.
- **AC-2.3** Given a valid profile, when I submit, then I get 200, `is_onboarded=true`, exactly one `point_ledger` row `(delta=250, reason='welcome_bonus', expires_at≈created_at+12 months)`, `balance=250`, and the client routes to the dashboard.
- **AC-2.4** Given `date_of_birth` is today or in the future, or `weight_kg` is missing, when I submit, then I get 400 with the matching `fields` key and the DB is unchanged.
- **AC-2.5** Given I turned both permission toggles off, when I finish onboarding, then completion succeeds and I see the "Skipped — you can enable later in Settings" feedback.
- **AC-2.6** Given I filled half the form and closed the tab, when I log in again, then I land in onboarding at the profile step with my values restored.
- **AC-2.7** Given I have already onboarded, when I POST `/onboarding` again, then I get 409 `ALREADY_ONBOARDED` and still have exactly one welcome_bonus row.
- **AC-2.8** Given 5 parallel valid onboarding submissions, when they complete, then exactly one returns 200, the others return 409, and the ledger holds exactly one welcome_bonus row.
- **AC-2.9** Given an onboarded user, when they log in, then they bypass onboarding and land on the dashboard.

### Edge cases
- `date_of_birth` such as `"1995-02-30"` or `"1995-4-1"` returns 400. A date in the user's local "tomorrow" but UTC "today" is compared against the server's `CURRENT_DATE` **[A-10]**.
- Numbers sent as strings (`"68"`) are rejected with 400. Strict typing **[A-3]**.
- The submitted display_name differs from the registration value: the onboarding value wins.
- The session expires mid-form: submit returns 401, the client keeps the draft, and the user resumes after logging in.
- The `localStorage` draft must be keyed by user id so another user on the same browser never sees it.

---

## Epic E3 — Profile and points ledger

### User stories
- **US-03** (BRD §3): As a runner, I want to view my profile details and current running point balance so that I know how close I am to a reward.
- **E3-S2** (BRD FR-3.3): As a runner, I want a chronological history of my earnings and redemptions.
- **E3-S3** (BRD FR-3.1 "Edit Profile button"; Mock "Edit Runner Profile"): As a runner, I want to edit my running profile.
- **E3-S4** (BRD NFR Auditability): As a System Admin, I need every point change to be an immutable audit record.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R3.1 | **Append-only**: `point_ledger` rows are only ever INSERTed. No UPDATE, DELETE or TRUNCATE is allowed, and the DB enforces this with triggers. | CLAUDE.md; BRD NFR; Doc §4.1; ADR-0003; Deck p.6 |
| R3.2 | **Balance** = `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id=$1`. It is never cached or stored. | CLAUDE.md; BRD FR-3.2; Deck p.6 |
| R3.3 | Earning rows (`delta > 0`) get `expires_at = created_at + interval '12 months'` at insert. Non-earning rows have `expires_at IS NULL`. | BRD FR-3.4; ER note; Doc §4.2 |
| R3.4 | **Expiry pass, FIFO** (`applyExpiryAdjustments(userId)`; Q-9, decided). It runs before every balance, ledger or expiring-soon read (`/auth/me`, `/profile`) and inside redemption, in a transaction that first locks the `users` row (§0). **Consumption rule:** points are spent oldest-first, in FIFO order `(expires_at, id)` over earning rows; expiry removes only the **unspent** part of an earning, so expiry can never make the balance negative. **Algorithm:** (1) `D` = total debits so far = `-SUM(delta) WHERE user_id=$1 AND delta < 0`. (2) Select all earning rows (`delta > 0`) with `cum = SUM(delta) OVER (ORDER BY expires_at, id)`. (3) For each earning `E` in FIFO order with `expires_at <= now()` and no existing adjustment: `unspent = LEAST(E.delta, GREATEST(0, E.cum - D))`. If `unspent > 0`, INSERT `(delta = -unspent, reason='expiry_adjustment', source_ledger_id = E.id) ON CONFLICT DO NOTHING` and add `unspent` to `D`. If `unspent = 0`, insert nothing (the earning was fully spent; re-evaluating it later always yields 0 again). | BRD FR-3.4; Doc §6.3; ADR-0007; PO decision Q-9 |
| R3.5 | **Expiring soon** (FIFO): after the expiry pass, compute `unspent` for each earning row with `now() < expires_at <= now()+30 days` using the R3.4 formula. `total` = the sum of those `unspent` values; `earliest_expires_at` = the earliest `expires_at` among rows with `unspent > 0`. Returns `null` when `total = 0`, and the UI then hides the widget. | BRD FR-3.4; Doc §6.3 |
| R3.6 | Ledger history is the **complete** history, newest-first (`ORDER BY id DESC`), scoped to the session user, returned in full inside `GET /api/profile`. **No pagination** (BRD D6; Q-4, decided). | BRD FR-3.3; Doc §13; PO decision Q-4 |
| R3.7 | Profile shows an avatar (an initial-letter placeholder), display name, email, Weekly Goal progress (a **0% placeholder**, because run tracking is out of scope), and an Edit Profile button. If the balance is unavailable the UI shows "—" and never fake numbers. | BRD FR-3.1, FR-3.2 |
| R3.8 | Editable fields: `display_name`, `weight_kg`, `height_cm`, `weekly_goal_km`. They use the same validation as onboarding. Email, password, `is_onboarded`, gender and DOB are not editable in Sprint 1. | Mock "Edit Runner Profile"; Doc §5 PATCH; **[A-11]** |
| R3.9 | Ledger `reason` values: `welcome_bonus`, `run_credit`, `redemption`, `expiry_adjustment`. Display labels: "Welcome Bonus", "Run credit", the reward item title (looked up via `redemptions.ledger_id`), and "Points expired". | Doc §4.3, §6.3; Deck p.5 arrow "run_credit"; BRD FR-3.3 example "-500 PTS - Water Bottle"; **[A-12]** |

### API contract

**GET `/api/profile`** (cookie). The dashboard payload, with the complete ledger history embedded (no pagination, R3.6).
```json
// 200 OK
{ "user": { "id": 1, "email": "alex@example.com", "display_name": "Alex Rivera", "gender": "prefer_not_to_say",
            "date_of_birth": "1995-04-12", "weight_kg": 68, "height_cm": 175, "weekly_goal_km": 15,
            "is_onboarded": true, "created_at": "…" },
  "balance": 1250,
  "weekly_goal_progress_pct": 0,
  "expiring_soon": { "total": 200, "earliest_expires_at": "2026-12-30T00:00:00.000Z" },   // or null
  "ledger": {
    "items": [
      { "id": 42, "delta": -600, "reason": "redemption", "label": "Running Socks",
        "created_at": "…", "expires_at": null, "source_ledger_id": null,
        "redemption": { "redemption_code": "RDM-48291", "item_id": 3 } },
      { "id": 1, "delta": 250, "reason": "welcome_bonus", "label": "Welcome Bonus",
        "created_at": "…", "expires_at": "…", "source_ledger_id": null, "redemption": null }
    ]                            // every row for the user, newest first
  } }
```
- `401 UNAUTHENTICATED`.

- Ledger query: `SELECT … FROM point_ledger pl LEFT JOIN redemptions r ON r.ledger_id = pl.id LEFT JOIN reward_items ri ON ri.id = r.item_id WHERE pl.user_id = $1 ORDER BY pl.id DESC` (no LIMIT).
- There is **no** separate `/api/profile/ledger` endpoint and no `limit`/`cursor` parameters (Q-4).

**PATCH `/api/profile`** (cookie)
```json
// request: at least one of the four fields
{ "display_name": "Alex R.", "weekly_goal_km": 30 }
// 200 OK
{ "user": { …updated… } }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | No editable field was sent, a value is invalid, or an unknown or non-editable field was sent (e.g. `email`, `is_onboarded`, `balance`) |
| 401 | `UNAUTHENTICATED` | |
| 409 | `ONBOARDING_INCOMPLETE` | `is_onboarded = false`. The profile is first set through onboarding **[A-11]**. |

**Not built**: `GET /api/users/:id`. The legacy endpoint is unauthenticated (BRD §4.3 note, Doc §5), so this sprint must not create it (Q-21).

### DB tables touched (ER "point_ledger")
```sql
CREATE TABLE IF NOT EXISTS point_ledger (
  id                SERIAL      PRIMARY KEY,
  user_id           INT         NOT NULL REFERENCES users(id) ON DELETE RESTRICT,   -- see Q-19
  delta             INT         NOT NULL CONSTRAINT point_ledger_delta_nonzero_chk CHECK (delta <> 0),
  reason            VARCHAR(32) NOT NULL CONSTRAINT point_ledger_reason_chk
                      CHECK (reason IN ('welcome_bonus','run_credit','redemption','expiry_adjustment')),
  expires_at        TIMESTAMPTZ NULL,
  source_ledger_id  INT         NULL REFERENCES point_ledger(id) ON DELETE RESTRICT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT point_ledger_earning_expiry_chk  CHECK ((delta > 0) = (expires_at IS NOT NULL)),
  CONSTRAINT point_ledger_adjustment_src_chk  CHECK ((reason = 'expiry_adjustment') = (source_ledger_id IS NOT NULL)),
  CONSTRAINT point_ledger_sign_chk CHECK (
       (reason IN ('welcome_bonus','run_credit') AND delta > 0)
    OR (reason IN ('redemption','expiry_adjustment') AND delta < 0)),
  CONSTRAINT point_ledger_welcome_amount_chk CHECK (reason <> 'welcome_bonus' OR delta = 250)
);
-- ER "INDEXES · point_ledger" + Doc §4.3
CREATE UNIQUE INDEX IF NOT EXISTS idx_point_ledger_welcome_bonus
  ON point_ledger (user_id) WHERE reason = 'welcome_bonus';
CREATE UNIQUE INDEX IF NOT EXISTS idx_point_ledger_expiry_adjustment
  ON point_ledger (source_ledger_id) WHERE source_ledger_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_point_ledger_user_expires ON point_ledger (user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_point_ledger_user_id_desc ON point_ledger (user_id, id DESC) INCLUDE (delta); -- newest-first history + SUM(delta)

-- Append-only enforcement (R3.1)
CREATE OR REPLACE FUNCTION point_ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'LEDGER_APPEND_ONLY: % on point_ledger is not allowed', TG_OP
    USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS point_ledger_no_update_delete ON point_ledger;
CREATE TRIGGER point_ledger_no_update_delete BEFORE UPDATE OR DELETE ON point_ledger
  FOR EACH ROW EXECUTE FUNCTION point_ledger_append_only();
DROP TRIGGER IF EXISTS point_ledger_no_truncate ON point_ledger;
CREATE TRIGGER point_ledger_no_truncate BEFORE TRUNCATE ON point_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION point_ledger_append_only();
```
- The CHECK constraints, the `reason` enum and the triggers are **[A-12]**/**[A-14]**. They implement the documented rules (ADR-0003, Doc §4.2). If the app uses a dedicated DB role, also run `REVOKE UPDATE, DELETE, TRUNCATE ON point_ledger FROM <app_role>`.
- Test DB reset: a TRUNCATE or DELETE on the ledger would fail, so test suites must recreate the schema (`DROP SCHEMA public CASCADE; CREATE SCHEMA public;` followed by `ensureSchema`) instead **[A-14]**.

### Acceptance criteria
- **AC-3.1** Given a newly onboarded user, when they GET `/profile`, then `balance=250`, the ledger has 1 item labelled "Welcome Bonus", and `expiring_soon=null`.
- **AC-3.2** Given ledger rows +250, +100 (run_credit) and −600 (redemption), when the user GETs `/profile`, then `balance` equals the arithmetic SUM of all rows, the items are ordered newest first, and the redemption row's label is the item title.
- **AC-3.3** Given 45 ledger rows, when the user GETs `/profile`, then `ledger.items` holds all 45 rows, newest first, and the response has no `next_cursor` field.
- **AC-3.4** Given an unspent earning row whose `expires_at` has passed, when the user reads `/profile`, then exactly one `expiry_adjustment` row (`source_ledger_id` = that row, `delta` = −its full amount) exists, the balance reflects it, and a second read does not add another row.
- **AC-3.4a (FIFO, partly spent)** Given earnings +250 (expires first) and +500 (expires later) and a −300 redemption, when the +250 row expires, then **no** adjustment is inserted for it (FIFO spent it fully), and the balance stays 450. When the +500 row later expires, the adjustment is −450, and the balance is 0.
- **AC-3.4b (FIFO, never negative)** Given any sequence of earnings, redemptions and expiries, the balance after every expiry pass is `>= 0`, and every adjustment's amount is `<=` its source earning's `delta`.
- **AC-3.5** Given an earning row expiring in 10 days, when the user reads `/profile`, then `expiring_soon = { total: <its unspent amount under FIFO>, earliest_expires_at: <date> }`. If that row is fully spent, `expiring_soon = null`.
- **AC-3.6** Given an onboarded user, when they PATCH `{ "weekly_goal_km": 30 }`, then they get 200 with the updated user, and GET `/profile` reflects the change.
- **AC-3.7** Given a PATCH containing `{ "email": "x@y.z" }`, then the response is 400 `VALIDATION_ERROR` and nothing changes.
- **AC-3.8** Given any ledger row, when someone executes `UPDATE point_ledger SET delta = 0 WHERE id = 1`, `DELETE FROM point_ledger WHERE id = 1` or `TRUNCATE point_ledger` directly in SQL, then PostgreSQL raises `LEDGER_APPEND_ONLY` and the row is unchanged.
- **AC-3.9** Given users A and B, when A calls `/profile`, then only A's rows are returned. There is no parameter that selects another user.

### Edge cases
- A user with no ledger rows (not yet onboarded): `balance=0` (COALESCE), `items=[]`.
- Long history: the full list is returned (D6). It must still meet the < 500 ms `/profile` target for realistic Sprint 1 volumes; QA measures this with a few hundred rows.
- An earning fully spent before it expires: no adjustment row, and it never appears in `expiring_soon` (FIFO).
- Concurrent `/profile` reads that both trigger the same expiry adjustment: exactly one row is inserted (partial unique index plus `ON CONFLICT DO NOTHING`).
- A NUMERIC weight such as `68.25`: it is rounded to one decimal place by the column type `NUMERIC(5,1)`. The UI should restrict input to one decimal **[A-3]**.
- Performance: `/profile` must respond in < 500 ms under standard load (BRD §6).

---

## Epic E4 — Atomic redemption

### User stories
- **US-04** (BRD §3): As a runner, I want to exchange my running points for a reward item so that I feel rewarded for my workouts.
- **E4-S2** (BRD §5 "Network Drop Mid-Redemption"): As a runner, I want a retried redemption never to charge me twice.
- **E4-S3** (BRD §5 "Concurrent Redemption"): As a runner competing for the last item, I want to either get it or see "Out of Stock" without losing points.
- **SA story** (BRD §3): As a System Admin, I need accurate ledger deductions and stock updates when rewards are claimed.

### Supporting scope (required to exercise redemption; BRD FR-4.1–FR-4.3)
- `reward_items` table, seeded with the **12-item** catalog (ADR-0011, PO decision D3). The seed must include, at minimum:
  - "Running Socks": cost 600, digital, stock ≥ 1 (BRD §7 Scenario 1/2; Mock).
  - "VIP Trail Race Entry Pass" with stock **1** (Mock edge case; Doc §11).
  - At least one `physical` item (e.g. "Insulated Water Bottle").
  - The remaining titles and costs come from the Mock and Doc §11 (see Q-28).
  - The seed must never insert a `welcome_bonus` row (Doc §11).
- **GET `/api/rewards/catalog`** (cookie) returns `200 { "balance": 1000, "items": [ { "id", "slug", "title", "cost", "stock", "in_stock": true, "fulfillment": "digital|physical", "image" } ] }`.
- **GET `/api/rewards/items/:id`** (cookie) returns `200 { "balance", "item": { …catalog fields…, "description", "terms", "voucher_valid_days" } }`. It returns `404 UNKNOWN_ITEM` for a missing item and `400 VALIDATION_ERROR` for a non-integer id.
- **FR-4.3 eligibility** is computed on the client from these payloads. "Redeem Now" is enabled only if `balance >= cost AND stock > 0`. Otherwise it is disabled and shows "Need {cost − balance} more points" or "Out of Stock". The server always re-validates.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R4.1 | Redeem runs in **one DB transaction**. It deducts points (one negative ledger row), decrements stock by 1, and creates a redemption with unique codes. Any failure rolls back everything with no point loss. | BRD FR-4.4; Doc §6.4; ADR-0009; Deck p.5–6 |
| R4.2 | Row locks: `users` row `FOR UPDATE` first (per-user balance serialization **[A-2]**), then `reward_items` row `FOR UPDATE` (stock). | CLAUDE.md; Doc §6.4; Deck p.5 step 9 |
| R4.3 | Idempotency: the client generates one key per redemption attempt, at the moment the user confirms, and reuses that key on retries. The unique index `(user_id, idempotency_key)` makes a replay return the **original** voucher, with HTTP 200. | CLAUDE.md; BRD §5; Doc §4.3, §6.4; Deck p.5 step 5 |
| R4.4 | Key transport: JSON body field `idempotency_key` (Doc §5) **or** the HTTP header `Idempotency-Key`. If both are present they must be equal, otherwise the server returns 400. Format: 1–128 characters matching `^[A-Za-z0-9_-]+$`. The client sends a UUID v4 (`crypto.randomUUID()`). **[A-15]**, see Q-6 | Doc §5, §6.4; Sprint request |
| R4.5 | Physical items require a shipping address with all five fields: `name`, `street`, `city`, `postal_code`, `country`. Each is trimmed and non-empty, with maximum lengths 100/200/100/20/56 **[A-3]**. Digital items store NULL address columns, and any address sent for them is ignored. | BRD §4.4 note D2; Doc §4.2; ER `address_* ×5` |
| R4.6 | Code formats: `redemption_code` = `RDM-` + 5 digits. `voucher_code` = `RUN-` + 3 characters from `[A-Z0-9]` + `-` + 4 digits. They are generated randomly and retried on a uniqueness collision, up to 5 attempts **[A-16]**. | BRD §4.4 note; ER; Mock (`RDM-48291`, `RUN-BTL-9421`) |
| R4.7 | The voucher's validity is `created_at + voucher_valid_days`. Status is computed on read and never stored (there is no status column). At redemption the status is always `Active`. | BRD §4.4 note D1; ADR-0008; ER "No status column" |
| R4.8 | Points cannot be refunded once a voucher is issued. | Mock item terms ("cannot be refunded once issued") |

### API contract — **POST `/api/rewards/redeem`** (cookie)
```http
POST /api/rewards/redeem
Content-Type: application/json
Idempotency-Key: 6f1c2a9e-1b7d-4c1e-9d8a-2f0b6c7e5a11     (optional if provided in body)
```
```json
{ "item_id": 3,
  "idempotency_key": "6f1c2a9e-1b7d-4c1e-9d8a-2f0b6c7e5a11",
  "address": { "name": "Alex Rivera", "street": "1 Main St", "city": "Heidelberg",
               "postal_code": "69117", "country": "Germany" } }      // physical items only
```
**201 Created**: a new redemption.
```json
{ "redemption": {
    "id": 17, "redemption_code": "RDM-48291", "voucher_code": "RUN-SOC-4821",
    "item": { "id": 3, "title": "Running Socks", "image": "…", "fulfillment": "digital" },
    "cost": 600, "status": "Active", "created_at": "…", "voucher_expires_at": "…",
    "used_at": null, "address": null },
  "balance": 400,
  "replayed": false }
```
**200 OK**: a replay of a committed key. The `redemption` object is identical to the original. `balance` is the *current* balance, `"replayed": true`, and the response carries the header `Idempotent-Replayed: true` **[A-17]**.

| Status | code | When | Side effects |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | `item_id` is missing or not a positive integer | none |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | No key in either the body or the header | none |
| 400 | `IDEMPOTENCY_KEY_INVALID` | The key breaks the format rules, or the body and header keys differ | none |
| 400 | `INVALID_ADDRESS` (+ `fields`, e.g. `{"address.city":"Required"}`) | The item is physical and the address is missing or invalid | rolled back, none |
| 401 | `UNAUTHENTICATED` | No valid session (Deck p.5 step 3) | none |
| 404 | `UNKNOWN_ITEM` | No `reward_items` row with this id | rolled back, none |
| 409 | `OUT_OF_STOCK` | `stock = 0` at lock time (BRD §5 "Out of Stock alert") | rolled back, none |
| 409 | `INSUFFICIENT_POINTS` (+ `"balance"`, `"cost"`, `"points_needed"`) | `balance < cost` at lock time | rolled back, none |
| 422 | `IDEMPOTENCY_KEY_MISMATCH` | The key was already used by this user for a **different** `item_id` **[A-18]**, see Q-7 | none |
| 500 | `ROLLED_BACK` | Any unexpected DB or server error inside the transaction, or the code-generation retries are exhausted | rolled back, none |

Failed attempts (400/404/409/500) persist nothing, so the **same key may be retried** later. For example, after earning more points the user can retry with the same key and succeed.

### Exact server algorithm (`rewards.ts → redeemReward`)
1. Authenticate (401). Validate `item_id` and the key (400). Do not open a transaction yet.
2. **Fast-path replay** (outside a transaction): `SELECT … FROM redemptions WHERE user_id=$u AND idempotency_key=$k`. If a row is found and its `item_id` matches, return **200** with the replay. If it is found with a different `item_id`, return **422**.
3. `BEGIN` (READ COMMITTED).
4. `SELECT id FROM users WHERE id=$u FOR UPDATE`. This serializes every balance change for the user, including concurrent same-key retries.
5. **Re-check idempotency inside the lock**. Repeat step 2's SELECT. If a row is found, `ROLLBACK` and return 200 or 422 as in step 2. This handles the case where a racing request with the same key committed while this one waited for the lock.
6. Run the expiry pass (R3.4) within this transaction.
7. `SELECT id, cost, stock, fulfillment, voucher_valid_days, title, image FROM reward_items WHERE id=$i FOR UPDATE`. If there is no row, `ROLLBACK` and return 404 `UNKNOWN_ITEM`.
8. If `fulfillment='physical'`, validate the address. If it is invalid, `ROLLBACK` and return 400 `INVALID_ADDRESS`.
9. If `stock = 0`, `ROLLBACK` and return 409 `OUT_OF_STOCK`. (Stock is checked before balance, per Deck p.5 ALT and BRD §5.)
10. `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id=$u`. If `balance < cost`, `ROLLBACK` and return 409 `INSUFFICIENT_POINTS`.
11. `INSERT INTO point_ledger (user_id, delta, reason) VALUES ($u, -cost, 'redemption') RETURNING id`, which gives `ledger_id`.
12. `UPDATE reward_items SET stock = stock - 1 WHERE id=$i AND stock > 0`. If `rowCount !== 1`, `ROLLBACK` and return 409 `OUT_OF_STOCK`. This is a defensive guard; the CHECK `stock >= 0` backs it up.
13. `SAVEPOINT code_gen`. Then `INSERT INTO redemptions (…, ledger_id, cost, fulfillment, idempotency_key, address_*)`. On 23505 for `redemptions_redemption_code_key` or `redemptions_voucher_code_key`, run `ROLLBACK TO SAVEPOINT code_gen`, regenerate the codes and retry, up to 5 times in total. On 23505 for `idx_redemptions_user_idempotency`, `ROLLBACK` and replay (step 2). Exhausting the retries gives `ROLLBACK` and 500.
14. `COMMIT`. Return **201** with the new balance (`balance − cost`).
15. Any exception: `ROLLBACK`, release the client to the pool in `finally`, and return 500 `ROLLED_BACK`. The ledger, stock and redemptions are unchanged.

### DB tables touched (ER "reward_items", "redemptions"; also writes `point_ledger` and locks `users`)
```sql
CREATE TABLE IF NOT EXISTS reward_items (
  id                  SERIAL       PRIMARY KEY,
  slug                VARCHAR(64)  NOT NULL CONSTRAINT reward_items_slug_key UNIQUE,
  title               VARCHAR(120) NOT NULL,
  description         TEXT         NOT NULL,
  terms               TEXT         NOT NULL,
  cost                INT          NOT NULL CONSTRAINT reward_items_cost_chk  CHECK (cost > 0),
  stock               INT          NOT NULL CONSTRAINT reward_items_stock_chk CHECK (stock >= 0),
  fulfillment         VARCHAR(10)  NOT NULL CONSTRAINT reward_items_fulfillment_chk CHECK (fulfillment IN ('digital','physical')),
  image               VARCHAR(255) NULL,
  voucher_valid_days  INT          NOT NULL CONSTRAINT reward_items_valid_days_chk CHECK (voucher_valid_days > 0),
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS redemptions (
  id                   SERIAL      PRIMARY KEY,
  redemption_code      VARCHAR(9)  NOT NULL CONSTRAINT redemptions_redemption_code_key UNIQUE
                         CONSTRAINT redemptions_redemption_code_fmt CHECK (redemption_code ~ '^RDM-[0-9]{5}$'),
  voucher_code         VARCHAR(12) NOT NULL CONSTRAINT redemptions_voucher_code_key UNIQUE
                         CONSTRAINT redemptions_voucher_code_fmt CHECK (voucher_code ~ '^RUN-[A-Z0-9]{3}-[0-9]{4}$'),
  user_id              INT         NOT NULL REFERENCES users(id) ON DELETE CASCADE,          -- ER rule
  item_id              INT         NOT NULL REFERENCES reward_items(id) ON DELETE RESTRICT,
  ledger_id            INT         NOT NULL CONSTRAINT redemptions_ledger_id_key UNIQUE      -- ER "0..1 redemption per ledger row"
                         REFERENCES point_ledger(id) ON DELETE RESTRICT,
  cost                 INT         NOT NULL CONSTRAINT redemptions_cost_chk CHECK (cost > 0),   -- snapshot of item cost
  fulfillment          VARCHAR(10) NOT NULL CONSTRAINT redemptions_fulfillment_chk CHECK (fulfillment IN ('digital','physical')),
  idempotency_key      VARCHAR(128) NOT NULL CONSTRAINT redemptions_idem_fmt CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  used_at              TIMESTAMPTZ NULL,                                                       -- NULL at redeem; set once by E5 mark-as-used
  address_name         VARCHAR(100) NULL,
  address_street       VARCHAR(200) NULL,
  address_city         VARCHAR(100) NULL,
  address_postal_code  VARCHAR(20)  NULL,
  address_country      VARCHAR(56)  NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT redemptions_used_at_chk CHECK (used_at IS NULL OR used_at >= created_at),          -- E5 R5.6
  CONSTRAINT redemptions_address_chk CHECK (
       (fulfillment = 'digital'  AND num_nonnulls(address_name, address_street, address_city, address_postal_code, address_country) = 0)
    OR (fulfillment = 'physical' AND num_nonnulls(address_name, address_street, address_city, address_postal_code, address_country) = 5))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_redemptions_user_idempotency ON redemptions (user_id, idempotency_key);
CREATE INDEX        IF NOT EXISTS idx_redemptions_user             ON redemptions (user_id, created_at DESC);
```
- No `status` column (ADR-0008; ER). `cost` and `fulfillment` are snapshots taken at redemption time.
- `redemptions` also gets the E5 update guard (trigger `redemptions_guard_update`) and the `voucher_status()` function; see [E5 DB changes](#db-changes-e5). The redeem response's `status` and `voucher_expires_at` must use the same expressions as E5 (R5.1, R5.2).
- The VARCHAR lengths, the regex CHECKs and `redemptions_address_chk` are **[A-3]**/**[A-16]**. The column set and the UQ, FK and CHECK rules come from the ER.

### Acceptance criteria
- **AC-4.1** (BRD §7 Scenario 1) Given I am logged in with balance 1,000 and "Running Socks" costs 600 with stock > 0, when I confirm redemption, then I get 201 with codes matching `RDM-#####` and `RUN-XXX-####`, my balance is 400, the ledger has one new row `(delta=-600, reason='redemption')`, stock decreased by exactly 1, and `redemptions.ledger_id` references that ledger row. The voucher then appears in "My Rewards" as `Active` (AC-5.1).
- **AC-4.2** (BRD §7 Scenario 2) Given my balance is 300, when I view "Running Socks" (600), then "Redeem Now" is disabled and reads "Need 300 more points". When I force the API call anyway, I get 409 `INSUFFICIENT_POINTS` with `points_needed: 300` and nothing changes.
- **AC-4.3** Given an item with stock 0, when I redeem, then I get 409 `OUT_OF_STOCK` and my balance is unchanged.
- **AC-4.4** Given a committed redemption with key K, when I POST again with key K and the same item, then I get 200 with the identical `redemption_code` and `voucher_code` and `replayed: true`, and the ledger, stock and redemption counts are unchanged.
- **AC-4.5** Given key K was used for item 3, when I POST key K with item 5, then I get 422 `IDEMPOTENCY_KEY_MISMATCH` and nothing changes.
- **AC-4.6** Given no key in either the body or the header, when I redeem, then I get 400 `IDEMPOTENCY_KEY_REQUIRED`.
- **AC-4.7** Given a physical item and a missing `address.city`, when I redeem, then I get 400 `INVALID_ADDRESS` with `fields["address.city"]`, and the ledger and stock are unchanged.
- **AC-4.8** Given a fault is injected after the ledger INSERT (e.g. a forced error before the redemption INSERT), when I redeem, then I get 500 `ROLLED_BACK` and the ledger, stock and redemptions are unchanged (BRD FR-4.4 "no point loss").
- **AC-4.9** Given two users each with enough points and an item with stock 1, when both redeem concurrently, then exactly one gets 201, the other gets 409 `OUT_OF_STOCK`, the loser's balance is unchanged, and the stock is 0 (BRD §5).
- **AC-4.10** Given the user confirms and the network drops before the response, when the client retries automatically with the **same** key, then the user ends up with exactly one voucher and one deduction (BRD §5; Deck p.6 "same key sent 4×: one voucher, one −350 row").
- **AC-4.11** Given a redemption attempt failed with 409 `INSUFFICIENT_POINTS` using key K, when the user later has enough points and retries with K, then they get 201.

### Edge cases
- Same user, **different** items, parallel requests, and a balance that covers only one: exactly one succeeds, because of the `users` row lock (**[A-2]**, Q-8, decided). The balance can never go negative from redemption.
- Same user, same key, N parallel requests: exactly one 201 and the rest 200 replays with identical codes.
- A key reused by a different user: no conflict, because scope is per user.
- An item cost changed by seed or SQL after a redemption: the replay returns the stored `cost` snapshot.
- A double-click on Confirm: the client disables the button while in flight and reuses the same key, and the server is idempotent anyway.
- An expired-points adjustment that becomes due at redemption time: it is applied inside the transaction before the balance check (Deck p.5 step 6).
- RDM code space (100k values): collisions are retried. Capacity is a known limit (Q-18).
- Pool hygiene: the `pg` client must be released on every path. Run `ROLLBACK` before release on error.
- Performance: the redeem-confirm path responds in < 500 ms (BRD §6 as-built note).

---

## Epic E5 — My Rewards wallet

Added to Sprint 1 by PO scope change (Q-22, decided 2026-12-06). UX components already exist in `src/client/components/Wallet/`; this epic defines the API they consume.

### User stories
- **E5-S1** (BRD FR-4.5; BRD §7 Scenario 1 "a voucher code is generated in My Rewards"): As a runner, I want a "My Rewards" tab listing every reward I redeemed with its status (Active, Used, Expired), so that I can find and use my vouchers.
- **E5-S2** (BRD §4.4 note D4, D5; Doc §5 `GET /rewards/vouchers/:id`): As a runner, I want to open a voucher and see its item photo, voucher code, QR code, Redemption ID, validity and (for physical items) shipping address, so that I can redeem it at a partner store or checkout.
- **E5-S3** (Doc §5 `POST /rewards/vouchers/:id/use`, §6.4): As a runner, I want to mark an Active voucher as used once I have used it, so that my wallet shows what is still available.
- **SA story** (BRD NFR Auditability): As a System Admin, I need the voucher record to stay an audit trail: marking a voucher used must never change points or any other redemption data.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R5.1 | **Status is computed on read, never stored.** There is no `status` column. For a time `t` (the DB's `now()`): `Used` if `used_at IS NOT NULL`; else `Expired` if `t >= voucher_expires_at`; else `Active`. The derivation lives in one SQL function, `voucher_status(used_at, voucher_expires_at, t)` (DDL below), used by the wallet, the voucher detail, mark-as-used and the E4 redeem response **[A-19]**. | BRD FR-4.5, §4.4 note; Doc §6.4 ("Expired when redeemed_at + voucher_valid_days ≤ now"); ADR-0008; ER "No status column" |
| R5.2 | **Voucher expiry** `voucher_expires_at = redemptions.created_at + make_interval(days => reward_items.voucher_valid_days)`. It is computed by joining `reward_items` on `item_id`; it is not a column (the ER has none). The boundary instant itself counts as **Expired** (Doc: "≤ now"). | BRD §4.4 note D1; Doc §6.4; ER; R4.7; see Q-31 **[A-24]** |
| R5.3 | **Used wins over Expired.** A voucher with `used_at` set stays `Used` forever, even after `voucher_expires_at` passes. | Doc §6.4 (Used is checked first) |
| R5.4 | **Mark as used** is allowed only on an `Active` voucher. It sets `used_at = now()` exactly once and never clears or changes it. An `Expired` voucher can never be marked used (409 `VOUCHER_EXPIRED`); a `Used` one returns 409 `ALREADY_USED`. If both apply (used, then expired), `ALREADY_USED` wins (R5.3). | Doc §5 ("Mark an Active voucher as Used — sets used_at exactly once, never cleared"), §6.4 |
| R5.5 | **No points move.** Mark-as-used never INSERTs into `point_ledger`, never touches `reward_items.stock`, and never changes `SUM(delta)`. Points are not refunded for unused or expired vouchers (R4.8). Because it writes no ledger row, it does not take the `users` lock or run the expiry pass (§0 applies only to ledger writes). | CLAUDE.md; BRD NFR; Mock terms; R4.8 |
| R5.6 | **`redemptions` is append-only except `used_at`.** The only UPDATE allowed on `redemptions` is `used_at` going from NULL to a timestamp `>= created_at`, once. A trigger rejects every other UPDATE. `point_ledger` stays fully append-only (R3.1): `used_at` lives on `redemptions`, never on `point_ledger`. **[A-21]** | CLAUDE.md; Doc §4.2 ("Voucher audit trail"); ADR-0003, ADR-0008 |
| R5.7 | **Ownership.** Every wallet query filters `r.user_id = <session user>`. Another user's voucher is indistinguishable from a missing one: both return **404** `VOUCHER_NOT_FOUND` with an identical body (never 403). | Doc §5 ("session-scoped"), §6.1, §8; §0 Identity |
| R5.8 | **Wallet list**: all of the user's vouchers, newest first (`ORDER BY r.created_at DESC, r.id DESC`), in one response with **no pagination** and no server-side status filter. The Active/Used/Expired tabs filter on the client. **[A-22]** | Doc §4.3 (`idx_redemptions_user` "Wallet listing (newest first)"), §5; BRD D6 by analogy |
| R5.9 | **QR code (D4)**: the QR payload is exactly the `voucher_code` string (e.g. `RUN-SOC-4821`). The server returns no image and no extra QR field; the client encodes `voucher_code` (UX `VoucherQrCode value={voucher.voucher_code}`; Doc §7 `qrcode.ts`). Used and Expired vouchers still return `voucher_code`; the UI dims the QR. | BRD §4.4 note D4; Doc §7; UX `VoucherQrCode` |
| R5.10 | **Item photo (D5)**: `item.image` = `reward_items.image` (the column is `image`, VARCHAR(255) NULL, not `image_url`). `null` is passed through and the UI shows its fallback. Title and image are read live from `reward_items` (not snapshotted, see Q-31); `cost` and `fulfillment` come from the redemption snapshot. | BRD §4.4 note D3, D5; ER `reward_items.image`; UX `ItemImage` |
| R5.11 | Mark-as-used is self-service for **both** digital and physical vouchers (honor system, no partner verification). **[A-23]**, see Q-34 | Doc §5 (no fulfillment restriction); UX `VoucherDetail` |

### API contract

**Voucher object** (shared by all three endpoints and identical to the E4 `redemption` object; UX type `WalletVoucher = Redemption` in `types.ts`):
```json
{ "id": 17, "redemption_code": "RDM-48291", "voucher_code": "RUN-SOC-4821",
  "item": { "id": 3, "title": "Running Socks", "image": "/images/rewards/running-socks.jpg", "fulfillment": "digital" },
  "cost": 600, "status": "Active",
  "created_at": "2026-12-06T10:00:00.000Z", "voucher_expires_at": "2027-01-05T10:00:00.000Z",
  "used_at": null, "address": null }
```
- `status` ∈ `"Active" | "Used" | "Expired"` (capitalized, exactly as the UX `VoucherStatus`).
- `item.fulfillment` = `redemptions.fulfillment` (snapshot). `address` = `{ name, street, city, postal_code, country }` built from `address_*` for physical vouchers, else `null`.
- `cost` is a JSON number; timestamps are ISO-8601 UTC (§0).

**Shared SELECT** (one query builder; Dev reuses it for all three endpoints and the E4 redeem response):
```sql
SELECT r.id, r.redemption_code, r.voucher_code, r.cost, r.fulfillment, r.created_at, r.used_at,
       r.address_name, r.address_street, r.address_city, r.address_postal_code, r.address_country,
       ri.id AS item_id, ri.title AS item_title, ri.image AS item_image,
       r.created_at + make_interval(days => ri.voucher_valid_days)                      AS voucher_expires_at,
       voucher_status(r.used_at, r.created_at + make_interval(days => ri.voucher_valid_days), now()) AS status
FROM redemptions r
JOIN reward_items ri ON ri.id = r.item_id
WHERE r.user_id = $1                       -- always; plus AND r.id = $2 for a single voucher
ORDER BY r.created_at DESC, r.id DESC;     -- list only
```

**GET `/api/rewards/wallet`** (cookie)
```json
// 200 OK
{ "vouchers": [ { …voucher object… }, … ] }     // every voucher of the session user, newest first; [] if none
```
| Status | code | When |
|---|---|---|
| 401 | `UNAUTHENTICATED` | No valid session |
| 500 | `INTERNAL_ERROR` | Unexpected error |

**GET `/api/rewards/vouchers/:id`** (cookie)
```json
// 200 OK
{ "voucher": { …voucher object… } }
```
| Status | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | `:id` is not a positive integer `<= 2147483647` (checked before any SQL, so PG never sees an out-of-range INT) |
| 401 | `UNAUTHENTICATED` | No valid session |
| 404 | `VOUCHER_NOT_FOUND` | No row with this id **for the session user**: missing, or owned by another user (R5.7). Message: "Voucher not found." |

**POST `/api/rewards/vouchers/:id/use`** (cookie). No request body is required; any body is ignored (in particular a `user_id` or `used_at` is never read).
```json
// 200 OK: the voucher was Active and is now Used
{ "voucher": { …voucher object…, "status": "Used", "used_at": "2026-12-20T09:15:00.000Z" } }
```
| Status | code | When | Side effects |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | `:id` is not a positive integer `<= 2147483647` | none |
| 401 | `UNAUTHENTICATED` | No valid session | none |
| 404 | `VOUCHER_NOT_FOUND` | Missing, or owned by another user (R5.7). Same body as the GET 404. | none |
| 409 | `ALREADY_USED` (+ `"voucher"`) | `used_at` is already set. Body carries the current voucher (status `Used`, the **original** `used_at`). This is also the replay result for a retried request whose first attempt committed **[A-20]**, see Q-32. Message: "This voucher has already been used." | none |
| 409 | `VOUCHER_EXPIRED` (+ `"voucher"`) | `used_at IS NULL` and `now() >= voucher_expires_at`. Body carries the current voucher (status `Expired`). Message: "This voucher has expired and can't be used." | none |
| 500 | `INTERNAL_ERROR` | Unexpected error; the transaction is rolled back | none |

Error bodies follow the §0 envelope, e.g. `{ "error": "This voucher has already been used.", "code": "ALREADY_USED", "voucher": { … } }`.

### Mark-as-used transaction (`rewards.ts → markVoucherUsed`)
1. Authenticate (401). Validate `:id` (400). Do not open a transaction yet.
2. `BEGIN` (READ COMMITTED).
3. Lock the voucher row, scoped to the user:
   ```sql
   SELECT r.id, r.used_at,
          r.created_at + make_interval(days => ri.voucher_valid_days) AS voucher_expires_at,
          now() AS at
   FROM redemptions r JOIN reward_items ri ON ri.id = r.item_id
   WHERE r.id = $1 AND r.user_id = $2
   FOR UPDATE OF r;
   ```
   `FOR UPDATE OF r` locks only the `redemptions` row, never `reward_items` (no interference with the E4 lock order users → reward_items, so no deadlock). If no row: `ROLLBACK`, 404 `VOUCHER_NOT_FOUND`.
4. If `used_at IS NOT NULL`: `ROLLBACK`, 409 `ALREADY_USED`. (A concurrent request that waited on the lock re-reads the committed row under READ COMMITTED and lands here.)
5. If `at >= voucher_expires_at`: `ROLLBACK`, 409 `VOUCHER_EXPIRED`.
6. `UPDATE redemptions SET used_at = now() WHERE id = $1 AND user_id = $2 AND used_at IS NULL`. If `rowCount !== 1`: `ROLLBACK`, 409 `ALREADY_USED` (defensive guard; the trigger also rejects a second set).
7. `COMMIT`. Re-read with the shared SELECT and return **200** with the voucher (`status = 'Used'`).
8. Any exception: `ROLLBACK`, release the client in `finally`, return 500 `INTERNAL_ERROR`. `used_at` stays NULL.

No `point_ledger` INSERT, no `users` lock, no expiry pass, no stock change (R5.5). For the 409 bodies, read the voucher with the shared SELECT after `ROLLBACK`.

<a id="db-changes-e5"></a>
### DB changes (E5)
No new tables or columns: `redemptions.used_at` already exists (ER; E4 DDL). Add to `schema.sql` after the `redemptions` table:
```sql
-- R5.1: single source of truth for voucher status (IMMUTABLE: the caller passes the time, normally now())
CREATE OR REPLACE FUNCTION voucher_status(p_used_at TIMESTAMPTZ, p_expires_at TIMESTAMPTZ, p_at TIMESTAMPTZ)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_used_at IS NOT NULL THEN 'Used'
              WHEN p_at >= p_expires_at  THEN 'Expired'
              ELSE 'Active' END
$$;

-- R5.6: redemptions is append-only except a one-time NULL -> timestamp transition of used_at
CREATE OR REPLACE FUNCTION redemptions_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'used_at') IS DISTINCT FROM (to_jsonb(OLD) - 'used_at') THEN
    RAISE EXCEPTION 'REDEMPTION_IMMUTABLE: only used_at may be updated on redemptions'
      USING ERRCODE = 'P0001';
  END IF;
  IF OLD.used_at IS NOT NULL OR NEW.used_at IS NULL THEN
    RAISE EXCEPTION 'REDEMPTION_USED_AT_ONCE: used_at can be set once and never changed or cleared'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS redemptions_guard_update ON redemptions;
CREATE TRIGGER redemptions_guard_update BEFORE UPDATE ON redemptions
  FOR EACH ROW EXECUTE FUNCTION redemptions_guard_update();
```
- `CONSTRAINT redemptions_used_at_chk CHECK (used_at IS NULL OR used_at >= created_at)` is part of the E4 `CREATE TABLE redemptions` (greenfield, so no `ALTER`).
- DELETE on `redemptions` is not blocked, because `user_id … ON DELETE CASCADE` (ER; Q-19) must keep working. No user deletion exists in Sprint 1, and no app code may DELETE or TRUNCATE `redemptions`.
- The wallet list uses the existing `idx_redemptions_user (user_id, created_at DESC)`. No new index.
- Function and trigger names, the CHECK and the error texts are **[A-19]**/**[A-21]**. If the app uses a dedicated DB role, `GRANT UPDATE (used_at) ON redemptions` only.

### Acceptance criteria
- **AC-5.1** (BRD §7 Scenario 1) Given I just redeemed "Running Socks" (201), when I GET `/rewards/wallet`, then the first voucher has the same `id`, `redemption_code` and `voucher_code` as the redeem response, `status = "Active"`, `used_at = null`, and `voucher_expires_at = created_at + voucher_valid_days`.
- **AC-5.2** Given I have 3 vouchers created at different times, when I GET `/rewards/wallet`, then all 3 are returned newest first, each with every voucher-object field, and no pagination fields.
- **AC-5.3** Given a user with no redemptions, when they GET `/rewards/wallet`, then they get 200 `{ "vouchers": [] }`.
- **AC-5.4** Given my Active voucher, when I GET `/rewards/vouchers/:id`, then I get 200 with `item.image` equal to `reward_items.image` (or `null`), and the `voucher_code` that the QR encodes.
- **AC-5.5** Given user B's voucher id V, when user A calls GET `/rewards/vouchers/V` or POST `/rewards/vouchers/V/use`, then A gets 404 `VOUCHER_NOT_FOUND` with a body byte-identical to the 404 for a non-existent id, and V's `used_at` is unchanged.
- **AC-5.6** Given my Active voucher, when I POST `/rewards/vouchers/:id/use`, then I get 200 with `status = "Used"` and `used_at ≈ now()`, and a later GET shows the same `used_at`.
- **AC-5.7** Given a Used voucher, when I POST `/use` again, then I get 409 `ALREADY_USED` whose `voucher.used_at` equals the original timestamp.
- **AC-5.8** Given an Active voucher whose `voucher_expires_at` passes, when I GET it, then `status = "Expired"`; when I POST `/use`, then I get 409 `VOUCHER_EXPIRED` and `used_at` stays NULL.
- **AC-5.9** Given a voucher marked used before its expiry, when `voucher_expires_at` passes, then GET still returns `status = "Used"`, and POST `/use` returns 409 `ALREADY_USED` (not `VOUCHER_EXPIRED`).
- **AC-5.10** Given any balance, when I mark a voucher used, then `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id = me`, the ledger row count and the item's stock are all unchanged.
- **AC-5.11** Given a redemption row, when someone executes `UPDATE redemptions SET cost = 1`, `UPDATE redemptions SET used_at = NULL` (on a Used row) or a second `UPDATE … SET used_at = now()` directly in SQL, then PostgreSQL raises `REDEMPTION_IMMUTABLE` or `REDEMPTION_USED_AT_ONCE` and the row is unchanged.
- **AC-5.12** Given `:id = "abc"`, `0`, `-1` or `99999999999`, when I call GET `/vouchers/:id` or POST `/use`, then I get 400 `VALIDATION_ERROR` with no DB error. Given no session, all three wallet endpoints return 401 `UNAUTHENTICATED`.

### Edge cases
- Two tabs (or a double-click) mark the same voucher concurrently: the row lock serializes them; exactly one 200, the other 409 `ALREADY_USED` with the same `used_at`.
- Network drop after the server committed mark-as-used: the client's retry gets 409 `ALREADY_USED` with the voucher; the client treats that as done (see [E5 field mapping](#e5-ux-mapping); Q-32).
- The voucher expires while the detail view is open: the UI still shows Active, the server returns 409 `VOUCHER_EXPIRED` with the Expired voucher, and the client re-renders from that body.
- Mark-as-used that starts just before the boundary: the decision uses the transaction's `now()` (fixed at `BEGIN`), so a request that began at `T − 1 ms` succeeds and its `used_at` is `< voucher_expires_at`.
- `voucher_valid_days` changed in `reward_items` after redemption (seed or SQL): `voucher_expires_at` and status shift for existing vouchers (Q-31). Not reachable through the app in Sprint 1 (no admin UI).
- Wallet read concurrent with a redemption: the new voucher appears only after the redeem commits; no partial row is visible.
- A replayed redeem (E4 200) creates no second voucher, so the wallet still shows exactly one.
- Physical voucher: `address` is returned only to its owner. Digital voucher: `address = null`.
- Performance: wallet, voucher detail and mark-as-used respond in < 500 ms (BRD §6 as-built note lists "wallet").

<a id="e5-ux-mapping"></a>
### E5 field mapping to the UX Wallet components
| UX prop / field (`types.ts`, `Wallet/*.tsx`) | API source | Note for Dev |
|---|---|---|
| `WalletList.vouchers: WalletVoucher[]` | `GET /rewards/wallet` → `vouchers` | Pass through as-is. Already newest first. |
| `WalletVoucherCard.onSelect(voucherId)` / `VoucherDetail.voucher` | `GET /rewards/vouchers/:id` → `voucher` | `voucherId` = `voucher.id` (the `redemptions.id`, not the RDM code). |
| `voucher.status: 'Active' \| 'Used' \| 'Expired'` | `voucher_status()` | Same strings. The client never derives status. |
| `voucher.created_at` (shown as "Redeemed") | `redemptions.created_at` | Doc §6.4 calls it `redeemed_at`; there is no such column or field (Q-33). |
| `voucher.voucher_expires_at` | computed (R5.2) | Not a column. |
| `voucher.item.image` (D5) | `reward_items.image` | Field is `image`, not `image_url`. |
| `VoucherQrCode value` (D4) | `voucher.voucher_code` | No separate QR field. `renderQrCode` encodes the code string. |
| `voucher.item.fulfillment` | `redemptions.fulfillment` | Snapshot. |
| `voucher.address` | `address_*` columns | `null` for digital. |
| `MarkUsedConfirmModal.error: WalletError` | 404 / 409 / 500 envelope | `NETWORK_ERROR` and `INTERNAL_ERROR` get fixed copy; other codes show `error`. On 409 `ALREADY_USED`, Dev should close the modal and replace the voucher with `body.voucher` (do not show it as an error, since it is the replay of a committed request). On 409 `VOUCHER_EXPIRED`, keep the modal's error message and replace the voucher with `body.voucher` so the detail re-renders as Expired. |
| `MarkUsedConfirmModal.submitting` | request in flight | Disable double submit; the server is safe anyway. |
| `VoucherDetail.status = 'error'` + `error` | GET 404 `VOUCHER_NOT_FOUND` | Shows the server message "Voucher not found." |

---

## UX notes
UX must design the following screens, with every listed state. Reuse the design tokens defined in Doc §7 (`tokens.css`).

1. **Auth: Login / Create Account (tabs)**.
   - States: idle, live password-policy checklist (8+ chars, 1 uppercase, 1 number), inline field errors, submitting (button disabled), generic "Invalid email or password", "Email already registered", **locked** (a "try again in mm:ss" countdown from `retry_after_seconds`), network or server error.
   - Do NOT include the Mock's demo controls ("Simulate Failed Login", "Unlock Account (QA Reset)", "One-Click Demo Logins").
2. **Onboarding (3 steps, with a progress indicator)**.
   - (a) Carousel: 3 slides (Track Runs, Earn Points, Claim Rewards), dots, Back/Next, "Skip".
   - (b) Profile form: display name, gender select (Prefer not to say, Female, Male, Non-binary), DOB date picker, weight (kg), height (cm), weekly goal. The Mock shows a slider with 5, 30 and 60 km markers and a default of 15. Include validation states.
   - (c) Permissions: two toggles defaulting to ON, with "Skipped — you can enable later in Settings" feedback, a +250 Welcome Bonus card, and the "Complete Setup & Claim +250 PTS" action with submitting and error states.
   - Also design the resumed-onboarding state and "already onboarded" handling.
3. **Home / Profile dashboard**.
   - Avatar initial, name, email, Weekly Goal at a 0% placeholder (with no fake progress), a prominent balance (with an "—" unavailable state), and an expiring-soon banner that is hidden when null.
   - Ledger history list: +/− styling, label, timestamp, the complete history in one scrollable list (no "Load more" or paging; D6), plus empty, loading and error states. The expiring-soon banner shows only points still unspent.
4. **Edit Profile modal**. Fields: display name, weight, height and weekly goal, with validation, saving and error states.
5. **Catalog grid + Item detail** (minimal, to support redemption). Cards show image, title, cost and stock badge (In Stock / Out of Stock). The detail shows description, terms and fulfillment type. The "Redeem Now" button has three states: enabled, disabled "Need N more points", and disabled "Out of Stock".
6. **Confirm Redemption modal**.
   - It shows the item, the current balance, the deduction and the new balance. Do **not** display the idempotency key to users; the Mock shows one, but that was a demo affordance.
   - Physical items add a shipping address form with 5 fields and per-field errors.
   - States: submitting (locked against double-submit), success (shows RDM and RUN codes), out-of-stock (the item sold out while confirming), insufficient points, rolled-back error with "Try again" (which reuses the same key), and network-retry in progress.
7. **Session expired**. Any 401 sends the user to Login with a short notice.
8. **My Rewards wallet (E5)**. Already delivered by UX (`Wallet/`, see [UX deliverables](#ux-deliverables)); listed here so the DoD covers its states: list with All/Active/Used/Expired filter, loading, error and empty; voucher detail with item photo (D5), QR (D4), copy code, Used/Expired dimmed; Mark-as-used confirm, submitting, `VOUCHER_EXPIRED` error, and network/server error.

## QA test focus
Run everything against a real PostgreSQL 16 test DB (Doc §9). Concurrency tests must fire truly parallel requests (e.g. `Promise.all` with ≥ 10 requests through separate connections) and assert DB state, not only HTTP responses.

**Double redemption / race**
- Q1: Two users, an item with stock 1, parallel redeem. Expect exactly 1 success (201) and 1 `OUT_OF_STOCK`. Stock = 0, never −1. There is exactly 1 redemption row and the loser's ledger is unchanged.
- Q2: Same user, **different keys**, same item, a balance that covers 1. Expect exactly one 201 and the rest `INSUFFICIENT_POINTS`. Final `SUM(delta) >= 0`.
- Q3: Same user, **different items**, a balance that covers only one (this targets the per-user lock, [A-2]). Expect exactly one success and a balance that never goes negative.
- Q4: Fault injection mid-transaction (after the ledger INSERT, and again after the stock UPDATE). Ledger, stock and redemptions are byte-for-byte unchanged, and the response is 500 `ROLLED_BACK`.

**Idempotency replay**
- Q5: Same user, same key, 10 parallel requests. Expect exactly one 201 and nine 200s, identical `redemption_code` and `voucher_code` everywhere, 1 ledger row, 1 redemption row, and stock −1 (mirrors Deck p.6).
- Q6: Sequential replay after commit returns 200, `replayed:true`, and the `Idempotent-Replayed` header. Same key with a different item gives 422. Same key from a different user is independent (201). A key that failed earlier (409) can be reused successfully later. A body/header key mismatch gives 400.
- Q7: Code-collision retry. Stub the generator to return an existing code twice. Expect success on the 3rd attempt, and 500 `ROLLED_BACK` with no side effects once retries are exhausted.

**Ledger immutability**
- Q8: Direct SQL `UPDATE`, `DELETE` and `TRUNCATE` on `point_ledger` each raise `LEDGER_APPEND_ONLY`. Static check: `grep -RniE "update\s+point_ledger|delete\s+from\s+point_ledger|truncate\s+point_ledger" src/` returns nothing.
- Q9: The balance shown by `/auth/me`, `/profile`, `/rewards/catalog` and the redeem response equals `SUM(delta)` checked independently in SQL after every scenario.
- Q10: Welcome bonus race. 5 parallel `/onboarding` requests give exactly one welcome_bonus row, one 200 and four 409s. Expiry race: parallel `/profile` reads give exactly one `expiry_adjustment` per expired row that still had unspent points.
- Q11: FIFO expiry. Seed earnings with back-dated `expires_at` and redemptions in several orders (fully spent, partly spent, unspent, multiple earnings expiring at once). Assert each adjustment = the FIFO unspent amount, no adjustment for fully spent rows, and `SUM(delta) >= 0` after every pass. Also redeem while an earning expires inside the redeem transaction.

**Wallet (E5)**
- Q12: Concurrent mark-as-used. 10 parallel `POST /rewards/vouchers/:id/use` for one Active voucher (same user, separate connections). Expect exactly one 200 and nine 409 `ALREADY_USED`, all carrying the same `used_at`, and the DB `used_at` equal to it.
- Q13: Mark-as-used on an expired voucher. Fixture: a redemption inserted with a back-dated `created_at` so that `voucher_expires_at < now()` (insert directly; `created_at` cannot be UPDATEd because of the guard trigger). Expect 409 `VOUCHER_EXPIRED`, `used_at` still NULL, and GET returns `status = "Expired"`. Also: a voucher used before expiry and now past expiry returns `Used` on GET and 409 `ALREADY_USED` on POST.
- Q14: Cross-user access. User A requests B's voucher via GET `/rewards/vouchers/:id` and POST `/use`. Both return 404 `VOUCHER_NOT_FOUND`, with a status and body identical to a non-existent id. B's `used_at` is unchanged, and A's `/rewards/wallet` never lists B's vouchers.
- Q15: Status boundary. (a) SQL unit tests of `voucher_status(NULL, T, t)` for `t = T − 1 µs` → `Active`, `t = T` → `Expired`, `t = T + 1 µs` → `Expired`; `voucher_status(<ts>, T, T + 1 day)` → `Used`. (b) HTTP: vouchers seeded with `voucher_expires_at = now() + 1 min` and `now() − 1 min` read as `Active` and `Expired`. (c) `voucher_expires_at` in the response equals `created_at + voucher_valid_days` exactly. (d) The E4 redeem response uses the same derivation.
- Q16: Mark-as-used never changes points. Before and after every Q12–Q15 run, `SUM(delta)`, the `point_ledger` row count for the user and `reward_items.stock` are identical. Static check: the `markVoucherUsed` code path contains no `point_ledger` write.
- Q17: `redemptions` guard. Direct SQL UPDATE of any column other than `used_at`, clearing `used_at`, or setting it a second time each raise (`REDEMPTION_IMMUTABLE` / `REDEMPTION_USED_AT_ONCE`); `used_at < created_at` violates `redemptions_used_at_chk`. Static check: the only `UPDATE redemptions` in `src/` is the mark-as-used statement.

**Also**
- Lockout under parallel failures.
- Session sliding expiry, expired-session rejection, and logout invalidation.
- `/profile` returns the complete ledger (no pagination) within the < 500 ms target.
- DOB round-trips with no timezone shift.
- `/profile` and catalog respond in < 500 ms.
- Wallet, voucher detail and mark-as-used respond in < 500 ms.

## Definition of Done
- [ ] All AC-1.x through AC-5.x pass as automated Vitest integration tests (server, real PG16) plus component tests for each UX state (client), including the Wallet components wired to the E5 API.
- [ ] The QA suite Q1–Q17 (including the E5 wallet tests Q12–Q17) is green and stable across 3 consecutive runs.
- [ ] E5: the three wallet endpoints exist exactly as specified; `voucher_status()` and the `redemptions_guard_update` trigger are installed; mark-as-used writes no `point_ledger` row.
- [ ] `schema.sql` applies idempotently at startup, twice in a row on the same DB, with no errors. Every DDL object in this handoff exists with the exact constraint and index names.
- [ ] No `UPDATE`, `DELETE` or `TRUNCATE` on `point_ledger` anywhere in `src/` (grep gate). The append-only triggers are installed.
- [ ] All SQL is parameterized. No ORM. Every error response uses the JSON envelope with no stack traces.
- [ ] The `rr_session` cookie carries `HttpOnly`, `SameSite=Lax` and `Max-Age=86400` (plus `Secure` in production). No JWT, and no raw tokens in the DB.
- [ ] `npm run lint` (`tsc --noEmit`), `npm test` and `npm run build` all pass.
- [ ] UX designs exist for every state listed in UX notes, and the implementation matches them.
- [ ] Seed script loads 12 catalog items and demo users. The seed never uses the `welcome_bonus` reason.
- [ ] QA signs off in this handoff file. Each open question is resolved or explicitly deferred by the PO.

## Out of scope for Sprint 1
- GPS run tracking, step counting, HealthKit / Google Fit integration, the run-ingest and anti-cheat pipeline, and the "+20 PTS per km" earning rule. `run_credit` rows come from seed data only. Sources: BRD §2; Doc §13; Deck p.5 "NEXT"; Mock.
- SSO, email verification, password reset or change, email change, account deletion. Sources: BRD §4.1 note; not specified elsewhere.
- Catalog filters ("Eligible Now", "In Stock Only"), an admin or back-office UI, and inventory management. Sources: Mock; ADR-0011.
- Peer-to-peer transfers, tiered memberships, payment gateway (BRD §2). Push-notification delivery.
- Scheduled jobs: periodic expiry settlement (expiry runs on read only) and a session-cleanup job (Doc §13).
- `GET /api/users/:id` legacy endpoint (Q-21).
- Telemetry, data warehouse, object storage, BI (Deck p.5 "NEXT"). Rate limiting beyond the login lockout (Doc §13).
- Real weekly-goal progress (it stays a 0% placeholder) and avatar upload (BRD FR-3.1).

## Open Questions / Assumptions

### Doc conflicts (resolved per precedence, PO to confirm)
| # | Conflict | Sources | Spec decision |
|---|---|---|---|
| Q-1 | The BRD says "Delivered (as-built)" with 202/202 tests, yet the repo has no `src/`. | BRD header & §7; git status | **Decided (PO, 2026-12-06):** rebuild from scratch in this repo, following the documented as-built design. |
| Q-2 | The Mock says "JWT + Atomic Ledger" and "JWT Session Active". The BRD and Doc require server-side sessions with no JWT. | Mock; BRD FR-1.4; Doc §8; ADR-0004 | Server-side sessions with `rr_session`. No JWT. |
| Q-3 | The Mock names the ledger table `point_transactions`. The ER and BRD say `point_ledger`. | Mock; ER; BRD NFR | `point_ledger`. |
| Q-4 | Ledger pagination: the BRD and Doc say "complete history, no pagination" (D6), but the Sprint request requires pagination. | BRD FR-3.3; Doc §13; Sprint request | **Decided (PO, 2026-12-06):** no pagination; D6 stands. `/profile` returns the complete history and there is no `/profile/ledger` endpoint. |
| Q-5 | Onboarding field optionality: the BRD lists DOB, weight/height and goal as mandatory. The Doc API lists weight, height and goal as "optional". | BRD FR-2.3; Doc §5 | Required (BRD wins). Columns stay nullable until onboarding. |
| Q-6 | Idempotency key transport and format: the Doc uses a body field `idempotency_key` with a UUID. The Deck uses `idempotencyKey` (camelCase). The Mock shows `idem_9a8f2c`. The Sprint request says `Idempotency-Key`. | Doc §5, §6.4; Deck p.5; Mock | Accept both the body field (snake_case) and the header [A-15]. |
| Q-7 | The docs don't say what happens when a key is reused with a different payload. They only say "replay returns the original voucher". | BRD §4.4 note; Doc §6.4 | 422 `IDEMPOTENCY_KEY_MISMATCH` [A-18]. Alternative: always replay the original. **Confirm.** |
| Q-8 | The Doc and Deck lock **only** `reward_items FOR UPDATE`. The same user redeeming two different items at once could pass both balance checks and double-spend. | Doc §6.4; Deck p.5 step 9 | **Decided (PO, 2026-12-06):** lock `users` FOR UPDATE first, then `reward_items` [A-2]. |
| Q-9 | An expiry adjustment deducts the **full** amount of the expired earning row. If those points were already spent, the balance can go negative. Consumption order (FIFO or not) is undefined. | Doc §6.3; BRD FR-3.4 | **Decided (PO, 2026-12-06):** FIFO. Spending uses the earliest-expiring points first, and expiry deducts only the unspent part of each earning (R3.4, R3.5). The balance can never go negative. |
| Q-10 | Redeem HTTP statuses: the Deck gives replay 200, failures 409 and success 201. The Doc lists codes without statuses. | Deck p.5; Doc §5 | 404 for UNKNOWN_ITEM, 400 for INVALID_ADDRESS and 500 for ROLLED_BACK are assumed. |
| Q-11 | The Doc cites lockout as "FR-1.5" and "423-style", and mark-as-used as "FR-4.7". The BRD has neither FR-1.3, FR-1.5 nor FR-4.7. Lockout is FR-1.2. | Doc §5; BRD §4 | Use BRD numbering. 423 `ACCOUNT_LOCKED` [A-6]. |
| Q-12 | The BRD scope table lists "Email / SSO" as in scope, but the BRD §4.1 note puts SSO out of scope. | BRD §2 vs §4.1 | SSO out of scope. |
| Q-13 | Version drift: the file is named `v1_0`, its content is v1.2, and the Doc references "BRD v1.1". | BRD; Doc header | Content v1.2 is authoritative. |
| Q-14 | Handoff location: the Doc uses `.agents/work/<JIRA-KEY>/handoff.md`, CLAUDE.md uses `.agents/work/handoff.md`. | Doc §3, §12; CLAUDE.md | CLAUDE.md path. |
| Q-15 | The Deck says the profile holds "age". The BRD and ER store `date_of_birth`. | Deck p.2; BRD FR-2.3; ER | DOB. Age is derived if ever needed. |
| Q-19 | The ER notes "user_id ON DELETE CASCADE" without saying for which tables. A cascade into `point_ledger` would conflict with append-only. | ER; Doc §4.2 | sessions and redemptions CASCADE, point_ledger RESTRICT. No user deletion in Sprint 1. |
| Q-20 | The Doc's schema backfill `UPDATE point_ledger SET expires_at …` violates append-only. | Doc §4.3 | Not needed (greenfield). Forbidden. |
| Q-21 | `GET /api/users/:id` is unauthenticated, and the BRD itself flags it for hardening. | BRD §4.3 note, §7; Doc §5 | Do not build. |
| Q-22 | BRD Scenario 1 says "voucher code is generated in My Rewards", but the wallet is not part of the four Sprint 1 epics. | BRD §7, FR-4.5 | **Decided (PO, 2026-12-06):** wallet UI and API in Sprint 1 (E5) |
| Q-24 | The Mock shows weekly progress "9.0 km of 15 km (60%)". The BRD says it is a 0% placeholder. | Mock; BRD FR-3.1 | 0% placeholder. |
| Q-26 | The Mock has demo/QA controls (unlock, simulate failure, demo logins, "Log Sample 5km Run"). | Mock | Not built. |
| Q-28 | The exact list of 12 catalog items (titles, costs, stock, validity days, images) isn't fully given. The Mock has partial costs (350/500/600/750/900/1500). | Doc §11; Mock; BRD D3 | **PO to supply the seed list.** Minimum items are defined in E4. |
| Q-31 | Voucher expiry is not snapshotted. The ER has no `voucher_expires_at` (or status) column on `redemptions`, so expiry is `created_at + reward_items.voucher_valid_days` read live; changing `voucher_valid_days` (or `title`/`image`) later would retroactively change existing vouchers. `cost` and `fulfillment` are snapshotted, validity is not. | ER; Doc §4.2, §6.4; BRD D1 | Compute from the join (ER as-built) [A-24]. Harmless in Sprint 1 (seed-only catalog, no admin UI). **Decided (PO, 2026-12-06):** compute from the join; no snapshot column in Sprint 1. Revisit (snapshot `voucher_expires_at` at redeem) before any catalog-edit feature ships. |
| Q-32 | Retrying mark-as-used: the docs say only "sets used_at exactly once". Not defined whether a repeat returns 200 (idempotent) or an error. | Doc §5, §6.4 | 409 `ALREADY_USED` with the current voucher (original `used_at`) in the body; no idempotency key [A-20]. Concurrent requests: exactly one 200. **Decided (PO, 2026-12-06):** as specified. |
| Q-33 | Doc §6.4 calls the redemption timestamp `redeemed_at`; the ER and the E4/UX field are `created_at`. | Doc §6.4; ER; `types.ts` | **Decided (PO, 2026-12-06):** `created_at` (ER wins). No `redeemed_at` field. |
| Q-34 | Can physical (shipped) vouchers be "marked as used" by the user, and what does Used mean for them? The docs put no restriction on fulfillment type. | Doc §5; BRD FR-4.5 | Allowed for both types, self-service, honor system [A-23]. **Decided (PO, 2026-12-06):** as specified. |

### Assumptions (BA-inferred; each cites its basis)
- **A-1** Error `code` and `fields` added to the documented `{ "error": "…" }` envelope. Basis: Doc §5 lists "machine-readable failure codes" for redeem.
- **A-2** Per-user `users` row lock before any ledger write. Basis: CLAUDE.md "FOR UPDATE"; Q-8.
- **A-3** Field limits and ranges are not in any doc:
  - display_name ≤ 50; password ≤ 128; email ≤ 254.
  - weight 20–300 kg, height 50–272 cm, goal 1–200 km (the Mock slider runs 5–60).
  - DOB ≥ 1900; address field lengths; strict JSON number types.
  - No minimum age is specified (Q-16: PO to decide whether a minimum age such as 13+ or 16+ applies).
- **A-4** `Secure` cookie flag in production. Basis: Doc §13 "secure cookies (Secure) behind TLS".
- **A-5** The cookie is re-issued on every authenticated request so that the cookie's lifetime tracks the sliding DB expiry. Basis: Doc §6.1.
- **A-6** Lockout returns HTTP 423 with `retry_after_seconds`. Basis: Doc §5 "423-style lockout message"; Mock 15:00 countdown.
- **A-7** Login rotates (deletes) the old session presented in the cookie. Basis: general session-fixation hygiene; not in the docs.
- **A-8** Logout is idempotent and returns 204. Basis: Doc §5 "Destroys the session row, clears the cookie".
- **A-9** Permission toggles are client-only and not persisted. Basis: the ER has no column (Q-23).
- **A-10** "Past date" for DOB is checked against server `CURRENT_DATE`. Basis: Doc §6.2.
- **A-11** Editable fields: display name, weight, height and goal (Mock Edit modal). Gender and DOB are not editable. PATCH before onboarding returns 409. Basis: Mock; Doc §5.
- **A-12** `reason` enum `welcome_bonus | run_credit | redemption | expiry_adjustment`, plus the sign/expiry CHECKs. Basis: Doc §4.2–4.3, §6.3; Deck p.5 "run_credit".
- **A-13** *(Withdrawn by the Q-4 decision: no pagination.)*
- **A-14** Append-only is enforced by triggers, and tests reset by recreating the schema. Basis: ADR-0003; CLAUDE.md.
- **A-15** Dual key transport (body or header) with a format rule. Basis: Q-6.
- **A-16** The `XXX` in `RUN-XXX-####` is 3 random `[A-Z0-9]` characters. The Mock examples (`RUN-5KM-`, `RUN-BTL-`, `RUN-GEL-`) suggest an item-derived prefix, but the ER has no column for one (Q-17: PO to confirm whether a per-item prefix is required). Collisions retry up to 5 times. Q-18: the RDM 5-digit space caps the system at 100k redemptions.
- **A-17** A replay returns 200, `replayed:true` and the `Idempotent-Replayed: true` header. Basis: Deck p.5 step 5 "replay original voucher, 200".
- **A-18** Reusing a key for a different item returns 422. Basis: Q-7.
- **A-19** Voucher status is derived by one IMMUTABLE SQL function `voucher_status(used_at, voucher_expires_at, at)` called with `now()`; the boundary instant is Expired. Basis: Doc §6.4 "Used if used_at is set; else Expired when … ≤ now"; ADR-0008.
- **A-20** Mark-as-used replay rule: 409 `ALREADY_USED` with the voucher in the body, no idempotency key (state is the natural idempotency guard). `VOUCHER_EXPIRED` is also 409. Basis: Q-32; Q-10 style (state conflicts are 409).
- **A-21** `redemptions` UPDATE guard trigger (only `used_at`, NULL → timestamp, once) and `redemptions_used_at_chk`. Basis: CLAUDE.md append-only; Doc §5 "exactly once, never cleared".
- **A-22** The wallet returns the full list with no pagination and no server-side filter. Basis: Doc §5 "User's vouchers newest first"; D6 by analogy.
- **A-23** Mark-as-used is self-service for digital and physical vouchers. Basis: Q-34.
- **A-24** `voucher_expires_at` is computed from the live `reward_items.voucher_valid_days`. Basis: ER has no column; Q-31.
- **Q-23** Should permission choices be persisted for the later "re-prompt at a natural point" (BRD §4.2 note)? Deferred.
- **Q-25** What is the production CORS origin list? Doc §8 says it must be locked down. Needed before deploy, not in Sprint 1.
- **Q-27** Which `reason` should seed earnings use? `run_credit` is assumed (Deck p.5).
- **Q-29** Should API endpoints refuse non-onboarded users (other than PATCH /profile)? Assumed no. The client routes them by `is_onboarded`.
- **Q-30** Display name is collected at registration (Doc §5) and again at onboarding (BRD FR-2.3). Assumed: it is pre-filled at onboarding and can be overwritten there.

---
*Next: UX, design the screens in "UX notes". When you're done, append the design links and decisions below this line, set Status = READY FOR DEV, and set Next role = Dev.*

## UX deliverables

**Owner:** UX · **Date:** 2026-12-06 · **Location:** `src/client/components/` (index: `index.ts`, props reference: `README.md`)

The UX deliverable is a set of presentational React 18 + TypeScript + Tailwind components. They use props and callbacks only: no fetch, no API calls, no global state, no router. Prop names and error codes are the exact field names and codes in this handoff, and error props accept the API envelope `{ code, error?, fields? }` as-is. `NETWORK_ERROR` is a client-only code for a rejected fetch. Forms are controlled, run the client validators in `shared/validation.ts` (mirrors of R1.1, R1.2, R2.3, R2.4, R3.8 and R4.5), and call their submit callback only when the values are valid.

### Components
- **shared/**: `Button`, `TextField`, `SelectField`, `Modal` (focus trap, Escape, focus restore, scroll lock, non-dismissible while busy), `Badge`, `Alert`, `Spinner`, `Toggle` (`role="switch"`), `EmptyState`, `ItemImage` (photo with fallback), `CopyButton`, `BrandMark`, `AppShell` (sidebar/top bar, balance pill, nav, logout), `useCountdown`, `validation.ts`, `format.ts`.
- **Auth/**: `AuthScreen`, `LoginForm`, `RegisterForm`, `PasswordField`, `PasswordPolicyChecklist`, `LockoutBanner`, `SessionExpiredNotice`.
- **Onboarding/**: `OnboardingLayout`, `StepProgress`, `OnboardingCarousel`, `ProfileForm`, `WeeklyGoalSlider`, `PermissionsStep`.
- **Dashboard/**: `ProfileHeader`, `WeeklyGoalProgress`, `BalanceCard`, `ExpiringSoonBanner`, `LedgerList`, `EditProfileModal`.
- **Catalog/**: `CatalogGrid`, `CatalogCard`, `StockBadge`, `ItemDetailModal`, `RedeemButton`, `AddressForm`, `ConfirmRedemptionModal`, `getRedeemEligibility`.
- **Wallet/** (My Rewards, BRD FR-4.5): `WalletList`, `WalletVoucherCard`, `VoucherStatusBadge`, `VoucherDetail`, `VoucherQrCode`, `MarkUsedConfirmModal`.
- **Tokens**: `styles/tailwind.preset.ts` (brand indigo, volt accent, Inter/JetBrains Mono, `animate-enter`) and `styles/tokens.css` (CSS variables `--rr-*`, `.rr-range` slider, reduced motion).

### Screen → component mapping
| UX note / screen | State | Component (prop) |
|---|---|---|
| 1 Auth | tabs | `AuthScreen` (`tab`, `onTabChange`) |
| 1 Auth | live password checklist | `RegisterForm` → `PasswordPolicyChecklist` |
| 1 Auth | inline field errors | `LoginForm` / `RegisterForm` (`error.fields`) |
| 1 Auth | submitting | `submitting` (button disabled, `aria-busy`) |
| 1 Auth | invalid credentials | `LoginForm` `error.code='INVALID_CREDENTIALS'` → fixed generic copy |
| 1 Auth | email already registered | `RegisterForm` `error.code='EMAIL_TAKEN'` → inline on email + "Sign in instead" |
| 1 Auth | locked mm:ss | `LoginForm` `error.code='ACCOUNT_LOCKED'` + `retry_after_seconds` → `LockoutBanner` (submit disabled until 00:00, then `onLockExpired`) |
| 1 Auth | network / server error | `error.code='NETWORK_ERROR' \| 'INTERNAL_ERROR' \| 'MALFORMED_JSON'` |
| 2a Onboarding | carousel | `OnboardingCarousel` (`slide`, `onSkip` → step 2) inside `OnboardingLayout` (`step`) |
| 2b Onboarding | profile form + validation | `ProfileForm` (`values`, `fieldErrors`), `WeeklyGoalSlider` (5–60, step 5, default 15) |
| 2c Onboarding | permissions, +250 card, complete | `PermissionsStep` (`permissions`, `submitting`, `error`) |
| 2 Onboarding | resumed | `OnboardingLayout resumed` |
| 2 Onboarding | already onboarded | `PermissionsStep error.code='ALREADY_ONBOARDED'` → "Go to dashboard" |
| 2 Onboarding | server validation | `PermissionsStep error.code='VALIDATION_ERROR'` → "Review profile" (go back to step 2 and pass `fields` to `ProfileForm.fieldErrors`) |
| 3 Dashboard | profile header | `ProfileHeader` |
| 3 Dashboard | weekly goal 0% | `WeeklyGoalProgress` (`progress_pct` = `weekly_goal_progress_pct`) |
| 3 Dashboard | balance / "—" | `BalanceCard` (`balance: null` → "—") |
| 3 Dashboard | expiring soon | `ExpiringSoonBanner` (`expiring_soon: null` → renders nothing) |
| 3 Dashboard | ledger: full list, +/−, empty, loading, error | `LedgerList` (`items`, `status`) |
| 4 Edit Profile | validation, saving, error | `EditProfileModal` (`saving`, `error` incl. `ONBOARDING_INCOMPLETE`) |
| 5 Catalog | grid + cards + stock badge | `CatalogGrid`, `CatalogCard`, `StockBadge` |
| 5 Catalog | item detail | `ItemDetailModal` (incl. `UNKNOWN_ITEM`) |
| 5 Catalog | Redeem Now, 3 states | `RedeemButton` / `getRedeemEligibility` |
| 6 Confirm Redemption | balance → deduction → new balance | `ConfirmRedemptionModal phase='confirm'` |
| 6 Confirm Redemption | shipping address | `ConfirmRedemptionModal` → `AddressForm` (physical only; `INVALID_ADDRESS` fields `address.*`) |
| 6 Confirm Redemption | submitting (double-submit locked) | `phase='submitting'` |
| 6 Confirm Redemption | network retry in progress | `phase='retrying'` (`retryAttempt`, `maxRetries`) |
| 6 Confirm Redemption | success (RDM + RUN) | `phase='success'`, `result` (incl. `replayed`) |
| 6 Confirm Redemption | out of stock / insufficient points | `phase='error'`, `error.code='OUT_OF_STOCK'` / `'INSUFFICIENT_POINTS'` (`points_needed`) |
| 6 Confirm Redemption | rolled back + Try again | `phase='error'`, `error.code='ROLLED_BACK'` → `onTryAgain` (Dev reuses the same key) |
| 6 Confirm Redemption | network error + Try again | `phase='error'`, `error.code='NETWORK_ERROR'` → `onTryAgain` (Dev reuses the same key) |
| 7 Session expired | notice | `SessionExpiredNotice` passed as `AuthScreen notice` |
| My Rewards (FR-4.5) | list with Active/Used/Expired filter, loading, error, empty | `WalletList` (`vouchers`, `status`) + `WalletVoucherCard` + `VoucherStatusBadge` |
| My Rewards (FR-4.5) | voucher detail, QR (D4), item photo (D5) | `VoucherDetail` (`renderQrCode`) + `VoucherQrCode` |
| My Rewards (FR-4.5) | Mark as used: confirm, submitting, error | `VoucherDetail onRequestMarkUsed` → `MarkUsedConfirmModal` (`submitting`, `error`) |
| App layout | nav, balance pill, logout | `AppShell` |

### Design decisions and deviations from the Mock
1. **Removed demo/QA affordances (Q-26)**:
   - "Simulate Failed Login", "Unlock Account (QA Reset)", "One-Click Demo Logins", "Log Sample 5km Run", and the QA drawer.
   - The idempotency-key row in the confirm modal.
   - The "Failed Attempts: n/5" pill: the server is enumeration-safe and never returns a count.
   - The "JWT + Atomic Ledger" / "JWT Session Active" labels (Q-2) and the `point_transactions` table label (Q-3).
2. **Brand name**: the default is "Running & Earning" (Doc §7). The Mock says "StrideRewards" and the BRD says "Running & Rewards". `appName` is a prop on `AuthScreen` / `AppShell` / `BrandMark`. **PO to confirm.**
3. **Auth marketing pills**: "+20 PTS per km" is replaced with "+250 PTS Welcome bonus", because run earning is out of scope and the pill would promise it.
4. **Password checklist** shows only on Create Account. Login does not validate policy client-side; it only checks that both fields are filled. Login errors always use the fixed generic copy, whatever the server message says (R1.8).
5. **Weekly goal**: onboarding uses the Mock slider (5–60 km, step 5, default 15). The Edit Profile modal uses a number input with the server range 1–200 km (as the Mock does), so existing values outside the slider range are not clamped.
6. **Dashboard**:
   - No fake data: the "Verified Runner" badge, "HealthKit Synced", "9.0 km of 15 km (60%)" (Q-24) and "Ready to redeem across N rewards" are removed.
   - The ledger is a single scrollable list (`max-h` with keyboard-focusable scroll). The Mock's table, Audit ID column, search box and type filter are dropped. The handoff asks for none of them, and D6 is a full list.
   - Each row shows its label, timestamp, signed delta, the RDM code for redemptions and the expiry date for earnings.
7. **Catalog**:
   - The Mock's "Eligible Now" / "In Stock Only" filters are omitted (out of scope).
   - The stock badge shows "In Stock" or "Out of Stock" rather than a count ("8 in stock"). A stock of 1 shows "In Stock · Only 1 left". The detail view shows the exact count.
   - Item photos replace the Mock's emoji (D3), with a neutral fallback.
8. **Redeem button**: adds a defensive fourth state, "Balance unavailable", disabled when `balance` is null. Out of stock takes precedence over insufficient points, matching the server order.
9. **Confirm Redemption** is a single modal with a `phase` state machine. The Mock instead closed the modal and showed toasts. Errors are shown in place and always say "No points were deducted". On success the modal shows the codes, and the user then goes to My Rewards.
10. **Wallet (FR-4.5)**:
    - Status filter tabs come from the Mock.
    - The QR code area is included because BRD D4 calls for QR codes on wallet vouchers. It uses a `renderQrCode` slot, so the components stay library-free.
    - Used and Expired vouchers show a dimmed QR with a status overlay, a struck-through code, and no Copy or Mark-as-used.
    - "Mark as used" always goes through a confirm modal, because the action is one-way.
    - The Mock's decorative barcode is replaced by the D4 QR.
11. **Mock layout and colors kept**: the dark gradient balance card, volt accent for PTS, indigo primary, amber expiry banner, and emerald/rose for +/−. Emoji icons are replaced with SVGs.

### Notes for Dev
- **Idempotency**: generate the key in `ConfirmRedemptionModal.onConfirm` (one per attempt). Reuse it for automatic retries (`phase='retrying'`) and for `onTryAgain` after `ROLLED_BACK` or `NETWORK_ERROR`. Never render it.
- **Onboarding draft (R2.8)**: `ProfileFormValues`, `PermissionChoices`, `step` and `slide` are plain JSON. Key the draft by user id. Use `toOnboardingPayload(values)` for the strict-number request body.
- **Lockout**: pass the 423 body as `error`. Each new error object restarts the countdown.
- **Wallet data**: `WalletVoucher` uses the `redemption` fields already defined in E4 (`redemption_code`, `voucher_code`, `voucher_expires_at`, `status`, `used_at`, `item.image`, `cost`, `address`). The Mark-as-used error prop is `ApiError<string>`. The UI special-cases `NETWORK_ERROR` and `INTERNAL_ERROR` and otherwise shows the server `error` message, so it works with whatever codes the Wallet API spec defines.
- **Dependencies and Tailwind setup**: see `src/client/components/README.md`. They are react/react-dom 18, tailwindcss ^3.4 (preset), qrcode.react (optional, for D4), Inter / JetBrains Mono fonts, and Vitest + Testing Library for component tests.
- **Not run**: UX had no shell access, so the components have not been type-checked or rendered. Dev's first `tsc --noEmit` will be the first compile.

---

<a id="dev-deliverables"></a>
## Dev deliverables

**Owner:** Dev · **Date:** 2026-12-06 · **Status:** READY FOR QA · Nothing has been committed to git.

### How to run
1. Requirements: Node >= 22 (verified on v26.14.0) and PostgreSQL 16.
   - Without a local install: `docker run -d --name rr-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16`, then `CREATE DATABASE running_rewards;`, or point `DATABASE_URL` at `/postgres`.
2. Run `cp .env.example .env` and set the variables:
   - `DATABASE_URL`
   - `PORT` (default 4000)
   - `NODE_ENV`
   - `CORS_ORIGIN` (comma-separated; default `http://localhost:5173`)
   - optional `PG_POOL_MAX` (default 10), `TRUST_PROXY=1`, and `VITE_API_BASE` (client build)
3. Run `npm install`.
4. Run `npm run seed`.
   - It applies the schema, inserts the 12-item **placeholder** catalog and, unless `NODE_ENV=production`, the demo user `demo.runner@example.com` / `Runner123` with +1000 `run_credit`.
   - `npm run seed -- --no-demo` inserts the catalog only.
   - The seed is idempotent: `ON CONFLICT DO NOTHING`, so stock is never reset.
5. Run `npm run dev`. It starts the API on :4000 (`tsx watch`) and Vite on :5173. The dev client calls `http://localhost:4000/api` with `credentials: 'include'`, so CORS is exercised.
6. Other scripts:
   - `npm run build`: `tsc` builds the server to `dist/server` and copies `schema.sql`; Vite builds the client to `dist/client`.
   - `npm start`: runs `node dist/server/index.js`. With `NODE_ENV=production` it also serves `dist/client` same-origin.
   - `npm run typecheck`, also available as `npm run lint`: `tsc --noEmit` for the client and the server.
   - `npm test`: `vitest run --passWithNoTests`. QA owns the suites. Test files go in `src/**/*.test.ts(x)` or `tests/**`; component tests add `// @vitest-environment jsdom`.
7. Schema: `ensureSchema()` applies `src/server/schema.sql` at every server start and seed, under a `pg_advisory_lock`.
   - To reset a test DB: `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`, then `ensureSchema()` (A-14).
   - For in-process tests: `createApp()` from `src/server/app.ts` (it does not listen) and `setPool()` / `closePool()` from `src/server/db.ts`.

### File map
| Path | Purpose |
|---|---|
| `package.json`, `tsconfig.json` (client), `tsconfig.server.json` (server, NodeNext) | Scripts, deps, `engines.node >= 22` |
| `vite.config.ts`, `tailwind.config.ts` (UX preset), `postcss.config.js`, `index.html` | Client build; Vitest config |
| `.env.example`, `.gitignore` | Env template; ignores `node_modules`, `dist`, `.env` |
| `src/server/schema.sql` | Handoff DDL verbatim (E1–E5): tables, CHECKs, indexes, append-only triggers, `voucher_status()`, `redemptions_guard_update` |
| `src/server/db.ts` | `pg` pool, type parsers (1082 DATE→string, 1700 NUMERIC→number, 20 INT8→number), `withTransaction`, `ensureSchema`, `setPool`/`closePool` |
| `src/server/app.ts` / `index.ts` / `env.ts` | Express 5 app factory (CORS, JSON, routers, JSON 404 and error handler) / startup / `.env` loader (`process.loadEnvFile`) |
| `src/server/errors.ts` | `HttpError`, envelope `{ error, code, fields?, ...extra }`, global handler (`MALFORMED_JSON`, `INTERNAL_ERROR`, no stacks) |
| `src/server/validation.ts` | Server validators (R1.1, R1.2, R2.3, R2.4, R3.8, R4.4, R4.5, A-3) |
| `src/server/auth.ts` | scrypt, session tokens and cookie, `requireSession` (sliding expiry), `/api/auth/*`, lockout UPSERT |
| `src/server/ledger.ts` | `lockUser`, `getBalance` (SUM), FIFO `applyExpiryAdjustments` (R3.4), `getExpiringSoon` (R3.5), `settledBalance` |
| `src/server/onboarding.ts` | `POST /api/onboarding` (one txn, welcome bonus once) |
| `src/server/profile.ts` | `GET`/`PATCH /api/profile` (complete ledger, no pagination) |
| `src/server/rewards.ts` | Catalog, item detail, redeem (15-step algorithm), wallet, voucher detail, mark-as-used; test seams `codeGenerator`, `redeemHooks` |
| `src/server/users.ts` | Public user columns and lookup |
| `src/server/seed.ts` | Placeholder catalog and demo user |
| `src/client/main.tsx`, `index.css` | Entry: fonts (`@fontsource`), Tailwind directives, then `components/styles/tokens.css` |
| `src/client/App.tsx` | State routing: boot `/auth/me` → Auth / Onboarding (`is_onboarded=false`) / AppShell (Dashboard, Catalog, Wallet); global session-expired handler |
| `src/client/api.ts` | `fetch` wrapper (`credentials: 'include'`, timeout → `NETWORK_ERROR`, fresh error object per failure, 401 hook) |
| `src/client/onboardingDraft.ts` | R2.8 draft in `localStorage`, key `rr_onboarding_draft:<userId>` |
| `src/client/views/{Auth,Onboarding,Dashboard,Catalog,Wallet}View.tsx` | Containers that wire the UX components to the API |

### Endpoints implemented (all under `/api`; JSON envelope on every non-2xx)
| Method / path | Auth | Success | Errors |
|---|---|---|---|
| POST `/auth/register` | – | 201 `{user, balance:0}` + cookie | 400 `VALIDATION_ERROR`, 409 `EMAIL_TAKEN` (23505 on `users_email_uq`) |
| POST `/auth/login` | – | 200 `{user, balance}` + new cookie (old cookie's session rotated) | 400, 401 `INVALID_CREDENTIALS`, 423 `ACCOUNT_LOCKED` + `retry_after_seconds` |
| POST `/auth/logout` | optional | 204, cookie `Max-Age=0` | – |
| GET `/auth/me` | cookie | 200 `{user, balance}` (expiry pass first) | 401 `UNAUTHENTICATED` |
| POST `/onboarding` | cookie | 200 `{user, balance, welcome_bonus}` | 400, 401, 409 `ALREADY_ONBOARDED` |
| GET `/profile` | cookie | 200 `{user, balance, weekly_goal_progress_pct:0, expiring_soon, ledger:{items}}` | 401 |
| PATCH `/profile` | cookie | 200 `{user}` | 400, 401, 409 `ONBOARDING_INCOMPLETE` |
| GET `/rewards/catalog` | cookie | 200 `{balance, items}` | 401 |
| GET `/rewards/items/:id` | cookie | 200 `{balance, item}` | 400, 401, 404 `UNKNOWN_ITEM` |
| POST `/rewards/redeem` | cookie | 201 new / 200 replay (`replayed:true`, header `Idempotent-Replayed: true`) | 400 `VALIDATION_ERROR` / `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID` / `INVALID_ADDRESS`, 401, 404 `UNKNOWN_ITEM`, 409 `OUT_OF_STOCK` / `INSUFFICIENT_POINTS` (+`balance`,`cost`,`points_needed`), 422 `IDEMPOTENCY_KEY_MISMATCH`, 500 `ROLLED_BACK` |
| GET `/rewards/wallet` | cookie | 200 `{vouchers}` newest first | 401 |
| GET `/rewards/vouchers/:id` | cookie | 200 `{voucher}` | 400, 401, 404 `VOUCHER_NOT_FOUND` |
| POST `/rewards/vouchers/:id/use` | cookie | 200 `{voucher}` (Used) | 400, 401, 404, 409 `ALREADY_USED` / `VOUCHER_EXPIRED` (+`voucher`), 500 `INTERNAL_ERROR` |

Implementation notes for QA:
- **Locks:**
  - Every ledger-writing transaction (onboarding, redeem, the expiry pass in `/auth/me`, `/profile`, catalog and item detail) starts with `SELECT id FROM users WHERE id=$1 FOR UPDATE`.
  - Redeem then takes `reward_items … FOR UPDATE`.
  - Mark-as-used locks only the redemption (`FOR UPDATE OF r`), with no users lock and no ledger write.
- **Ledger writes:** the only `point_ledger` statements are INSERTs (`grep` gate is clean). The only `UPDATE redemptions` is the mark-as-used statement (`src/server/rewards.ts`).
- **Test seams** (in-process only):
  - Override `codeGenerator.generate` in `src/server/rewards.ts` to force code collisions (Q7).
  - Set `redeemHooks.afterLedgerInsert` / `afterStockUpdate` to a function that throws, for fault injection (AC-4.8, Q4).

### Deviations from the spec (with reasons)
1. **`requireSession` validates and slides in one statement**: `UPDATE sessions SET expires_at = now()+24h WHERE token_hash=$1 AND expires_at > now() RETURNING …`. The spec has a SELECT followed by an UPDATE; the single statement is equivalent and atomic.
2. **Welcome-bonus index name**: R2.7 mentions `point_ledger_welcome_bonus_uq`, while the DDL and ER use `idx_point_ledger_welcome_bonus`. The DDL name is used.
3. **Login with a password longer than 128 characters** returns 400 `VALIDATION_ERROR` with no scrypt call and no lockout increment. This applies the E1 edge case "no scrypt call on oversized input" to login as well.
   - Passwords containing Unicode are **accepted**. Length is counted in UTF-16 code units, the same as the client validator. The edge-case sentence "Unicode characters or longer than 128 characters: 400" reads ambiguously; **BA/PO, please confirm.**
4. **Balances on login, catalog and item detail run the expiry pass**, which takes the users lock, so every displayed balance equals the settled `SUM(delta)` (Q9 in QA focus). Onboarding also runs the pass before it returns `balance`.
5. **Additional error codes**:
   - 404 `NOT_FOUND` for unknown `/api/*` routes
   - 413 `PAYLOAD_TOO_LARGE` (JSON limit 32 kB)
   - 415 `UNSUPPORTED_MEDIA_TYPE`
   - Path-id 400s include `fields.id`.
   - PATCH with no editable field returns 400 with `fields.body`.
   - A disallowed PATCH key returns `fields.<key> = "This field cannot be edited."`
6. **Lockout UPSERT**: if a failure lands while the email is already locked (a race past step 2), `locked_until` is kept as is, not extended. `retry_after_seconds` is clamped to 1–900.
7. **Mark-as-used** computes `expired = now() >= created_at + voucher_valid_days` inside the locking SELECT, instead of returning `at` and `voucher_expires_at` and comparing in JS. The semantics are identical, including the boundary.
8. **Redeem in-lock replay (step 5)**: the server runs `ROLLBACK` and then builds the replay outside the transaction, the same way as the step-2 fast path. The replay `balance` is the current settled balance.
9. **Catalog order**: `ORDER BY cost, id`. The spec does not define an order.
10. **Cookies**: Express also emits an `Expires` attribute next to `Max-Age`. The cookie is cleared with `Max-Age=0`.
11. **Client session-expired notice**: it is shown for any **401 `UNAUTHENTICATED`** from a guarded call while signed in. It is **not** shown for:
    - login's 401 `INVALID_CREDENTIALS`, which is not a session problem;
    - the boot-time `/auth/me` probe of a signed-out visitor;
    - logout.

    This is how "any 401 shows the session-expired notice" was interpreted.
12. **Redemption key lifecycle**:
    - The key is generated at the first `onConfirm` and reused for automatic network retries (3 attempts, 15 s timeout each) and for "Try again".
    - Re-confirming after `INVALID_ADDRESS` reuses the same key, because nothing was persisted.
    - The key is cleared on success or when the modal closes, so the next redemption gets a new key.
13. **Framework and assets**:
    - Express 5 (stable) is used instead of 4, because it has native async error propagation.
    - Fonts come from `@fontsource`.
    - The QR code uses `qrcode.react` `QRCodeSVG` with `value = voucher.voucher_code` (R5.9).

### UX component fixes
**None.** All 56 files in `src/client/components/` compiled under `strict` TypeScript with zero errors on the first `tsc --noEmit`, and no component was modified.

### Verification results (actual)
| Check | Result |
|---|---|
| `npm install` | OK. npm 11 reported that the `esbuild` postinstall scripts are "not covered by allowScripts". They are not needed, because the platform binary `@esbuild/win32-x64` installed and the build works. |
| `npm run typecheck` (client + server) | **exit 0**, zero errors |
| `npm run build` | **exit 0**: server to `dist/server` (+ `schema.sql`); client to `dist/client` (JS 257 kB / 77 kB gzip; CSS 83 kB) |
| `npm test` | exit 0, "No test files found" (QA owns the suites) |
| PostgreSQL 16 via Docker | **Not available.** `docker run … postgres:16` failed with "failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine" because the Docker Desktop engine is not running. Not retried. No `psql` or `postgres` binary is installed. |
| Substitute DB | **PGlite 0.6.1 (PostgreSQL 19.0, WASM)** behind `@electric-sql/pglite-socket`, installed in a temp scratch directory and **not** a project dependency. All connections share **one** backend session, so the API ran with `PG_POOL_MAX=1` and requests were serialized. These results show that the SQL and the logic are correct. They **do not** prove PG16 behaviour or anything about locking or concurrency. |
| Schema idempotency | `ensureSchema` + seed ran twice on the same DB with no errors. Present: 3 triggers, 19 indexes with the exact handoff names, and the functions `voucher_status`, `redemptions_guard_update`, `point_ledger_append_only`. |
| Seed | 12 items inserted on run 1 and 0 on run 2. The demo user ledger is a single `run_credit:1000` row, with no `welcome_bonus`. |

Curl smoke test (46 requests, sequential, against the built server). Every status matched the spec:
- **Register:**
  - A weak password returns 400 with `fields.password`.
  - A valid registration returns 201 with `balance:0`, `is_onboarded:false` and `Set-Cookie: rr_session=…; Max-Age=86400; Path=/; HttpOnly; SameSite=Lax`.
  - Registering the same address in different case (including surrounding spaces) returns 409 `EMAIL_TAKEN`.
- **`/auth/me`:** 401 without a cookie, and 200 with one.
- **PATCH before onboarding:** 409 `ONBOARDING_INCOMPLETE`.
- **Onboarding:**
  - A future DOB together with `"68"` as a string returns 400 with `fields.date_of_birth` and `fields.weight_kg`.
  - A valid submission returns 200 with `balance:250` and `welcome_bonus.expires_at` = created + 12 months.
  - Repeating it returns 409 `ALREADY_ONBOARDED`.
- **Profile:**
  - `/profile` returns `balance:250`, a single "Welcome Bonus" item, `expiring_soon:null` and DOB `"1995-04-12"` with no shift.
  - PATCH `{email}` returns 400 with `fields.email`; PATCH `weekly_goal_km:30` returns 200.
- **Logout:** 204 with `Max-Age=0`.
- **Login:**
  - A wrong password and an unknown email both return 401 `INVALID_CREDENTIALS` with byte-identical bodies.
  - The demo login returns 200 with `balance:1000`.
- **Catalog and item detail:**
  - The catalog returns 200 with 12 items and `balance:1000`.
  - Item detail returns 200 for an existing item, 404 `UNKNOWN_ITEM` for a missing one, and 400 for `abc`.
- **Redeem, key validation:**
  - No key: 400 `IDEMPOTENCY_KEY_REQUIRED`.
  - Body and header keys differ: 400 `IDEMPOTENCY_KEY_INVALID`.
- **Redeem, Running Socks:**
  - The first request returns 201 with `RDM-42417` / `RUN-D7D-4731`, `status:"Active"`, `voucher_expires_at` = created + 30 days and `balance:400`.
  - Replaying the same key returns 200 with identical codes, `replayed:true` and the header `Idempotent-Replayed: true`.
  - The same key with a different item returns 422.
- **Redeem, other failures:**
  - VIP (1500): 409 `INSUFFICIENT_POINTS` with `balance:400, cost:1500, points_needed:1100`.
  - Physical item without a city: 400 `INVALID_ADDRESS` with `fields["address.city"]`.
  - Unknown item: 404.
- **Wallet:**
  - The wallet lists 1 voucher, and the voucher detail returns 200 with the same object.
  - Id `99999999999` returns 400.
  - Another user's voucher returns 404 `VOUCHER_NOT_FOUND` for both GET and `/use`.
- **Mark as used:**
  - With a body of `{used_at, user_id}`, which the server ignores, it returns 200 `Used`.
  - Repeating it returns 409 `ALREADY_USED` with the original `used_at`.
  - A missing id returns 404.
- **Ledger labels:** the demo `/profile` shows the redemption row labelled "Running Socks" with its `redemption_code`, and a balance of 400.
- **Error envelope:** malformed JSON returns 400 `MALFORMED_JSON`; an unknown route returns 404 JSON.
- **Lockout:** failures 1–5 each return 401, with the 5th setting the lock. A **correct** password afterwards returns 423 with `retry_after_seconds:900`. Before the lock, a correct login reset the counter (200).

DB-level checks (Node `pg` client plus HTTP):
- **Sessions:**
  - `token_hash` equals sha256 of the cookie, and the raw token is not stored.
  - After the expiry was shortened to 1 h, `/auth/me` slid it back to about 24 h and re-issued the cookie.
  - An expired session returns 401, clears the cookie and deletes the row.
  - A malformed cookie returns 401.
- **FIFO expiry:**
  - **AC-3.4a part 1** (+250 expired, +500 expiring in 20 days, −300): no adjustment, `balance 450`, `expiring_soon {total:450}`.
  - **Part 2** (both expired): a single adjustment of −450 on the +500 row, `balance 0`. A second read added no row.
  - **AC-3.4** (an unspent +100 that has expired): an adjustment of −100, balance 0.
- **Redemption state:**
  - The demo ledger holds `+1000, −600`, and `redemptions.ledger_id` points to the −600 row.
  - Running Socks stock went from 50 to 49.
  - A physical redemption stored the trimmed address.
  - The VIP item (stock 1) returned 201 and then 409 `OUT_OF_STOCK`.
  - The response balance equals `SUM(delta)` (3000).
- **Cross-user access:** GET and `/use` on another user's voucher return a body byte-identical to the one for a non-existent id. The owner's `used_at` is unchanged, and user A's wallet is `[]`.
- **Expired voucher** (redemption inserted back-dated by 60 days): GET returns `Expired`, and `/use` returns 409 `VOUCHER_EXPIRED` with an Expired voucher and `used_at` still NULL.
- **`voucher_status` boundaries:** `T − 1 µs` gives Active, `T` gives Expired, and a used voucher gives Used.
- **Triggers:**
  - UPDATE, DELETE and TRUNCATE on `point_ledger` raise `LEDGER_APPEND_ONLY`.
  - UPDATE of `cost` raises `REDEMPTION_IMMUTABLE`.
  - Clearing `used_at` or setting it a second time raises `REDEMPTION_USED_AT_ONCE`.
- **Rollback (in-process, through the seams):** each of the following returned **500 `ROLLED_BACK`** with the ledger rows, SUM, stock and redemption count unchanged:
  - a fault after the ledger INSERT
  - a fault after the stock UPDATE
  - 5 forced code collisions
- **Collision retry:** 2 forced collisions followed by a unique code returned 201 on attempt 3. That request reused the same key after the earlier failures, which also covers AC-4.11-style key reuse.
- **Static checks:**
  - `grep -RniE "update\s+point_ledger|delete\s+from\s+point_ledger|truncate\s+point_ledger" src/` returns nothing.
  - The only `UPDATE redemptions` is the mark-as-used statement.
  - The mark-as-used handler contains no `point_ledger` reference.

**Not verified**
- Anything on a real **PostgreSQL 16**.
- **Concurrency and row locks.** None of the following were run, and the PGlite single session cannot exercise them:
  - Q1–Q3 (stock and balance races)
  - Q5 (10 parallel same-key requests)
  - Q10 / AC-2.8 (parallel onboarding and the expiry race)
  - Q12 (parallel mark-as-used)
  - parallel lockout failures
- The **lockout expiry** path (AC-1.7, waiting 15 minutes or back-dating `locked_until`).
- The **client in a browser.** The React app was compiled and bundled but never rendered or clicked through. This includes the onboarding resume (AC-2.6), the 423 countdown, the retry and Try-again flows, the QR rendering and the session-expired notice.
- **Performance targets** (< 500 ms).
- **Component tests.**
- **The production static-serving path** (`NODE_ENV=production npm start`).

### Known gaps / open issues
- **Placeholder catalog (Q-28):** all 12 items in `src/server/seed.ts` are placeholders, and each description starts with "[Placeholder item pending PO catalog, Q-28]".
  - They are built from the Mock's costs (350/500/600/750/900/1500) plus filler (200/450/700/800/1200).
  - They satisfy the handoff minimums: Running Socks 600 digital; VIP Trail Race Entry Pass stock 1; physical Insulated Water Bottle, Reflective Armband and Running Cap.
  - All `image` values are `null`, so the UI shows its fallback, because there are no image assets.
  - **The PO must supply the real list.**
- **`npm audit`** reports 6 issues (3 moderate, 1 high, 2 critical), all in dev and build tooling: `vite@5` / `esbuild`, `vitest@2` / `@vitest/mocker` / `tinypool`.
  - The UX README pins `vite@^5`, so they were not upgraded.
  - None of them ship in the runtime bundle.
  - Revisit when QA picks the Vitest version.
- **Open questions:** Q-16 (minimum age), Q-17 (per-item voucher prefix; the 3 characters are currently random) and Q-18 (the RDM code space of 100k) are still open.
- **Not built:**
  - `REVOKE` and a dedicated DB role. The triggers enforce append-only regardless.
  - A session-cleanup job (out of scope; expired rows are deleted when read).
- **Express parser behaviour:**
  - A JSON body whose top level is an array or a scalar is treated as `{}`, which yields field-level `VALIDATION_ERROR`s.
  - `express.json` already rejects non-JSON as `MALFORMED_JSON`.
- **Concurrency risk to check first:** the redeem path relies on the users row lock to serialize same-key requests. The `idx_redemptions_user_idempotency` 23505 fallback (it replays) is present but was not exercised.

*Next: QA. Write and run the suites in "QA test focus" against a real PostgreSQL 16, starting with the concurrency cases listed under "Not verified". Record the results and sign-off below.*

---

<a id="qa-results"></a>
## QA results

**Owner:** QA · **Date:** 2026-12-06 · **Verdict:** **QA PASSED** for the scope below (no app bugs found). Nothing has been committed to git.

### Environment
- **PostgreSQL 16.15** (Debian 16.15-1.pgdg13+2, x86_64), the official `postgres:16` image in a disposable container started by QA:
  `docker run -d --name rr-qa-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=rr_test -p 127.0.0.1:55432:5432 postgres:16`
  - `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55432/rr_test` (test only).
  - For speed only, QA ran `ALTER SYSTEM SET fsync = off; ALTER SYSTEM SET synchronous_commit = off;` on this throwaway instance. This affects durability, not locking, isolation or constraint behaviour.
  - The container is **left running**. Remove it with `docker rm -f rr-qa-pg`.
  - The other compose stack on the host (`running-for-earning-db-1` on port 5433, from a different folder) was not touched.
- Node v26.14.0, Vitest 2.1.9, supertest 7 (new devDependencies: `supertest`, `@types/supertest`).
- Harness (`tests/integration/helpers.ts`):
  - The real `createApp()` listens on an ephemeral port (`127.0.0.1:0`). Requests go over real TCP via `supertest(baseUrl)`, so every request in a race uses its own HTTP connection and its own pg client (app pool `PG_POOL_MAX=10`).
  - Each test recreates the schema with `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` + `ensureSchema()` (A-14). Concurrency tests also reset before each iteration.
  - Fixtures (back-dated earnings, debits, back-dated vouchers) are direct INSERTs. A separate assertion pool checks DB state independently of the app.
  - Safety guard: the harness refuses to run unless the database name is `rr_test`.

### How to run
```bash
docker start rr-qa-pg            # or the docker run command above
npm run test:integration         # = vitest run --config vitest.integration.config.ts
# other DB: TEST_DATABASE_URL=postgres://…/rr_test npm run test:integration
```
- `vitest.integration.config.ts`: `fileParallelism: false`, `pool: 'forks'`, `testTimeout` 60 s, `hookTimeout` 120 s, node environment.
- `npm test` (unit/component) now excludes `tests/integration/**` (edit in `vite.config.ts`), because those suites need a DB. It still exits 0 with "No test files found".
- Runtime: about 38 s with fsync off (about 220 s with fsync on, because schema recreation dominates).
- The `[redeem] rolled back: Error: QA injected fault …` lines on stderr are expected; they come from the Q4/Q7 fault-injection tests.

### Results: 7 files, **54 passed / 0 failed / 0 skipped**
Stable across **4 consecutive full runs**, plus one earlier run of 51/51 before 3 tests were added. Races marked (x5) repeat 5 times on a fresh schema in every run.

| Suite / file | Test | AC / Q | Result |
|---|---|---|---|
| **1 Happy path** `01-happy-path.test.ts` | register → login (rotation, counter cleared) → /me slide → onboarding (+250 once, 409 repeat) → profile (45 rows, no pagination, newest first, balance = SUM) → catalog → redeem (201, RDM/RUN, −600 row, `ledger_id` link, stock −1) → profile label → wallet (Active, expiry = created + valid days, equals the redeem object) → mark-used (200, then 409 `ALREADY_USED`, same `used_at`, points/stock unchanged) → logout (204, `Max-Age=0`, row deleted, old cookie → 401) | AC-1.1, 1.4, 1.8, 1.10, 2.3, 2.7, 3.1, 3.2, 3.3, 4.1, 5.1, 5.6, 5.7, 5.10, Q9, Q15d, Q16 | PASS |
| | expired session → 401 with the cookie cleared; 8 guarded endpoints without a cookie → 401 JSON | AC-1.9, AC-1.11 | PASS |
| **2 Insufficient points** `02-insufficient-points.test.ts` | balance 300, cost 600 → 409 `INSUFFICIENT_POINTS` (`points_needed` 300), no ledger row, no redemption, stock unchanged | AC-4.2 | PASS |
| | key failed with 409, points added, same key → 201 | AC-4.11 | PASS |
| | cost == balance → 201, balance exactly 0; then cost 1 → 409, still 0 | boundary, R4.1 | PASS |
| | balance = cost − 1 → 409, `points_needed` 1 | boundary | PASS |
| | stock 0 → 409 `OUT_OF_STOCK` (before the balance check) and the balance is unchanged | AC-4.3 | PASS |
| **3 Idempotency** `03-idempotency.test.ts` | same key 4x sequentially → 201 + 3x 200 (`replayed:true`, `Idempotent-Replayed: true`, identical object); 1 ledger row, 1 redemption, stock −1 | AC-4.4, AC-4.10, Q6 | PASS |
| | same key, 4 / 10 / 20 parallel requests (x5 each; 20 exceeds the pool size) → exactly one 201, rest 200 with identical codes; 1 ledger row, 1 redemption, stock −1 | Q5 | PASS |
| | same key with a different item → 422, nothing changes | AC-4.5 | PASS |
| | key via header then via body → replay; both equal → replay; header ≠ body → 400 `IDEMPOTENCY_KEY_INVALID` | Q6, R4.4 | PASS |
| | no key → 400 `IDEMPOTENCY_KEY_REQUIRED`; malformed keys → 400 `IDEMPOTENCY_KEY_INVALID`; no side effects | AC-4.6 | PASS |
| | the same key for a different user is independent (201 + 201) | Q6 | PASS |
| | fault after the ledger INSERT → 500 `ROLLED_BACK`, ledger/stock/redemptions byte-identical; the same key then succeeds | Q4, AC-4.8 | PASS |
| | fault after the stock UPDATE → same | Q4, AC-4.8 | PASS |
| | 2 forced code collisions → 201 on attempt 3 | Q7 | PASS |
| | 5 collisions → 500 `ROLLED_BACK`, no side effects | Q7 | PASS |
| **4 Concurrency** `04-concurrency.test.ts` | two users, stock 1 → [201, 409 `OUT_OF_STOCK`], stock 0, 1 redemption, loser's ledger unchanged (x5) | Q1, AC-4.9 | PASS |
| | 10 users, stock 3 → 3x 201, 7x `OUT_OF_STOCK`, stock 0, global SUM correct (x5) | Q1 | PASS |
| | same user, 5 different keys, same item, balance covers 1 → one 201, 4x `INSUFFICIENT_POINTS`, SUM 0 (x5) | Q2 | PASS |
| | same user, 3 different items, balance covers 1 → one 201, SUM ≥ 0 and equal to the winner's balance (x5) | Q3, A-2 | PASS |
| | 5 parallel onboardings → one 200, 4x 409, one `welcome_bonus` row (x5) | Q10, AC-2.8 | PASS |
| | 10 parallel mark-used → one 200, 9x 409 `ALREADY_USED` with the same `used_at` (= DB); SUM, rows, stock unchanged (x5) | Q12, Q16 | PASS |
| | **barrier**: a test connection holds the users row lock; 6 different-key redeems were seen **simultaneously blocked** on it in `pg_stat_activity`; on release, exactly one 201 and five `INSUFFICIENT_POINTS` | Q2 (proof of true concurrency) | PASS |
| | **barrier**: the same with one key → one 201 and five 200 replays | Q5 (proof of true concurrency) | PASS |
| | two registrations race on the same email (different case) → [201, 409 `EMAIL_TAKEN`] | E1 edge case | PASS |
| **5 Expiry** `05-expiry.test.ts` | unspent expired +100 → one adjustment of −100 (`source_ledger_id`, label "Points expired"); a second read (/profile, /me) adds nothing | AC-3.4 | PASS |
| | partly spent: +500 expired, −300 → adjustment −200 only | Q11, R3.4 | PASS |
| | +250 expired (fully spent by −300), +500 live → no adjustment, balance 450, `expiring_soon` 450 | AC-3.4a | PASS |
| | +250 and +500 both expired, −300 → one adjustment of −450 on the +500 row, balance 0, idempotent | AC-3.4a | PASS |
| | fully spent +200 / −200 → no adjustment | Q11 | PASS |
| | several earnings expiring at once (fully / partly / unspent) → −50 and −300 only | Q11 | PASS |
| | 8 seeded random sequences: adjustments equal an independent JS FIFO model; each adjustment ≤ its source; SUM ≥ 0; the second pass adds nothing | AC-3.4b | PASS |
| | `expiring_soon` = unspent only (200 of 300) with the correct `earliest_expires_at`; null when fully spent | AC-3.5 | PASS |
| | expiry due at redeem time is applied inside the redeem txn before the balance check (success: balance 400 with a −600 adjustment; failure: 409 with balance 500, not 1100) | Deck p.5 step 6, Q11 | PASS |
| | 10 parallel /me, /profile and /catalog reads hitting the same expiry → exactly one adjustment row, all balances 40 (x5) | Q10 | PASS |
| | expired voucher → 409 `VOUCHER_EXPIRED` (voucher body Expired), `used_at` stays NULL, GET Expired, points/stock unchanged | Q13, AC-5.8 | PASS |
| | used before expiry, now past expiry → GET Used, POST 409 `ALREADY_USED` | AC-5.9, Q13 | PASS |
| | vouchers expiring at now+1 min / now−1 min → Active / Expired | Q15b | PASS |
| | `voucher_status()` at T−1 µs / T / T+1 µs / used → Active / Expired / Expired / Used | Q15a | PASS |
| **6 Lockout** `06-lockout.test.ts` | unknown email vs wrong password → identical 401 bodies (byte-equal) | AC-1.5, R1.8 | PASS |
| | 5 failures → each 401 (`locked_until` ≈ now + 15 min); 6th with the correct password → 423 `ACCOUNT_LOCKED`, `retry_after_seconds` in 1–900, no session cookie, counter not incremented; a case/space variant of the email is also locked | AC-1.6 | PASS |
| | an unknown email is locked the same way | R1.7 | PASS |
| | 4 failures, then success → counter row deleted; 4 more failures do not lock | AC-1.4 | PASS |
| | lock back-dated via SQL → correct login 200 and counter reset | AC-1.7 | PASS |
| | after an expired lock, the next failure restarts at count 1 with no lock | R1.7 | PASS |
| | 5 parallel failures → all 401, `failed_count` exactly 5 (no lost updates), locked (x5) | QA focus "lockout under parallel failures" | PASS |
| | 12 parallel failures → each 401 or 423, ≥ 5x 401, locked for ≤ 15 min, then correct login → 423 (x5) | same | PASS |
| **7 Immutability** `07-immutability.test.ts` | UPDATE / DELETE / TRUNCATE on `point_ledger` → `LEDGER_APPEND_ONLY`; the row is unchanged | AC-3.8, Q8 | PASS |
| | static grep gate over `src/`: no UPDATE/DELETE/TRUNCATE of `point_ledger` | Q8 | PASS |
| | `UPDATE redemptions SET cost` → `REDEMPTION_IMMUTABLE`; clearing `used_at` or setting it a second time → `REDEMPTION_USED_AT_ONCE` | AC-5.11, Q17 | PASS |
| | `used_at < created_at` → `redemptions_used_at_chk` | Q17 | PASS |

### Bugs found
**None.** No test failed in any run, so there were no app bugs, test bugs or flakes to classify. The concurrency-critical paths Dev could not verify on PGlite all held on real PG16:
- the users → reward_items lock order;
- the in-lock idempotency re-check;
- `FOR UPDATE OF r` for mark-used;
- the welcome-bonus partial unique index;
- the atomic lockout UPSERT;
- the expiry `ON CONFLICT DO NOTHING`.

Observations (not bugs; for BA/PO awareness):
1. **Lockout counter can exceed 5 under parallel failures.** The lock check (`src/server/auth.ts:208`) is a separate read before the scrypt verify, so concurrent failures that already passed the check still increment `failed_count`. The lock is set at the 5th failure and is not extended (Dev deviation 6). Behaviour matches R1.7. The only effect is that `failed_count` may read > 5, which is harmless.
2. **A failed redeem rolls back its own expiry adjustment.** When a redeem fails (e.g. 409 `INSUFFICIENT_POINTS`), the expiry adjustment computed inside that transaction (`src/server/rewards.ts:261`) is rolled back with it. The response `balance` still reflects the expiry, and the next read settles it again. This is consistent with "failed attempts persist nothing" (E4).

<a id="qa-not-covered"></a>
### Not covered (by this QA pass)
- **E1:** AC-1.2 (case-insensitive duplicate on sequential registration; only the race variant is covered) and AC-1.3 (password policy 400, no user row). Login password > 128 → 400 without a lockout increment (Dev deviation 3). Malformed cookie → 401. Multi-device sessions. `Secure` cookie under `NODE_ENV=production`.
- **E2:** AC-2.4 (onboarding validation 400, DB unchanged), the 400 edge cases for numbers-as-strings and invalid dates. AC-2.1, 2.2, 2.5, 2.6 and 2.9 are client/UI behaviour and need component or browser tests.
- **E3:** AC-3.6 and AC-3.7 (PATCH /profile), AC-3.9 (cross-user ledger scoping; covered only implicitly by per-user SUM assertions), PATCH before onboarding → 409. DOB round-trip is asserted in the happy path only through the onboarding response.
- **E4:** AC-4.7 (physical item with missing `address.city` → `INVALID_ADDRESS`) and physical redemption address storage; 404 `UNKNOWN_ITEM`; replay of a cost snapshot after a cost change.
- **E5:** AC-5.2 (3 vouchers newest first), AC-5.3 (empty wallet), AC-5.4 (voucher detail `item.image`), AC-5.5 / **Q14 (cross-user voucher access → identical 404)**, AC-5.12 (invalid ids → 400).
- **Performance targets** (< 500 ms for /profile, catalog, redeem, wallet, mark-used): not measured formally. Indicatively, the whole happy-path flow, including 45 ledger rows, completed in about 0.6 s end to end on the local Docker DB.
- **Schema idempotency** (`ensureSchema` twice on the same DB) and the exact-name check for every constraint and index (DoD).
- **Client:** component tests for the UX states, and an end-to-end browser run (React app never rendered).
- **`npm run build` / `npm run lint`:** not re-run by QA. The integration tests are not type-checked by `tsconfig*.json`; Vitest transpiles them without type-checking.

*Next: PO sign-off on the covered scope. Then QA (or Dev) adds the suites listed under "Not covered" (priority: Q14 cross-user 404, AC-4.7 address, AC-1.3 / AC-2.4 validation, PATCH /profile) and the client component tests needed for full DoD.*

## Sprint 1 sign-off
- **2026-12-06:** QA PASSED (54/54), signed off by the PO. Status set to SPRINT 1 COMPLETE.
- Carry-over to Sprint 2: QA not-covered items (cross-user voucher 404 Q14/AC-5.5, AC-4.7 address validation, validation 400s, PATCH /profile AC-3.6/3.7, wallet AC-5.2–5.4/5.12, client component and browser tests, < 500 ms performance), open questions Q-16, Q-17, Q-18, Q-28 (placeholder catalog), the product-name decision, and the npm audit findings in build/test tooling.

---
---

<a id="sprint-3"></a>
# Sprint 3 — Reward images on object storage (E7) and nightly points ETL into a star schema (E8)

| Field | Value |
|---|---|
| Ticket | S3 (Sprint 3, two epics: **E7 Reward images on object storage**, **E8 Points warehouse ETL**) |
| Status | **SPRINT 3 COMPLETE** (2026-12-06). QA passed (128/128 integration, 54/54 component tests on real PostgreSQL 16) and the PO signed off; see [S3 QA results](#s3-qa-results). The admin upload control (`Admin/RewardImageUpload`) carries over to the backlog. Earlier: READY FOR QA (Dev done; see [S3 Dev notes](#s3-dev-notes)). Previously READY FOR DEV: the PO accepted the BA defaults for S3-Q-1 … S3-Q-10, with one change to S3-Q-9 (`tsx` becomes a production dependency). See [S3 PO decisions](#s3-po-decisions). |
| Owner (current) | Dev → QA |
| Next role | **QA** (backend: 09-reward-images, 10-etl). UX (`Admin/RewardImageUpload`) is still deferred. |
| Date | 2026-12-06 |
| Stack | Unchanged: React 18 + Vite, Express 5 + Node 22 (TypeScript), PostgreSQL 16, `pg` driver, no ORM, parameterized SQL only. **New runtime deps (PO approved, S3-Q-8):** `@aws-sdk/client-s3` (v3), `multer` (`^2`, memory storage). `tsx` moves from `devDependencies` to `dependencies` (PO, S3-Q-9). No other new dependency. |
| Sources | **Deck p.6** = `project-docs/Running for Earning — Midterm Architecture Review.pdf`, slide 6 "05 · Core ledger and complete data flow" (there is no slide titled "Object Storage & Data Warehouse"; these are two **NEXT** boxes on slide 6, quoted below). **PO fixed scope** for Sprint 3 (the requirement list for `image_url`, the S3 upload route, `scripts/etl.ts`, `fact_points` / `dim_user` / `dim_date`). **Doc** `project-docs/running_earning_documentation.html` (ADR-0011 "no admin UI in MVP"; §13 "No admin UI, catalog via seed/SQL"). **BRD** persona "System Admin (Back-Office)". Sprint 1 archive (§0, R3.1, R3.2, R5.10) and the Sprint 2 conventions (S2.0). As-built code: `src/server/schema.sql`, `db.ts`, `auth.ts`, `rewards.ts`, `errors.ts`, `app.ts`, `.env.example`, `package.json`. |
| Precedence | PO fixed scope > Sprint 1/2 conventions (as built) > Deck. BA assumptions are **[S3-A-n]**, open questions **[S3-Q-n]** (prefix "S3-" = **Sprint 3**; Amazon S3 is always written "Amazon S3" or "object storage" in this section). |

### What Deck slide 6 says (verbatim from the two NEXT boxes, "needed for scale")
- **Object storage:** "S3 / MinIO for reward images, GPX tracks, voucher PDFs; **DB keeps only the path**." Arrow from `PostgreSQL · OLTP`.
- **Data warehouse:** "**nightly ELT from OLTP** into a star: `fact_runs`, `fact_points`, `fact_redemptions` · `dim_runner`, `dim_date`, `dim_reward`." It feeds **BI dashboards** ("retention, km per week, partner ROI").
- Same slide, BUILT: "`point_ledger` — append-only source of truth"; balance = `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id = $1`.

Differences between the slide and the PO scope, resolved by precedence (PO wins) and listed for confirmation: the slide says "DB keeps only the path", but the PO asks for an `image_url` column (S3-Q-1). The slide names `dim_runner`; the PO names `dim_user` (`dim_user` used). The slide lists 3 facts and 3 dims; Sprint 3 builds only `fact_points`, `dim_user`, `dim_date` (the rest are out of scope). The slide says ELT; the PO says ETL (the transform runs as SQL inside PostgreSQL, so either word fits; the file is `scripts/etl.ts`). The slide does not choose between presigned and server-side upload (see R7.4 for the justification). The slide does not mention admin auth.

---

## S3.0 Conventions inherited (still binding)
- Everything in **S2.0** still applies: `/api` base, JSON error envelope `{ error, code, fields?, ...extra }` on every non-2xx, no stack traces; identity only from the `rr_session` cookie via `requireSession` (401 `UNAUTHENTICATED`); no `user_id` read from body/query; `NUMERIC` → JSON number; ISO-8601 UTC timestamps.
- **There is no migrations folder.** Schema changes are made in `src/server/schema.sql`, which must stay **idempotent** (`IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP … IF EXISTS` + `CREATE`) and is applied by `ensureSchema()` at every boot under advisory lock `727_001`. "Migration" in this ticket means an idempotent block in `schema.sql` with a section header in the existing style: `-- ---------------------------------------------------------------- E7 (Sprint 3): …`. Constraint names follow `<table>_<column>_chk`; indexes `idx_<table>_<cols>`.
- **`point_ledger` is read-only for all Sprint 3 code.** E7 does not touch it. E8 only SELECTs from it. The existing triggers (`LEDGER_APPEND_ONLY`) stay as they are, and the Sprint 1 grep gate (`update\s+point_ledger|delete\s+from\s+point_ledger|truncate\s+point_ledger`) now also covers `scripts/`.
- Lock order users → reward_items is unchanged. E7 takes only a `reward_items` row lock (one UPDATE statement) and never takes the `users` lock, so it cannot deadlock with redeem.
- No secrets in code or in git. Every credential comes from the environment. `.env.example` gets placeholder keys with **empty** values only.

---

## Epic E7 — Reward images on object storage

### User stories
- **E7-S1** (Deck p.6 "S3 / MinIO for reward images"; BRD persona "System Admin (Back-Office)"): As a System Admin, I want to upload a photo for a reward item so that runners see the real product in the catalog and wallet.
- **E7-S2** (BRD D3/D5; Sprint 1 R5.10): As a runner, I want to see each reward's image, and a neat placeholder when there is none or it fails to load.
- **E7-S3** (Deck p.2 "Trust"): As the operator, I need only admins to be able to change catalog images, with only safe image types and sizes accepted.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R7.1 | **New column** `reward_items.image_url VARCHAR(512) NULL`, constraint `reward_items_image_url_chk CHECK (image_url IS NULL OR image_url ~ '^https?://[^[:space:]]+$')`. Nullable because existing rows have no image and an image is optional. 512 chars is enough for `S3_PUBLIC_BASE_URL` (≤ 200 chars, checked at startup, R7.10) plus the key (≤ 80 chars, R7.6). | PO scope; **[S3-A-1]** |
| R7.2 | **Existing rows:** after the `ALTER`, every existing row has `image_url = NULL` (no default, no backfill, no UPDATE in `schema.sql`). The legacy column `image VARCHAR(255) NULL` is **kept unchanged** (every seeded row has `image = NULL` today). It is not dropped in Sprint 3 because dropping a column is not idempotent-safe in the boot schema (S3-Q-2). | Sprint 1 seed (`image: null`); Doc ADR-0010 idempotent schema |
| R7.3 | **Read paths** (`GET /api/rewards/catalog`, `GET /api/rewards/items/:id`, `POST /api/rewards/redeem` response `item`, `GET /api/rewards/wallet`, `GET /api/rewards/vouchers/:id`): the JSON field stays named **`image`** (no client contract change) and its value becomes `COALESCE(ri.image_url, ri.image)`. `null` still means "no image". | Sprint 1 R5.10; **[S3-A-2]** |
| R7.4 | **Upload flow: server-side multipart (not presigned URLs).** Reasons: (1) the slide's rule "DB keeps only the path" means the DB must only ever hold a reference to an object the server **knows** exists. With a server-side upload, the URL is written only after `PutObject` succeeds, in one request. A presigned flow needs a second "confirm" call, trusts the client to report the key, and leaves orphans or dangling URLs when the client stops halfway. (2) The server can check the **real bytes** (magic numbers) and the exact size before anything reaches the bucket. A presigned PUT cannot enforce size or type, and a presigned POST policy can only check the declared Content-Type. (3) Uploads are rare, admin-only and ≤ 2 MiB, so proxying through Express costs nothing that matters. (4) Credentials never leave the server, and the same code works against Amazon S3 and MinIO (slide: "S3 / MinIO"). (5) The storage client sits behind one injectable interface, so tests run with no network (R7.11). | Deck p.6; PO scope; **[S3-A-3]** |
| R7.5 | **Allowed types and size:** `image/jpeg`, `image/png`, `image/webp` only. The type is determined by **sniffing the first bytes** (JPEG `FF D8 FF`; PNG `89 50 4E 47 0D 0A 1A 0A`; WebP `52 49 46 46 ?? ?? ?? ?? 57 45 42 50`). The part's declared `Content-Type` must be one of the three **and** equal the sniffed type, otherwise 415. SVG, GIF, HEIC, AVIF and everything else get 415 (SVG can carry script). Max size **2 MiB = 2 097 152 bytes** (inclusive), min 1 byte. Exactly **one** file part, named `image`; any other file field or a second file → 400. Text fields are ignored. | **[S3-A-4]** |
| R7.6 | **Object key:** `rewards/{item_id}/{uuid}.{ext}`. `uuid` = `crypto.randomUUID()`; `ext` = `jpg` / `png` / `webp` from the **sniffed** type. The client's filename is never used. Every upload gets a new key (no overwrite), so objects can be cached forever. Example: `rewards/3/0b9e…-…c1.webp`. | **[S3-A-5]** |
| R7.7 | **PutObject parameters:** `Bucket = S3_BUCKET`, `Key` per R7.6, `Body` = the buffer, `ContentType` = the sniffed type, `ContentLength` = the byte length, `CacheControl = 'public, max-age=31536000, immutable'`. No ACL parameter is sent: public read is configured on the bucket or CDN for the `rewards/` prefix (infra, S3-Q-3). | **[S3-A-6]** |
| R7.8 | **URL written to the DB:** `image_url = S3_PUBLIC_BASE_URL` (trailing `/` removed) + `'/'` + key. Example `https://cdn.example.com/rewards/3/<uuid>.webp`, or MinIO in dev `http://localhost:9000/rr-rewards/rewards/3/<uuid>.webp`. It is written with `UPDATE reward_items SET image_url = $1 WHERE id = $2 RETURNING id, slug, title, image_url` (single statement, autocommit, parameterized), **only after** `PutObject` succeeded. Only `image_url` changes; `cost`, `stock` and every other column are untouched. | PO scope; Deck "DB keeps only the path" (see S3-Q-1) |
| R7.9 | **Admin only.** New column `users.is_admin BOOLEAN NOT NULL DEFAULT false` (existing users become `false`). There is **no API** that sets it: an admin is made with SQL (`UPDATE users SET is_admin = true WHERE lower(email) = …`). New middleware `requireAdmin` (after `requireSession`) reads `SELECT is_admin FROM users WHERE id = $1`. If false → `403 FORBIDDEN`. `GET /api/auth/me` and the login/register responses add `"is_admin": boolean` to the `user` object so the client can show the admin control (a display hint only; the server always re-checks). | BRD persona "System Admin (Back-Office)"; Doc "no admin UI in MVP" (superseded by the PO's upload requirement for this one control); **[S3-A-7]** (S3-Q-4) |
| R7.10 | **Configuration (env, no secrets in code):** `S3_BUCKET` (required for uploads), `S3_REGION` (required, e.g. `eu-central-1`; MinIO: `us-east-1`), `S3_PUBLIC_BASE_URL` (required, `http(s)://…`, ≤ 200 chars, no query string), `S3_ENDPOINT` (optional; set for MinIO, e.g. `http://localhost:9000`), `S3_FORCE_PATH_STYLE` (optional, `1` for MinIO). **Credentials** come from the AWS SDK default provider chain: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (and optional `AWS_SESSION_TOKEN`), or an IAM role or instance profile in production. The code never reads, logs or passes credentials explicitly. If `S3_BUCKET`, `S3_REGION` or `S3_PUBLIC_BASE_URL` is missing, the server still **boots**. The upload route returns `503 STORAGE_NOT_CONFIGURED` and every other route works. Add these keys with **empty values** and comments to `.env.example`. | PO scope; **[S3-A-8]** |
| R7.11 | **Mockable storage seam.** New module `src/server/storage.ts`: `export interface ObjectStorage { putObject(p: { key: string; body: Buffer; contentType: string; cacheControl: string }): Promise<void>; deleteObject(key: string): Promise<void>; publicUrl(key: string): string }`, `getObjectStorage(): ObjectStorage | null` (lazily builds the `S3Client` implementation from env and returns `null` when the config is incomplete), and `setObjectStorage(s: ObjectStorage | null): void` for tests (same pattern as `setPool`). The route only talks to `getObjectStorage()` and never imports `@aws-sdk/*` directly. Test seam `imageHooks.afterPut?: () => Promise<void>` (same pattern as `runHooks`) for fault injection between `PutObject` and the DB UPDATE. | PO scope ("S3 client mockable"); **[S3-A-9]** |
| R7.12 | **Orphan handling:** if the DB UPDATE fails or affects 0 rows after a successful `PutObject`, call `deleteObject(key)` best effort (errors are only logged as `[images] orphan cleanup failed: <key>`). The previous object of a replaced image is **not** deleted (it may still be cached or referenced; cleanup is a later lifecycle rule, S3-Q-5). | **[S3-A-10]** |

### API contract — **POST `/api/admin/rewards/items/:id/image`** (cookie `rr_session`, admin)
```http
POST /api/admin/rewards/items/3/image
Content-Type: multipart/form-data; boundary=----x
------x
Content-Disposition: form-data; name="image"; filename="socks.webp"
Content-Type: image/webp

<binary, ≤ 2 097 152 bytes>
------x--
```
**200 OK**
```json
{ "item": { "id": 3, "slug": "running-socks", "title": "Running Socks",
            "image_url": "https://cdn.example.com/rewards/3/0b9e2f7a-5d1c-4c3e-9a51-6f2d8e7b11c1.webp",
            "image": "https://cdn.example.com/rewards/3/0b9e2f7a-5d1c-4c3e-9a51-6f2d8e7b11c1.webp" } }
```
(`image` = `COALESCE(image_url, image)`, as on the read paths.) Not idempotent by key: re-uploading creates a new object and replaces `image_url`. That is harmless because the last write wins and no points move, so no idempotency key is required (S3-Q-6).

| Status | code | When | Side effects |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` + `fields.id` "Must be a positive integer." | `:id` is not a positive int4 (reuse `parseIdParam` / `badId()` from `rewards.ts`) | none |
| 400 | `VALIDATION_ERROR` + `fields.image` | No `image` part; request is not `multipart/form-data`; an unexpected file field; more than one file; empty file (0 bytes); malformed multipart | none |
| 401 | `UNAUTHENTICATED` | No valid `rr_session` (checked **before** the body is read, so an anonymous upload is never buffered) | none |
| 403 | `FORBIDDEN` "Only admins can change reward images." | Session valid, `users.is_admin = false` (checked before the body is read) | none |
| 404 | `UNKNOWN_ITEM` | No `reward_items` row with that id (checked **before** `PutObject`) | none |
| 413 | `FILE_TOO_LARGE` + `"max_bytes": 2097152` | File part > 2 MiB (multer `LIMIT_FILE_SIZE`) | none |
| 415 | `UNSUPPORTED_IMAGE_TYPE` + `"allowed": ["image/jpeg","image/png","image/webp"]` | Declared type not allowed, or the sniffed type is unknown or differs from the declared one | none |
| 502 | `STORAGE_UNAVAILABLE` "The image could not be stored. Please try again." | `putObject` threw (network, credentials, bucket missing) | none (no DB change) |
| 503 | `STORAGE_NOT_CONFIGURED` | `getObjectStorage()` returned `null` | none |
| 500 | `INTERNAL_ERROR` | DB UPDATE failed after the put (orphan deleted best effort, R7.12) | object removed best effort; DB unchanged |

### Exact server algorithm (`src/server/admin.ts → adminRouter`; mounted `api.use('/admin', adminRouter)`)
1. `requireSession` (401) → `requireAdmin` (403). Both run before any body parsing.
2. `id = parseIdParam(req.params.id)` → 400 `fields.id`.
3. `storage = getObjectStorage()`; `null` → 503 `STORAGE_NOT_CONFIGURED`.
4. Parse with `multer({ storage: memoryStorage(), limits: { fileSize: 2_097_152, files: 1, fields: 10, parts: 12 } }).single('image')`, wrapped so multer errors map to the table (`LIMIT_FILE_SIZE` → 413, `LIMIT_UNEXPECTED_FILE` / `LIMIT_FILE_COUNT` → 400 `fields.image`; any other parse error → 400 `fields.image`). Multer is mounted **on this route only**. The global `express.json({ limit: '32kb' })` is unchanged.
5. `req.file` missing or `size === 0` → 400 `fields.image`.
6. Sniff the type (R7.5); mismatch or not allowed → 415.
7. `SELECT id FROM reward_items WHERE id = $1` → no row → 404 `UNKNOWN_ITEM`.
8. `key = \`rewards/${id}/${randomUUID()}.${ext}\``; `await storage.putObject(...)` (R7.7). Throw → 502, log `[images] put failed: <err.name>` (never the credentials or the full SDK error object).
9. `await imageHooks.afterPut?.()`.
10. `UPDATE reward_items SET image_url = $1 WHERE id = $2 RETURNING id, slug, title, image_url, COALESCE(image_url, image) AS image` with `$1 = storage.publicUrl(key)`. 0 rows → best-effort `deleteObject(key)`, 404 `UNKNOWN_ITEM`. Throw → best-effort `deleteObject(key)`, 500 `INTERNAL_ERROR`.
11. 200 with `{ item }`.

CORS: no change needed (`Content-Type` is already allowed; the multipart boundary is part of it). The client must **not** set `Content-Type` by hand when sending `FormData`.

### DB changes (add to `src/server/schema.sql`; idempotent)
```sql
-- ---------------------------------------------------------------- E7 (Sprint 3): reward images on object storage, admin flag
-- R7.1/R7.2: nullable, no default, no backfill (existing rows stay NULL). Re-running is a no-op (IF NOT EXISTS skips the whole clause).
ALTER TABLE reward_items ADD COLUMN IF NOT EXISTS image_url VARCHAR(512) NULL
  CONSTRAINT reward_items_image_url_chk CHECK (image_url IS NULL OR image_url ~ '^https?://[^[:space:]]+$');

-- R7.9: admins are made via SQL only; existing users become false.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false;
```
Place the `reward_items` statement right after `CREATE TABLE IF NOT EXISTS reward_items` and the `users` statement right after `users_email_uq`. No other DDL changes. No change to `point_ledger`, `runs`, `redemptions`, `sessions`, `login_attempts`.

### Acceptance criteria — E7 (new file `tests/integration/09-reward-images.test.ts`; Sprint 1 harness; a `FakeObjectStorage` injected with `setObjectStorage()` records `putObject`/`deleteObject` calls in memory; no network)
Fixtures: a 1×1 PNG, JPEG and WebP (valid magic bytes, a few hundred bytes); an admin user (`is_admin = true` set via SQL) and a normal onboarded user; seeded items.
- **AC-7.1 (schema)** `ensureSchema()` twice succeeds. `reward_items.image_url` is `character varying(512)`, nullable, no default; `reward_items_image_url_chk` exists; `users.is_admin` is `boolean NOT NULL DEFAULT false`. On a DB created by the Sprint 2 schema with seeded rows, applying the Sprint 3 schema leaves every existing `image_url` NULL, every `is_admin` false, and all other columns byte-identical.
- **AC-7.2 (happy path, each type)** Admin uploads a PNG / JPEG / WebP to item 3 → 200; `putObject` was called once with `key ~ ^rewards/3/[0-9a-f-]{36}\.(png|jpg|webp)$`, the sniffed `contentType`, the exact bytes, and `cacheControl = 'public, max-age=31536000, immutable'`; `reward_items.image_url` = `S3_PUBLIC_BASE_URL + '/' + key`; the response `item.image_url` and `item.image` equal it; `cost`, `stock`, `image` and the other columns are unchanged; `point_ledger` count and SUM unchanged.
- **AC-7.3 (read paths)** After AC-7.2, `GET /rewards/catalog`, `GET /rewards/items/3`, and the wallet and voucher detail of a voucher for item 3 return `image` = the new URL; an item without `image_url` still returns `image: null`.
- **AC-7.4 (replace)** A second upload to the same item → a different key; `image_url` = the newest URL; `deleteObject` **not** called for the old key.
- **AC-7.5 (unauthenticated)** No cookie, an unknown cookie, an expired session → 401 `UNAUTHENTICATED`; `putObject` not called; `image_url` unchanged.
- **AC-7.6 (not admin)** Normal user → 403 `FORBIDDEN`; `putObject` not called.
- **AC-7.7 (bad MIME)** Each → 415 `UNSUPPORTED_IMAGE_TYPE` with `allowed`, `putObject` not called, DB unchanged: a GIF (`image/gif`); an SVG (`image/svg+xml`); a text file renamed `x.png` with declared `image/png` (sniff fails); PNG bytes declared as `image/jpeg` (mismatch); `application/octet-stream`.
- **AC-7.8 (size)** Exactly 2 097 152 bytes (valid PNG header + padding) → 200; 2 097 153 bytes → 413 `FILE_TOO_LARGE`, `max_bytes = 2097152`, `putObject` not called; 0-byte file → 400 `fields.image`.
- **AC-7.9 (shape)** JSON body instead of multipart → 400 `fields.image`; file under field name `file` → 400; two `image` parts → 400; `:id` = `abc`, `0`, `-1`, `2147483648` → 400 `fields.id`; unknown id `999999` → 404 `UNKNOWN_ITEM` with `putObject` **not** called.
- **AC-7.10 (storage failures)** `setObjectStorage(null)` → 503 `STORAGE_NOT_CONFIGURED`. A fake whose `putObject` throws → 502 `STORAGE_UNAVAILABLE`, DB unchanged, the response has no stack or SDK detail. `imageHooks.afterPut` throws → 500 `INTERNAL_ERROR`; `deleteObject` called once with the same key that was put; `image_url` unchanged.
- **AC-7.11 (secrets)** Static gate: `grep -RniE "AKIA[0-9A-Z]{16}|aws_secret_access_key\s*[:=]\s*['\"][^'\"]+" src/ scripts/ .env.example` returns nothing; `.env.example` contains `S3_BUCKET=`, `S3_REGION=`, `S3_PUBLIC_BASE_URL=`, `S3_ENDPOINT=`, `S3_FORCE_PATH_STYLE=`, `AWS_ACCESS_KEY_ID=`, `AWS_SECRET_ACCESS_KEY=` with empty values. `src/server/admin.ts` does not import `@aws-sdk/*` (only `storage.ts` does).
- **AC-7.12 (no admin escalation)** `PATCH /api/profile`, `POST /api/onboarding` and `POST /api/auth/register` with `is_admin: true` in the body (ignored or rejected, as each endpoint already does for unknown fields) leave `users.is_admin` false. `/auth/me` returns `user.is_admin` (true for the admin fixture, false otherwise).
- **AC-7.13 (concurrency)** An image upload to item 3 running while 5 parallel redemptions of item 3 run: all redemptions behave as in E4 (stock decremented exactly once per 201), `image_url` = the uploaded URL, no deadlock (test finishes < 10 s).
### Edge cases (E7)
- A WebP with a valid RIFF header but `WAVE` instead of `WEBP` → 415.
- Client sends `Content-Type: image/jpg` (non-standard) → 415 (only `image/jpeg` is accepted). UX sends what the browser reports.
- A large body sent by a non-admin is rejected with 403 before multer reads it (the request stream is drained or closed by Express; no buffering).
- `S3_PUBLIC_BASE_URL` with a trailing slash → still exactly one `/` between base and key.
- Image dimensions are not validated or resized in Sprint 3 (S3-Q-7). UX crops with CSS `object-cover`.

---

## Epic E8 — Points warehouse ETL (`scripts/etl.ts`)

### User stories
- **E8-S1** (Deck p.6 "nightly ELT from OLTP into a star"): As an analyst, I want point movements copied nightly into a star schema so that BI dashboards (retention, partner ROI) never query the OLTP tables.
- **E8-S2** (Deck p.2 "Every point traceable"; CLAUDE.md ledger rule): As the operator, I need warehouse totals to reconcile exactly with `SUM(point_ledger.delta)` and the ETL never to modify the ledger.
- **E8-S3** (PO scope "idempotency"): As the operator, I need to be able to re-run the ETL at any time (after a failure, by hand, or twice by cron) without duplicating facts or changing totals.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R8.1 | **Location:** the warehouse lives in the **same PostgreSQL 16 database, schema `dw`** (`dw.fact_points`, `dw.dim_user`, `dw.dim_date`, `dw.etl_runs`). It has **no foreign keys into `public`** (decoupled; a later move to a separate DB needs no change to the star). DDL is in a new file `src/server/dw-schema.sql` (idempotent, same rules as `schema.sql`), applied by `ensureDwSchema()` at the start of every ETL run, **not** at server boot. | Deck p.6 star; **[S3-A-11]** (S3-Q-9) |
| R8.2 | **Ledger is read-only.** The ETL only `SELECT`s from `public.point_ledger` and `public.users`. No INSERT, UPDATE, DELETE, TRUNCATE, DDL or lock (`FOR UPDATE` / `FOR SHARE`) on any `public` table. Enforced by a static gate over `scripts/` and `src/server/etl.ts` and by AC-8.9. | CLAUDE.md; R3.1; PO scope |
| R8.3 | **Grain:** `dw.fact_points` = exactly **one row per `point_ledger` row** (all reasons: `welcome_bonus`, `run_credit`, `redemption`, `expiry_adjustment`). `points` = `delta` (signed). `dw.dim_user` = one row per `users.id` (SCD type 1: overwritten in place, no history). `dw.dim_date` = one row per **UTC calendar date**. | Deck p.6; PO scope; **[S3-A-12]** (UTC, S3-Q-10) |
| R8.4 | **PII minimisation:** `dim_user` holds no email, password hash, display name or full date of birth (only `birth_year`). | GDPR-style minimisation; **[S3-A-13]** |
| R8.5 | **Incremental strategy: watermark on `point_ledger.id`** (the immutable, indexed SERIAL PK). `created_at` is **not** used as the watermark because it is the inserting transaction's *start* time (`now()`) and can be out of order with commit order. `from_id` = `COALESCE(MAX(watermark_to) FROM dw.etl_runs WHERE status = 'succeeded', 0)`. Candidate rows: `pl.id > GREATEST(from_id - ETL_GAP_SWEEP_IDS, 0) AND NOT EXISTS (SELECT 1 FROM dw.fact_points f WHERE f.ledger_id = pl.id)`. `ETL_GAP_SWEEP_IDS` (env, default `10000`, integer ≥ 0) re-checks the last N ids below the watermark. This catches a ledger row whose id was allocated before the previous run's read but whose transaction committed after it (an id gap). The `NOT EXISTS` plus `ON CONFLICT` make the overlap free of duplicates. `watermark_to` = `GREATEST(from_id, MAX(id) of the candidate rows)`. | PO scope; **[S3-A-14]** |
| R8.6 | **One transaction per run, consistent snapshot.** All reads and writes of a run happen in **one** `BEGIN ISOLATION LEVEL REPEATABLE READ` … `COMMIT`. Any error → `ROLLBACK`: no fact, dim or `etl_runs` 'succeeded' row is persisted, and the watermark does not move. | PO scope |
| R8.7 | **Idempotency mechanisms:** (a) `dw.fact_points.ledger_id` is the **PRIMARY KEY**; facts are written with `INSERT … ON CONFLICT (ledger_id) DO NOTHING`. Ledger rows are immutable, so an existing fact is never updated. (b) `dim_date`: `INSERT … ON CONFLICT (date_key) DO NOTHING`. (c) `dim_user`: `INSERT … ON CONFLICT (user_id) DO UPDATE SET … WHERE (dim_user.<attrs>) IS DISTINCT FROM (EXCLUDED.<attrs>)`, so a re-run with unchanged source rewrites nothing (and `etl_updated_at` does not move). (d) Watermark in `dw.etl_runs`. (e) In-transaction reconciliation (R8.9) fails the run instead of committing a mismatch. Result: running twice over the same source data gives identical row counts and identical `SUM(points)` (the second run inserts 0 facts and 0 dates and updates 0 users). | PO scope |
| R8.8 | **Concurrent-run protection:** before `BEGIN`, on the same dedicated connection, `SELECT pg_try_advisory_lock(727002)` (key next to the schema lock `727_001` in `db.ts`). `false` → log `[etl] another run holds the lock; skipping`, release the connection, **exit code 3**, nothing written (no `etl_runs` row). The lock is released with `pg_advisory_unlock(727002)` in `finally`; a crashed process releases it when its connection closes. It is a session lock taken **before** the REPEATABLE READ snapshot so a run never starts on a snapshot older than a run that just committed. | PO scope; **[S3-A-15]** |
| R8.9 | **Built-in reconciliation (inside the same transaction, before COMMIT):** (1) `SELECT COUNT(*), COALESCE(SUM(delta),0) FROM point_ledger WHERE id <= watermark_to` must equal `SELECT COUNT(*), COALESCE(SUM(points),0) FROM dw.fact_points WHERE ledger_id <= watermark_to`; (2) the per-user check `SELECT COUNT(*) FROM (SELECT user_id, SUM(delta) s FROM point_ledger WHERE id <= $to GROUP BY 1) l FULL JOIN (SELECT user_id, SUM(points) s FROM dw.fact_points WHERE ledger_id <= $to GROUP BY 1) f USING (user_id) WHERE l.s IS DISTINCT FROM f.s` must be `0`. Both read the same snapshot, so they are exact. Failure → `ROLLBACK`, error `RECONCILIATION_FAILED`, exit 1. | PO scope (reconciliation); Deck p.2 "Every point traceable" |
| R8.10 | **Failure record:** after a `ROLLBACK`, the script inserts (autocommit, best effort) `dw.etl_runs (status='failed', watermark_from, watermark_to = watermark_from, error = <message, max 1000 chars, no stack>)`. Failed rows never move the watermark (R8.5 reads only `succeeded`). | **[S3-A-16]** |
| R8.11 | **Invocation:** `npm run etl` → `tsx scripts/etl.ts` (add the script to `package.json`). Logic lives in `src/server/etl.ts` (`export async function runEtl(opts?: { pool?: pg.Pool; gapSweepIds?: number }): Promise<EtlResult>`) so it is type-checked by `tsconfig.server.json` and callable in-process by tests. `scripts/etl.ts` is a thin CLI: `loadEnv()`, `runEtl()`, prints **one JSON line** to stdout, `closePool()`, `process.exit(code)`. Exit codes: `0` succeeded (including a no-op run), `1` failed (rolled back), `2` configuration error (e.g. `DATABASE_URL` missing, bad `ETL_GAP_SWEEP_IDS`), `3` skipped (lock held). No CLI flags in Sprint 3. Env: `DATABASE_URL` (required), `ETL_GAP_SWEEP_IDS` (optional). Add `scripts` to the `typecheck` script (for example a `tsconfig.scripts.json` that includes `scripts/`) so `npm run lint` covers it. | PO scope; **[S3-A-17]** |
| R8.12 | **Schedule:** nightly at **02:30 UTC**, from the host or container crontab (no in-process scheduler, no new dependency): `30 2 * * * cd /app && npm run etl >> /var/log/rr-etl.log 2>&1`. Re-running by hand at any time is safe (R8.7, R8.8). Production packaging: `tsx` is a production dependency (PO decision on S3-Q-9), so `npm run etl` works in the production container. | Deck p.6 "nightly"; **[S3-A-18]** |

### DDL — `src/server/dw-schema.sql` (idempotent; exact names, QA checks them)
```sql
-- Running & Earning warehouse (Sprint 3, E8). Star schema in schema "dw". Applied by ensureDwSchema() at the start of every ETL run.
-- No FKs into public. Re-runnable. A full rebuild = DROP SCHEMA dw CASCADE, then run the ETL (watermark restarts at 0).
CREATE SCHEMA IF NOT EXISTS dw;

CREATE TABLE IF NOT EXISTS dw.etl_runs (
  id               BIGSERIAL    PRIMARY KEY,
  job              VARCHAR(32)  NOT NULL DEFAULT 'points' CONSTRAINT etl_runs_job_chk CHECK (job IN ('points')),
  status           VARCHAR(10)  NOT NULL CONSTRAINT etl_runs_status_chk CHECK (status IN ('succeeded','failed')),
  started_at       TIMESTAMPTZ  NOT NULL,
  finished_at      TIMESTAMPTZ  NOT NULL DEFAULT clock_timestamp(),
  watermark_from   INT          NOT NULL CONSTRAINT etl_runs_from_chk CHECK (watermark_from >= 0),
  watermark_to     INT          NOT NULL,
  rows_read        INT          NOT NULL DEFAULT 0,
  facts_inserted   INT          NOT NULL DEFAULT 0,
  users_upserted   INT          NOT NULL DEFAULT 0,
  dates_inserted   INT          NOT NULL DEFAULT 0,
  error            VARCHAR(1000) NULL,
  CONSTRAINT etl_runs_window_chk CHECK (watermark_to >= watermark_from),
  CONSTRAINT etl_runs_error_chk  CHECK ((status = 'failed') = (error IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_etl_runs_job_status_to ON dw.etl_runs (job, status, watermark_to DESC);

-- Grain: one row per UTC calendar date.
CREATE TABLE IF NOT EXISTS dw.dim_date (
  date_key      INT       PRIMARY KEY,                     -- YYYYMMDD, e.g. 20261206
  full_date     DATE      NOT NULL CONSTRAINT dim_date_full_date_key UNIQUE,
  year          SMALLINT  NOT NULL,
  quarter       SMALLINT  NOT NULL CONSTRAINT dim_date_quarter_chk CHECK (quarter BETWEEN 1 AND 4),
  month         SMALLINT  NOT NULL CONSTRAINT dim_date_month_chk   CHECK (month BETWEEN 1 AND 12),
  day_of_month  SMALLINT  NOT NULL,
  iso_year      SMALLINT  NOT NULL,
  iso_week      SMALLINT  NOT NULL CONSTRAINT dim_date_iso_week_chk CHECK (iso_week BETWEEN 1 AND 53),
  iso_dow       SMALLINT  NOT NULL CONSTRAINT dim_date_iso_dow_chk  CHECK (iso_dow BETWEEN 1 AND 7),   -- 1 = Monday
  is_weekend    BOOLEAN   NOT NULL,
  CONSTRAINT dim_date_key_matches_chk CHECK (date_key = (to_char(full_date, 'YYYYMMDD'))::int)
);

-- Grain: one row per users.id (SCD type 1). No PII beyond the listed attributes (R8.4).
CREATE TABLE IF NOT EXISTS dw.dim_user (
  user_id           INT          PRIMARY KEY,               -- = public.users.id (durable natural key)
  signup_date_key   INT          NOT NULL REFERENCES dw.dim_date(date_key),
  gender            VARCHAR(20)  NULL,
  birth_year        SMALLINT     NULL,
  weekly_goal_km    NUMERIC(5,1) NULL,
  is_onboarded      BOOLEAN      NOT NULL,
  etl_updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Grain: one row per public.point_ledger row. ledger_id PK = the idempotency key of the load.
CREATE TABLE IF NOT EXISTS dw.fact_points (
  ledger_id          INT          PRIMARY KEY,              -- = public.point_ledger.id (degenerate dimension)
  user_id            INT          NOT NULL REFERENCES dw.dim_user(user_id),
  date_key           INT          NOT NULL REFERENCES dw.dim_date(date_key),   -- UTC date of ledger created_at
  points             INT          NOT NULL CONSTRAINT fact_points_points_chk CHECK (points <> 0),   -- = delta (signed)
  reason             VARCHAR(32)  NOT NULL CONSTRAINT fact_points_reason_chk
                       CHECK (reason IN ('welcome_bonus','run_credit','redemption','expiry_adjustment')),
  source_ledger_id   INT          NULL,                     -- expiry_adjustment → the earning row
  expires_at         TIMESTAMPTZ  NULL,
  ledger_created_at  TIMESTAMPTZ  NOT NULL,
  etl_run_id         BIGINT       NOT NULL REFERENCES dw.etl_runs(id),
  loaded_at          TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fact_points_user_date ON dw.fact_points (user_id, date_key);
CREATE INDEX IF NOT EXISTS idx_fact_points_date      ON dw.fact_points (date_key);
```
Note: `fact_points.etl_run_id` references the `succeeded` `etl_runs` row of the run that loaded it. So the run row is inserted **first** in the transaction (status `succeeded`, counters 0, `watermark_to = watermark_from`) and its counters and `watermark_to` are set by an `UPDATE dw.etl_runs … WHERE id = $run` just before COMMIT. If the run fails, that row is rolled back with everything else (R8.6), and R8.10 then inserts the `failed` row.

### Exact ETL algorithm (`src/server/etl.ts → runEtl`)
1. `client = await pool.connect()`; `SELECT pg_try_advisory_lock(727002)`. `false` → release, return `{ status: 'skipped' }` (CLI exit 3).
2. `ensureDwSchema(client)` (reads `dw-schema.sql`; runs outside the data transaction, under the ETL lock).
3. `BEGIN ISOLATION LEVEL REPEATABLE READ`; `started_at = clock_timestamp()`.
4. `from_id = SELECT COALESCE(MAX(watermark_to),0) FROM dw.etl_runs WHERE job='points' AND status='succeeded'`.
5. `INSERT INTO dw.etl_runs (job, status, started_at, watermark_from, watermark_to) VALUES ('points','succeeded',$started,$from,$from) RETURNING id` → `run_id`.
6. Materialize the batch: `CREATE TEMP TABLE etl_batch ON COMMIT DROP AS SELECT pl.id, pl.user_id, pl.delta, pl.reason, pl.source_ledger_id, pl.expires_at, pl.created_at FROM point_ledger pl WHERE pl.id > GREATEST($from - $sweep, 0) AND NOT EXISTS (SELECT 1 FROM dw.fact_points f WHERE f.ledger_id = pl.id)`. `rows_read` = its row count; `to_id = GREATEST($from, COALESCE(MAX(id),0))`.
7. **dim_date**: insert every date from `LEAST(min batch created date, min users.created_at date)` to `GREATEST(max batch created date, max users.created_at date)` (all `AT TIME ZONE 'UTC'`), from `generate_series`, `ON CONFLICT (date_key) DO NOTHING` → `dates_inserted`. Skip when both sets are empty.
8. **dim_user**: `INSERT INTO dw.dim_user (user_id, signup_date_key, gender, birth_year, weekly_goal_km, is_onboarded) SELECT u.id, to_char((u.created_at AT TIME ZONE 'UTC')::date,'YYYYMMDD')::int, u.gender, EXTRACT(YEAR FROM u.date_of_birth)::smallint, u.weekly_goal_km, u.is_onboarded FROM users u ON CONFLICT (user_id) DO UPDATE SET gender = EXCLUDED.gender, birth_year = EXCLUDED.birth_year, weekly_goal_km = EXCLUDED.weekly_goal_km, is_onboarded = EXCLUDED.is_onboarded, signup_date_key = EXCLUDED.signup_date_key, etl_updated_at = now() WHERE (dw.dim_user.gender, dw.dim_user.birth_year, dw.dim_user.weekly_goal_km, dw.dim_user.is_onboarded, dw.dim_user.signup_date_key) IS DISTINCT FROM (EXCLUDED.gender, EXCLUDED.birth_year, EXCLUDED.weekly_goal_km, EXCLUDED.is_onboarded, EXCLUDED.signup_date_key)` → `users_upserted` (all users each run; the table is small; covers users with no ledger rows for retention BI).
9. **fact_points**: `INSERT INTO dw.fact_points (ledger_id, user_id, date_key, points, reason, source_ledger_id, expires_at, ledger_created_at, etl_run_id) SELECT id, user_id, to_char((created_at AT TIME ZONE 'UTC')::date,'YYYYMMDD')::int, delta, reason, source_ledger_id, expires_at, created_at, $run FROM etl_batch ON CONFLICT (ledger_id) DO NOTHING` → `facts_inserted`.
10. Test seam `etlHooks.afterFactsInsert?.(client)`.
11. Reconciliation R8.9 with `$to = to_id`. Mismatch → throw `RECONCILIATION_FAILED`.
12. `UPDATE dw.etl_runs SET watermark_to=$to, rows_read=…, facts_inserted=…, users_upserted=…, dates_inserted=…, finished_at=clock_timestamp() WHERE id=$run`.
13. `COMMIT`. Return `{ status: 'succeeded', run_id, watermark_from, watermark_to, rows_read, facts_inserted, users_upserted, dates_inserted, duration_ms }`; the CLI prints it as one JSON line.
14. On any error: `ROLLBACK`; R8.10 failed row (autocommit, best effort); return `{ status: 'failed', error }` (CLI exit 1, message on stderr as `[etl] failed: <message>`, no stack).
15. `finally`: `pg_advisory_unlock(727002)`, release the client.

Static rule: the only statements in `src/server/etl.ts` that touch `public.*` are the SELECTs in steps 6–8 and 11.

### Acceptance criteria — E8 (new file `tests/integration/10-etl.test.ts`; calls `runEtl({ pool })` in-process; reset also runs `DROP SCHEMA IF EXISTS dw CASCADE` — add it to `tests/integration/helpers.ts`)
Fixture "F1": 3 onboarded users; user A: welcome 250 + 2 runs + 1 redemption; user B: welcome 250 + 1 run + one back-dated expired earning (so an `expiry_adjustment` exists after `/profile`); user C: onboarded with no activity beyond the welcome bonus; one non-onboarded user D (no ledger rows). Ledger rows are created through the API (or helper SQL INSERTs that respect the ledger constraints).
- **AC-8.1 (first load)** On F1, `runEtl()` → `succeeded`; `COUNT(dw.fact_points)` = `COUNT(point_ledger)`; every `point_ledger.id` has exactly one fact with equal `user_id`, `points = delta`, `reason`, `source_ledger_id`, `expires_at`, `ledger_created_at = created_at`, and `date_key` = UTC date of `created_at`; `dim_user` has 4 rows (incl. D) with no email/name/DOB columns; every fact's `date_key` and every user's `signup_date_key` exist in `dim_date`; one `etl_runs` row `succeeded` with `watermark_from = 0`, `watermark_to = MAX(point_ledger.id)`, `facts_inserted = rows_read = COUNT(point_ledger)`.
- **AC-8.2 (run twice: identical)** Run again with no source change → `succeeded`, `facts_inserted = 0`, `dates_inserted = 0`, `users_upserted = 0`, `watermark_to` unchanged; `COUNT(*)` of `fact_points`, `dim_user`, `dim_date` and `SUM(fact_points.points)` are identical to after run 1, and `dim_user.etl_updated_at` values are unchanged. (A third run: same.)
- **AC-8.3 (reconciliation per user)** After any run: for every user, `SUM(fact_points.points) WHERE user_id = u` = `SELECT COALESCE(SUM(delta),0) FROM point_ledger WHERE user_id = u` (users with no rows → 0 on both sides, compared with a FULL JOIN); and the global `COUNT` and `SUM` match.
- **AC-8.4 (incremental)** After AC-8.2, log 2 more runs for A and redeem for C, then `runEtl()` → `facts_inserted` = exactly the number of new ledger rows; `watermark_from` = the previous `watermark_to`; AC-8.3 holds; old facts are unchanged (same `etl_run_id`, `loaded_at`).
- **AC-8.5 (gap sweep: late commit)** Open connection X: `BEGIN; INSERT INTO point_ledger … (run_credit for A)` (id N allocated, not committed). On another connection, insert and commit a row for B (id N+1). `runEtl()` → watermark_to = N+1, the fact for N is absent. Commit X. `runEtl()` again → the fact for N is inserted (`facts_inserted = 1`), AC-8.3 holds, no duplicates. With `gapSweepIds: 0` the same scenario misses N (documents why the sweep exists).
- **AC-8.6 (dim update, SCD1)** Change A's `weekly_goal_km` via `PATCH /api/profile`; `runEtl()` → `users_upserted = 1`, A's `dim_user.weekly_goal_km` updated, `etl_updated_at` advanced for A only; fact counts and SUM unchanged.
- **AC-8.7 (atomic rollback)** With `etlHooks.afterFactsInsert` throwing on a run that has new rows → result `failed`; `fact_points`, `dim_user`, `dim_date` counts unchanged from before the run; no new `succeeded` row; one `failed` row with `error` set and `watermark_to = watermark_from`. Removing the hook and re-running → `succeeded`, AC-8.3 holds.
- **AC-8.8 (reconciliation guard)** `etlHooks.afterFactsInsert` runs, on the run's own client, `UPDATE dw.fact_points SET points = points + 1 WHERE ledger_id = (SELECT MIN(ledger_id) FROM dw.fact_points WHERE points <> -1)` (a test-only corruption inside the run transaction) → the run returns `failed` with `RECONCILIATION_FAILED`; nothing from the run is committed (fact counts, SUM and `dim_*` unchanged; no new `succeeded` row).
- **AC-8.9 (ledger untouched)** Before and after every ETL run in this file: `COUNT(point_ledger)`, `SUM(delta)`, and `md5(string_agg(id||':'||user_id||':'||delta||':'||reason||':'||created_at, ',' ORDER BY id))` are identical; the ledger triggers are still present. Static gate: `grep -RniE "(insert\s+into|update|delete\s+from|truncate)\s+(public\.)?(point_ledger|users)\b|for\s+(update|share)" src/server/etl.ts scripts/` returns nothing.
- **AC-8.10 (concurrency)** Two `runEtl()` calls started together (separate pools) on new data, repeated ×5 → each time the results are either {`succeeded`, `skipped`} or (if the first finished before the second tried the lock) {`succeeded`, `succeeded` with `facts_inserted = 0`}; never two runs inserting the same facts; no duplicate `ledger_id`; AC-8.3 holds. While a test connection holds `pg_advisory_lock(727002)`, `runEtl()` returns `skipped` and writes nothing (no `etl_runs` row).
- **AC-8.11 (empty and first-ever)** On a fresh DB with zero ledger rows and zero users: `succeeded`, all counts 0, `watermark_to = 0`. `ensureDwSchema()` twice is a no-op. `DROP SCHEMA dw CASCADE` then `runEtl()` rebuilds the star fully and AC-8.3 holds (full-rebuild procedure).
- **AC-8.12 (schema names)** The objects `dw.etl_runs`, `dw.dim_date`, `dw.dim_user`, `dw.fact_points`, `etl_runs_job_chk`, `etl_runs_status_chk`, `etl_runs_from_chk`, `etl_runs_window_chk`, `etl_runs_error_chk`, `dim_date_full_date_key`, `dim_date_quarter_chk`, `dim_date_month_chk`, `dim_date_iso_week_chk`, `dim_date_iso_dow_chk`, `dim_date_key_matches_chk`, `fact_points_points_chk`, `fact_points_reason_chk`, `idx_fact_points_user_date`, `idx_fact_points_date`, `idx_etl_runs_job_status_to` exist; `fact_points.ledger_id` is the PK; there is no FK from `dw` to `public`.
- **AC-8.13 (UTC date boundary)** A ledger row with `created_at = '2026-12-05 23:30:00-02:00'` (= `2026-12-06 01:30Z`) gets `date_key = 20261206`. Insert it via a test-only helper that sets `created_at` explicitly (allowed by the DDL; INSERT only).
- **AC-8.14 (CLI)** `npm run etl` against the test DB prints one JSON line with `"status":"succeeded"` and exits 0; with `DATABASE_URL` unset it exits 2; while the lock is held it exits 3; with a forced failure (not reachable from the CLI, covered in-process by AC-8.7) → 1.

### Edge cases (E8)
- A ledger row inserted between the snapshot and COMMIT is not in this run; it is above `watermark_to` or caught by the gap sweep next night.
- Users deleted: impossible today (`point_ledger.user_id ON DELETE RESTRICT`). `dim_user` rows are never deleted by the ETL.
- `expiry_adjustment` rows are created lazily (when a user reads a balance), so `fact_points` reflects expiries only once the OLTP has written them. BI must not compute expiry itself (S3-Q-10).
- Clock: all dates use UTC; `created_at` keeps its full precision in `ledger_created_at`.
- Performance: the gap sweep scans at most `ETL_GAP_SWEEP_IDS` ids by PK range plus new rows; a nightly run on 1 M ledger rows should finish in seconds (not a formal target).

---

<a id="s3-ux-notes"></a>
### S3 UX notes (what UX must deliver next; small)
Same rules as Sprints 1–2: presentational React 18 + TS + Tailwind, props and callbacks only.
1. **Reward image with fallback:** no new component. `shared/ItemImage` already renders `src` and falls back to the gift icon when `src` is `null` **or** fails to load (`onError`). The field stays `image` (R7.3). UX checks that `CatalogCard`, `ItemDetailModal`, `ConfirmRedemptionModal`, `WalletVoucherCard` and `VoucherDetail` look right with real photos of different aspect ratios (`object-cover`, a fixed box, no layout shift), and adds `decoding="async"` and explicit width/height or an aspect box if needed. Alt text rules are unchanged.
2. **Admin upload control** (`components/Admin/RewardImageUpload.tsx`, new): shown only when `user.is_admin` is true (from `/auth/me`), placed in `ItemDetailModal` (UX may choose another place and should say where). Props: `currentImage: string | null`, `phase: 'idle' | 'uploading' | 'success' | 'error'`, `error?: ApiError | null`, `onSelectFile(file: File)`, `onUpload()`, `onCancel()`, `maxBytes = 2097152`, `accept = 'image/jpeg,image/png,image/webp'`. States: idle; file chosen (local preview via `URL.createObjectURL`, name and size); client-side rejection of a wrong type or > 2 MiB (same copy as the server: "Use a JPG, PNG or WebP image." / "The image must be 2 MB or smaller."); uploading (locked, `aria-busy`); success (new image shown); errors `FILE_TOO_LARGE`, `UNSUPPORTED_IMAGE_TYPE`, `FORBIDDEN`, `UNKNOWN_ITEM`, `STORAGE_UNAVAILABLE` (Try again), `STORAGE_NOT_CONFIGURED` ("Image uploads are not set up on this server."), `NETWORK_ERROR` (Try again).
3. **Dev wiring note:** send `FormData` with field `image`; do **not** set `Content-Type`; `credentials: 'include'`. After a 200, update the item's `image` in local catalog state from `item.image`.
4. **Not in UX scope:** an admin area or page, image cropping/resizing, BI dashboards.

### Out of scope for Sprint 3
- Deck p.6 items not requested: `fact_runs`, `fact_redemptions`, `dim_reward`, BI dashboards, GPX tracks and voucher PDFs in object storage, telemetry, activity-source sync, GPS-jump checks.
- Presigned uploads, image resizing/thumbnails, CDN setup, bucket lifecycle and old-object cleanup (S3-Q-5), an admin UI beyond the single upload control, an API to grant admin.
- Dropping the legacy `reward_items.image` column (S3-Q-2).
- Sprint 1/2 carry-over backlog (unchanged; not in the PO's Sprint 3 scope).

### S3 Definition of Done
- [ ] AC-7.1 – AC-7.13 and AC-8.1 – AC-8.14 pass on real PostgreSQL 16, stable across 3 consecutive runs, with **no network access** (S3 fake injected); Sprint 1 + 2 suites (82 integration, 43 component) stay green.
- [ ] Component tests for `RewardImageUpload` states and for `ItemImage` with a URL, `null`, and an `onError`.
- [ ] `schema.sql` and `dw-schema.sql` apply idempotently; exact object names exist.
- [ ] Grep gates clean: `point_ledger` (now over `src/` **and** `scripts/`), `runs`, the ETL read-only gate (AC-8.9) and the secrets gate (AC-7.11).
- [ ] `.env.example` updated (empty values); no credentials in git; `npm run lint` (covers `scripts/`), `npm test`, `npm run build` pass.
- [ ] QA signs off in this file; S3 open questions resolved or deferred by the PO.

### S3 Open questions / assumptions
| # | Question | BA default (used in this spec) |
|---|---|---|
| S3-Q-1 | Deck p.6 says "DB keeps only the **path**"; the PO asks for `image_url`. Store the full URL or only the object key? | Store the **full public URL** in `image_url` (the PO's column name and the client need no URL logic). The key is the URL minus `S3_PUBLIC_BASE_URL`. If the PO prefers key-only, rename to `image_key` and build URLs at read time [S3-A-1]. |
| S3-Q-2 | Drop the legacy `reward_items.image` column? | Keep it in Sprint 3; reads use `COALESCE(image_url, image)` [S3-A-2]. Drop it in a later sprint with a one-off script. |
| S3-Q-3 | Who provisions the bucket, public-read policy or CDN for `rewards/*`, and MinIO in the devcontainer? | Infra/PO. Dev documents a MinIO `docker run` for local testing; automated tests use the fake only. |
| S3-Q-4 | No admin role exists (Doc: "no admin UI in MVP"). Is an `is_admin` flag set by SQL acceptable, or should admins be an env allowlist (`ADMIN_EMAILS`)? | `users.is_admin` column, SQL-only grant [S3-A-7]. The seed does not create an admin. |
| S3-Q-5 | Delete the replaced object on re-upload, or use a bucket lifecycle rule? | Never delete in-app (except orphans from a failed DB write) [S3-A-10]. |
| S3-Q-6 | Should uploads need an idempotency key? | No: last write wins, no points move. |
| S3-Q-7 | Image dimension limits, resizing, EXIF stripping? | Not in Sprint 3. Note: JPEG EXIF (e.g. GPS) is stored as uploaded; admin-provided product photos only. |
| S3-Q-8 | Approve the new dependencies `@aws-sdk/client-s3` and `multer@^2`? | Assumed approved. |
| S3-Q-9 | Warehouse placement: `dw` schema in the OLTP DB (chosen) vs a separate database; and how the nightly job runs in production (tsx is a devDependency). | `dw` schema, same DB [S3-A-11]; cron runs `npm run etl` in the app container [S3-A-18]. A separate DB or a compiled `dist/scripts/etl.js` is a later step. |
| S3-Q-10 | Reporting timezone for `dim_date` (UTC vs Europe/…), and should BI see expiries that the OLTP has not yet written? | UTC [S3-A-12]. Facts mirror the ledger only; no synthetic expiries. |

<a id="s3-po-decisions"></a>
### S3 PO decisions (2026-12-06)
The PO accepted every BA default above. Explicitly:
- **S3-Q-1:** store the **full public URL** in `reward_items.image_url`.
- **S3-Q-4:** use the `users.is_admin` flag, granted by SQL only.
- **S3-Q-8:** `multer@^2` and `@aws-sdk/client-s3` are **approved**.
- **S3-Q-9:** `dw` schema in the same DB. **Change from the BA default:** move `tsx` to production `dependencies` so `npm run etl` (and so `scripts/etl.ts`) runs in production. No compiled `dist/scripts/etl.js` is needed in Sprint 3.
- **S3-Q-2, Q-3, Q-5, Q-6, Q-7, Q-10:** BA defaults stand.

**Pipeline:** Status set to READY FOR DEV. The UX step was skipped at the PO's direction this sprint; Dev builds the backend (schema, upload route, ETL). The `Admin/RewardImageUpload` control in [S3 UX notes](#s3-ux-notes) is not built yet.

Assumptions: **S3-A-1** `image_url VARCHAR(512)`, full URL, http(s) CHECK; **S3-A-2** `image` JSON field = `COALESCE(image_url, image)`; **S3-A-3** server-side multipart; **S3-A-4** JPEG/PNG/WebP by magic bytes, 2 MiB; **S3-A-5** key `rewards/{item_id}/{uuid}.{ext}`; **S3-A-6** immutable cache headers, no ACL; **S3-A-7** `users.is_admin`; **S3-A-8** env vars, SDK default credential chain, 503 when unconfigured; **S3-A-9** `storage.ts` seam; **S3-A-10** orphan cleanup only; **S3-A-11** `dw` schema, no FKs to `public`; **S3-A-12** UTC dates, SCD1 users; **S3-A-13** no PII in `dim_user`; **S3-A-14** id watermark + 10 000-id gap sweep; **S3-A-15** advisory lock `727002`, skip with exit 3; **S3-A-16** failed runs recorded; **S3-A-17** logic in `src/server/etl.ts`, CLI in `scripts/etl.ts`; **S3-A-18** cron 02:30 UTC.

---
*Sprint 3 spec by BA, 2026-12-06. PO decisions recorded 2026-12-06. Next: Dev, then QA.*

---

<a id="s3-dev-notes"></a>
### S3 Dev notes (2026-12-06)

**Status: READY FOR QA** (backend only; UX was skipped by the PO, so `Admin/RewardImageUpload` is **not** built).

#### Files changed
| File | Change |
|---|---|
| `src/server/schema.sql` | E7 blocks: `users.is_admin BOOLEAN NOT NULL DEFAULT false` (right after `users_email_uq`); `reward_items.image_url VARCHAR(512) NULL` + `reward_items_image_url_chk` (right after `CREATE TABLE reward_items`). Both `ADD COLUMN IF NOT EXISTS`, no backfill. |
| `src/server/users.ts` | `USER_COLUMNS` and `PublicUser` gain `is_admin`, so `register`, `login`, `/auth/me`, `/profile` and `/onboarding` all return `user.is_admin`. |
| `src/server/rewards.ts` | R7.3: catalog, item detail, and the voucher SELECT (wallet, voucher detail, and the redeem response's `redemption.item`) return `image = COALESCE(image_url, image)`. `badId` is now exported so admin.ts can reuse it. |
| `src/server/storage.ts` (new) | `ObjectStorage` interface, `S3ObjectStorage` (`@aws-sdk/client-s3`; the only file that imports the SDK), `readStorageConfig()`, `getObjectStorage()` (lazy; `null` when `S3_BUCKET`/`S3_REGION`/`S3_PUBLIC_BASE_URL` are missing or invalid), `setObjectStorage()`. Credentials: SDK default chain only. |
| `src/server/admin.ts` (new) | `adminRouter` (`requireSession` → `requireAdmin` via `router.use`, so both run before body parsing), `POST /rewards/items/:id/image`, `requireAdmin`, `imageHooks.afterPut`, `sniffImageType()`. Exports `MAX_IMAGE_BYTES`, `ALLOWED_IMAGE_TYPES`, `IMAGE_CACHE_CONTROL`. |
| `src/server/app.ts` | `api.use('/admin', adminRouter)`. `express.json({ limit: '32kb' })` is unchanged; multer is mounted on the upload route only. |
| `src/server/dw-schema.sql` (new) | The spec DDL, verbatim. |
| `src/server/etl.ts` (new) | `runEtl({ pool?, gapSweepIds? })`, `ensureDwSchema(db?)`, `etlHooks.afterFactsInsert`, `readGapSweepIds()`, `EtlConfigError`, `ETL_LOCK_KEY = 727002`, `EtlResult`. |
| `scripts/etl.ts` (new) | Thin CLI: `loadEnv()`, then config check, then `runEtl()`, prints one JSON line, `closePool()`, exits 0/1/2/3. |
| `tsconfig.scripts.json` (new) | Extends `tsconfig.server.json`, `noEmit`, includes `scripts/` and `src/server/`. |
| `package.json` / lockfile | `@aws-sdk/client-s3` and `multer@^2` added to dependencies. `tsx` moved to dependencies. `@types/multer` added to devDependencies. New `etl` script. `typecheck` (so `lint`) now also runs `tsc -p tsconfig.scripts.json`. `build:server` also copies `dw-schema.sql` to `dist/server/`. |
| `.env.example` | `S3_BUCKET=`, `S3_REGION=`, `S3_PUBLIC_BASE_URL=`, `S3_ENDPOINT=`, `S3_FORCE_PATH_STYLE=`, `AWS_ACCESS_KEY_ID=`, `AWS_SECRET_ACCESS_KEY=`, `ETL_GAP_SWEEP_IDS=`, all empty and commented. |
| `src/client/components/types.ts` | `User.is_admin: boolean` (type only; no UI). |

#### How to run
- Server: unchanged (`npm run dev` / `npm start`). The schema changes apply at boot. Without the `S3_*` vars, the server boots, logs `[images] object storage not configured (...)` once (on the first upload attempt), and the upload route returns 503 `STORAGE_NOT_CONFIGURED`.
- Make an admin: `UPDATE users SET is_admin = true WHERE lower(email) = 'someone@example.com';`
- Local MinIO (optional, S3-Q-3): `docker run -p 9000:9000 -e MINIO_ROOT_USER=... -e MINIO_ROOT_PASSWORD=... minio/minio server /data`. Create bucket `rr-rewards` with public read on `rewards/*`. Then set `S3_BUCKET=rr-rewards`, `S3_REGION=us-east-1`, `S3_ENDPOINT=http://localhost:9000`, `S3_FORCE_PATH_STYLE=1`, `S3_PUBLIC_BASE_URL=http://localhost:9000/rr-rewards`, and the AWS_* keys in your local `.env` (never commit them).
- ETL: `npm run etl` (uses `DATABASE_URL` from env or `.env`; `ETL_GAP_SWEEP_IDS` optional). Cron: `30 2 * * * cd /app && npm run etl >> /var/log/rr-etl.log 2>&1`. Full rebuild: `DROP SCHEMA dw CASCADE;`, then `npm run etl`.

#### Deviations / interpretation choices
1. **`@types/multer` (devDependency)** was added. multer 2 ships no TypeScript types, and `npm run lint` needs them. It is type-only and has no runtime effect.
2. **`is_admin` appears on every `user` object**, including `/profile` and `/onboarding` responses, not only `/auth/me`, login and register. This happens because all of them share `USER_COLUMNS`. It is read-only: no endpoint writes it, and `is_admin` in a request body is ignored, as before.
3. **Router-level guards:** `requireSession` and `requireAdmin` are on `adminRouter.use(...)`. So an unknown `/api/admin/*` path returns 401/403 for non-admins instead of 404. This is safer and matches how `rewardsRouter` works.
4. **`afterPut` hook and UPDATE share one try block.** A throw from either triggers the orphan `deleteObject(key)` and returns 500 `INTERNAL_ERROR` (AC-7.10). When the UPDATE returns 0 rows, the orphan is deleted and the route returns 404 `UNKNOWN_ITEM`.
5. **Declared Content-Type normalization:** it is lowercased and `;params` are stripped before the allow-list check. Example: `image/PNG; charset=x` is treated as `image/png`. It must still equal the sniffed type.
6. **Error copy:** 413 says "The image must be 2 MB or smaller." 415 says "Use a JPG, PNG or WebP image." 503 says "Image uploads are not set up on this server." These match the UX notes.
7. **Unusable S3 config** (`S3_PUBLIC_BASE_URL` > 200 chars, has a `?`/`#`, or is not http(s); or `S3_ENDPOINT` is not http(s)) is treated as "not configured" (503). The server does not refuse to boot.
8. **ETL failed row:** the `failed` row's `watermark_from = watermark_to` is computed in the INSERT itself (`MAX(watermark_to)` of succeeded runs). The ETL lock is still held, so this always equals the run's `from_id`. This also covers failures before step 4. If `ensureDwSchema` itself fails, no failed row can be written (best effort, as specified).
9. **CLI output on exit 2:** the CLI still prints one JSON line (`{"status":"config_error","error":...}`) on stdout and also writes `[etl] configuration error: ...` to stderr. Connection failures (DB down, bad URL) return `failed`, exit 1.
10. **`runEtl()` throws `EtlConfigError`** (instead of returning `failed`) for an invalid `gapSweepIds` / `ETL_GAP_SWEEP_IDS`. The CLI maps that to exit 2.
11. `tests/integration/helpers.ts` is **not** changed. Per the E8 AC header, QA adds `DROP SCHEMA IF EXISTS dw CASCADE` to `resetDb()`. `dw` has no FKs into `public`, so the current reset does not remove it.

#### Verification (Dev, actual)
- `npm run lint` passes (client, server, and the new `tsconfig.scripts.json` with `scripts/`).
- `npm run build` passes, and `dist/server/` contains both `schema.sql` and `dw-schema.sql`. The Vite >500 kB chunk warning is a warning, not a failure.
- `npm test` passes: 43/43 component tests.
- `npm run test:integration` (rr_test, PG16 container on 55432) passes: **82/82** (Sprint 1 + 2), with the Sprint 3 schema applied.
- A Dev smoke script (scratchpad, not committed; real app over HTTP, fake storage) passed. Upload checks:
  - Anonymous → 401. Non-admin → 403, including a 5 MB body.
  - PNG, JPEG and WebP → 200, with the key regex matching, the sniffed Content-Type, and the immutable Cache-Control.
  - Catalog and item detail return the new URL.
  - GIF, SVG, text-as-png, png-as-jpeg, octet-stream, `image/jpg` and RIFF/WAVE → 415.
  - 2 097 153 bytes → 413. Exactly 2 097 152 bytes → 200.
  - Empty file, JSON body, field `file`, and two `image` parts → 400.
  - `abc` and `2147483648` → 400. `999999` → 404 with no put.
  - Storage null → 503. Put throws → 502 with no SDK detail. `afterPut` throws → 500, with exactly one delete of the same key and `image_url` unchanged.
  - Register with `is_admin: true` is ignored. `/auth/me` returns `is_admin`.
- ETL checks from the same smoke script:
  - First run loads 4/4 facts. The second run is a no-op: 0/0/0 inserted, identical counts, SUM and `etl_updated_at`.
  - The UTC boundary row `2026-12-05 23:30-02:00` gets date_key `20261206`.
  - An `afterFactsInsert` corruption gives `failed` with `RECONCILIATION_FAILED`: nothing is committed and one failed row is written (from = to). The rerun succeeds.
  - Lock held → `skipped`. Two concurrent runs → {succeeded, skipped}.
- CLI on rr_test after `DROP SCHEMA dw CASCADE`:
  - Run 1: `{"status":"succeeded",...,"watermark_from":0,"watermark_to":5,"rows_read":5,"facts_inserted":5,"users_upserted":2,"dates_inserted":1}`, exit 0.
  - Run 2: `facts_inserted 0, users_upserted 0, dates_inserted 0`, watermark unchanged, exit 0.
  - Lock held by another session → `{"status":"skipped"}`, exit 3.
  - `ETL_GAP_SWEEP_IDS=abc` → exit 2. No `DATABASE_URL` and no `.env` → exit 2.
- Grep gates return nothing: the AC-8.9 ETL read-only gate over `src/server/etl.ts scripts/`, the AC-7.11 secrets gate, and the ledger gate over `src/ scripts/`. Only `storage.ts` imports `@aws-sdk/*`.
- Boot without S3 config (`node dist/server/index.js`): the server listens and other routes work.
- rr_test was left without a `dw` schema.

#### Notes for QA
- Fakes: `setObjectStorage(fake)` / `setObjectStorage(null)` from `src/server/storage.ts`. Reset with `setObjectStorage(fake)` between tests. Passing `undefined` is not supported by the type; to go back to env-driven behaviour, restart the module.
- Hooks: `imageHooks.afterPut` (`src/server/admin.ts`) and `etlHooks.afterFactsInsert(client)` (`src/server/etl.ts`). Clear them in `afterEach`.
- `runEtl({ pool, gapSweepIds })`: pass `gapSweepIds: 0` for the AC-8.5 negative case. `ensureDwSchema(pool)` is exported for AC-8.11.
- AC-8.14 "DATABASE_URL unset → exit 2": `.env` in the repo root sets `DATABASE_URL`, and `loadEnv()` fills it in. Run the CLI from a cwd without `.env` (for example `node_modules/.bin/tsx <repo>/scripts/etl.ts` from a temp dir).
- On a 413, multer stops reading mid-stream. Some HTTP clients may see the 413 or a connection reset, depending on timing. fetch and supertest got the 413 JSON in Dev runs.

<a id="s3-ux-pass"></a>
### S3 UX pass (2026-12-06, catalog image display)
Scope: PO request "the catalog shows the real image when one exists, otherwise the placeholder". The admin `RewardImageUpload` control is **not** built in this pass (still open from [S3 UX notes](#s3-ux-notes) item 2).

**Field used:** `CatalogItem.image` (the API's JSON field, = `COALESCE(image_url, image)` per R7.3 / S3-A-2). The client never sees `image_url`, so no new field was added to `types.ts`, and no API field was invented.

#### Files changed
| File | Change |
|---|---|
| `src/client/components/shared/ItemImage.tsx` | `src` is trimmed (`""` / whitespace = no image). The error state stores the **URL that failed** (not a boolean) and is cleared during render when `src` changes, so a new URL is tried at once with no stale fallback frame (A failed → B → A retries A). `<img>` gains `decoding="async"`, `draggable={false}`, `key={url}` and a `bg-slate-100` underlay. Adds `data-testid="item-image-fallback"` on the fallback for tests. |
| `src/client/components/Catalog/CatalogCard.tsx` | `alt={item.title}` (was `""`). The image box stays a fixed `h-40 w-full` (`shrink-0`, `bg-slate-100`), so any aspect ratio is cropped by `object-cover` and loading/failing never shifts the grid. |

No container change: `CatalogView` → `CatalogGrid` → `CatalogCard` already passes the whole `item`.

#### Behaviour (all users of `ItemImage`: CatalogCard, ItemDetailModal, VoucherDetail, WalletVoucherCard)
| State | Render |
|---|---|
| Has image (`image` non-empty) | `<img src alt loading="lazy" decoding="async" class="object-cover ...">` filling the fixed box. Out-of-stock cards stay `grayscale`. |
| No image (`null`, `""`, whitespace) | Gift-icon gradient placeholder (`role="img"` + `aria-label` = alt; `aria-hidden` when alt is `""`). |
| Load error (`onError`) | Same placeholder. Changing `src` to a different URL retries with `<img>`. |

#### Deviations
1. **"Emoji placeholder":** the Mock's per-item emoji (🧦, 🏅…) has no API field. Sprint 1 decision D3 replaced it with the neutral gift-icon placeholder, which is what renders. No emoji field was invented.
2. **Card alt text:** now the item title, as the PO asked. The card `<button>` keeps its own `aria-label`, and button children are presentational, so screen readers do not announce the title twice. `WalletVoucherCard` keeps `alt=""` (unchanged rule: decorative next to visible text).

#### For QA
- Component tests for `ItemImage` (DoD item): URL → `img` with `alt`, `loading="lazy"`, class `object-cover`; `null` and `""` and `"  "` → `getByTestId('item-image-fallback')`; `fireEvent.error(img)` → fallback; then `rerender` with a new `src` → `img` again; rerender back to the failed URL → `img` again (retry).
- `CatalogCard`: with `image` set, `getByRole('button', { name: /<title>, … points/ })` is unchanged (the alt does not leak into the accessible name).
- Manual: upload a tall and a wide photo via the admin route (MinIO), reload the catalog: card height identical to placeholder cards, no grid jump. Point `image_url` at a 404 URL (SQL): card shows the placeholder, no broken-image icon.
- Known server detail (not UX, not changed): `redeem()` step 7 in `src/server/rewards.ts` selects the legacy `image` column, but that row is not returned to the client (the response uses the voucher SELECT with COALESCE), so no visible effect.

<a id="s3-qa-results"></a>
### S3 QA results (2026-12-06)

**Status: QA PASSED** (no defects found). The PO signs off; QA does not.

Environment: real PostgreSQL 16 QA container `rr-qa-pg` (127.0.0.1:55432, database `rr_test`). No database mocks. Object storage is the in-memory `FakeObjectStorage` injected with `setObjectStorage()`. Suite 9 replaces `net.Socket.prototype.connect` with a guard, and its last test asserts that **zero** connections went to any host other than 127.0.0.1. Application code was **not** changed.

#### Files added / changed (tests only)
| File | Change |
|---|---|
| `tests/integration/helpers.ts` | `resetDb()` now runs `DROP SCHEMA IF EXISTS dw CASCADE` before the existing `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` + `ensureSchema()`. The existing 82 tests were re-run immediately after this change and passed: **82/82**. |
| `tests/integration/09-reward-images.test.ts` (new) | E7, AC-7.1 – AC-7.13 plus the E7 edge cases. |
| `tests/integration/10-etl.test.ts` (new) | E8, AC-8.1 – AC-8.14. Every in-process run is wrapped by `etl()`, which asserts that the AC-8.9 ledger checksum (count, SUM, md5 of id:user:delta:reason:created_at) and the ledger triggers are identical before and after the run. |
| `tests/components/ItemImage.test.tsx` (new) | `ItemImage` and the `CatalogCard` accessible name (S3 UX pass checklist). |

#### Commands (actual results)
| Command | Result |
|---|---|
| `npm run lint` | exit 0 (tsc over client, server, scripts). Note: `tests/` is not in any tsconfig, so lint does not type-check test files. This predates Sprint 3. |
| `npm run build` | exit 0. `dist/server/schema.sql` and `dist/server/dw-schema.sql` are present. Only the existing Vite >500 kB chunk warning appears. |
| `npm test` | **2 files, 54 passed / 0 failed** (RunLogForm 43, ItemImage 11) |
| `npm run test:integration` | **10 files, 128 passed / 0 failed / 0 skipped**, about 77 s. Green on **4 consecutive full runs**. |

Per file (integration):
| File | Pass | Fail |
|---|---|---|
| 01-happy-path | 2 | 0 |
| 02-insufficient-points | 5 | 0 |
| 03-idempotency | 12 | 0 |
| 04-concurrency | 9 | 0 |
| 05-expiry | 14 | 0 |
| 06-lockout | 8 | 0 |
| 07-immutability | 4 | 0 |
| 08-runs | 28 | 0 |
| **09-reward-images** | **27** | 0 |
| **10-etl** | **19** | 0 |

#### Coverage map
- **AC-7.1:** running `ensureSchema()` twice works. Column types, nullability and defaults, and `reward_items_image_url_chk` are checked; the CHECK rejects `ftp://` and whitespace. To simulate an upgrade, the test builds a Sprint 2 shape by dropping the two new columns from a seeded DB, then re-applies the schema. Afterwards `image_url` is NULL, `is_admin` is false, and the md5 of every other column is identical.
- **AC-7.2:** PNG, JPEG and WebP each return 200. Each makes one put with:
  - the key `rewards/{id}/{uuid-v4}.{ext}`; the client filename (including `../../evil`) is never used;
  - the sniffed `contentType`, the exact bytes, and the immutable `cacheControl`.

  `image_url` is set to `BASE + '/' + key`. The response `item.image_url` and `item.image` both equal it. The other columns and the ledger are unchanged.
- **AC-7.3:** the uploaded URL is returned by the catalog, item detail, the redeem response, the wallet, and the detail of a voucher redeemed **before** the upload (read-time COALESCE). A legacy-only `image` is still served, an item with no image returns `null`, and `image_url` never appears in the catalog JSON.
- **AC-7.4:** each upload gets a new key, and the old object is not deleted.
- **AC-7.5 and AC-7.6:** no cookie, an unknown cookie, or an expired session returns 401. A non-admin returns 403 with the exact copy. No put happens.
- **Big body, rejected before parsing:**
  - A raw `http` request declares `Content-Length: 5 MiB` but sends only 1 KiB. It still gets 403 (non-admin) or 401 (anonymous) right away, so the server did not wait for or buffer the body.
  - A full 5 MiB supertest body from a non-admin also gets 403.
- **AC-7.7:** all of these return 415 `UNSUPPORTED_IMAGE_TYPE` with `allowed`, with no put and the row byte-identical:
  - GIF, SVG, text declared as PNG;
  - PNG bytes declared as JPEG, JPEG bytes declared as PNG, GIF bytes declared as PNG;
  - `application/octet-stream`, `image/jpg`, RIFF/WAVE.

  `IMAGE/PNG; charset=x` is normalised and accepted.
- **AC-7.8:** exactly 2 097 152 bytes returns 200. 2 097 153 bytes returns 413 `FILE_TOO_LARGE` with `max_bytes = 2097152`; supertest received the JSON. A 0-byte file returns 400 `fields.image`.
- **AC-7.9:** each of these returns 400 `fields.image`: a JSON body, no body, field `file`, two `image` parts, an extra file field, a text field only, and malformed multipart. `abc`, `0`, `-1`, `2147483648` and `1.5` return 400 `fields.id`. `999999` returns 404 `UNKNOWN_ITEM` with no put.
- **AC-7.10:**
  - With storage `null`, the upload returns 503 `STORAGE_NOT_CONFIGURED`, even for a JSON body, while the catalog and `/auth/me` still return 200.
  - A put that throws returns 502 with no SDK name, ECONNREFUSED, AKIA or stack in the body.
  - A throwing `imageHooks.afterPut` returns 500, `deleteObject` is called once with the put key, and the previous `image_url` is kept.
  - **A real DB failure** (the fake `publicUrl` returns `ftp://…`, so the UPDATE violates the CHECK) returns 500, the orphan is deleted, and `image_url` stays NULL.
  - If the item is deleted between the put and the UPDATE, the result is 404 and the orphan is deleted.
  - A failed orphan delete is best effort: still 500.
- **Storage config:** `readStorageConfig` returns null for missing, non-http, query-string and >200-char values. A trailing `/` gives exactly one `/` before the key (built with `S3ObjectStorage`; no connection is made).
- **AC-7.11:** the secrets gate, the `.env.example` empty keys, and the check that only `storage.ts` imports `@aws-sdk` are run in-test.
- **AC-7.12:** `is_admin: true` is ignored by register (201, false) and onboarding (200), and rejected by `PATCH /profile` (400). The DB value stays false and `/auth/me` reports it correctly (true for the admin fixture).
- **AC-7.13:** 1 upload plus 5 parallel redemptions of item 3 (stock 3), repeated ×5: always 3×201 and 2×409 `OUT_OF_STOCK`, stock ends at 0, `image_url` is set, and each iteration finishes well under 10 s.
- **AC-8.1:** fixture F1 covers all four reasons. Every ledger row has exactly one fact with identical attributes and the UTC `date_key`. `dim_user` has 4 rows with the exact column list; no email, name or DOB appears in its contents. `birth_year` and `is_onboarded` are correct, and every referenced date exists. There is exactly one `succeeded` `etl_runs` row with the expected window and counters.
- **AC-8.2:** runs 2 and 3 have 0 facts, 0 dates, 0 users and 0 rows read. The watermark, counts, SUM and `etl_updated_at` are identical.
- **AC-8.3:** the per-user FULL JOIN (including users with no ledger rows) plus the global count, SUM and no-duplicate checks are asserted after every successful run.
- **AC-8.4:** 3 new rows produce `facts_inserted = 3` and `watermark_from` = the previous `watermark_to`. Old facts keep the same `etl_run_id`, `loaded_at` and `points`.
- **AC-8.5:** a row (id N) is inserted on connection X and left uncommitted, and N+1 is committed. The run sets `watermark_to = N+1` and has no fact for N. After X commits, the next run sets `facts_inserted = 1` and N is loaded with no duplicates; a third run inserts 0.
  - **Negative case, `gapSweepIds: 0`:** N is never loaded. The next run returns `failed` / `RECONCILIATION_FAILED` and the watermark does not move. A later run with the sweep recovers (see O-2).
- **AC-8.6:** after a `PATCH /profile`, `users_upserted = 1`; only A's `weekly_goal_km` and `etl_updated_at` change, and facts are unchanged.
- **AC-8.7:** a throwing `afterFactsInsert` returns `failed` and the star state is identical, including a new user that was not added. There is one `failed` row with `from = to =` the previous watermark and an error with no stack. The rerun succeeds and reconciles.
- **AC-8.8:** the spec's corruption UPDATE on the run's client returns `RECONCILIATION_FAILED` and nothing is committed. Tested on the first-ever run (star empty; failed row 0/0) and on an incremental run.
- **AC-8.9:** the checksum and triggers are identical around every in-process run and every CLI run that writes. The static read-only gate and the ledger gate over `src/server/etl.ts` and `scripts/` are clean.
- **AC-8.10:** two `runEtl()` calls on separate pools, ×5 with new data each time. The observed outcomes were `{skipped, succeeded}` all 5 times. The succeeded run inserted exactly the new rows, there were no duplicate `ledger_id`s, and the data reconciled. While a session holds `pg_advisory_lock(727002)`, `runEtl()` returns `skipped` with no `etl_runs` row and the star unchanged.
- **AC-8.11:** on an empty DB the run succeeds with all counts 0 and watermark 0. `ensureDwSchema()` twice is a no-op. `DROP SCHEMA dw CASCADE` followed by a rerun rebuilds an identical star from watermark 0.
- **AC-8.12:** the 4 tables, 13 named constraints and 3 indexes exist. The PK of `fact_points` is (`ledger_id`). There are 0 FKs from `dw` to another schema.
- **AC-8.13:** the ETL pool session runs with `timezone=America/Sao_Paulo`. `2026-12-05 23:30-02:00` gives `20261206`, `2026-12-06 00:30+02:00` gives `20261205`, and `2026-12-31 23:59:59.999Z` gives `20261231`. The `dim_date` attributes for 2026-12-06 are Q4, ISO week 49, iso_dow 7, weekend. `dim_date` has no gaps.
- **AC-8.14:**
  - `npm run --silent etl` from the repo root with `DATABASE_URL` set to rr_test prints one JSON line `succeeded` and exits 0; a rerun is a no-op with exit 0. `loadEnvFile` does not override an existing env var; this was checked first so the run cannot touch the dev DB.
  - No `DATABASE_URL`, run from a temp dir with no `.env`: exit 2, a `config_error` line, and stderr `DATABASE_URL is not set`.
  - `ETL_GAP_SWEEP_IDS=abc`: exit 2.
  - Lock held: exactly `{"status":"skipped"}` and exit 3; no `dw` schema is created.
  - Unreachable DB (port 1): `failed` and exit 1, with no stack.
- **ItemImage (component):**
  - A URL renders `img` with `src`, alt, `loading="lazy"`, `decoding="async"` and `object-cover`; the src is trimmed.
  - `null`, `""` and `"  "` render the fallback (`role="img"` + `aria-label`); with `alt=""` it is `aria-hidden`.
  - `onError` shows the fallback. A→error→B renders the img; going back to A retries it, and A can fail again. URL→null→URL also works.
  - The `CatalogCard` button's `aria-label` is identical with and without an image and matches `/^Running Socks, .* points, in stock\. View & Redeem\.$/`. The image sits in the fixed `h-40 w-full` box, and so does the fallback on error. The out-of-stock image keeps `grayscale`.

#### Defects
None. No test failed in any run.

#### Findings / observations (no action required by QA; for PO/Dev)
- **O-1, UX note on `rewards.ts` ~line 272: confirmed harmless.** Redeem step 7 runs `SELECT id, cost, stock, fulfillment, voucher_valid_days, title, image FROM reward_items WHERE id = $1 FOR UPDATE`. The code only reads `item.fulfillment`, `item.stock` and `item.cost` from that row. The typed result does not even declare `title` or `image`, so the selected legacy `image` (and `title`, `voucher_valid_days`) is never used. `redemptions` has no image column, so nothing is persisted on the voucher row. The response is built from `loadVoucher()` → `VOUCHER_SELECT`, which uses `COALESCE(ri.image_url, ri.image)`. AC-7.3 asserts that `redemption.item.image` in the redeem response equals the uploaded URL. Severity: none, cosmetic. Optional clean-up: trim the column list.
- **O-2, operational:** with `ETL_GAP_SWEEP_IDS=0`, one late-committing ledger row makes **every** later nightly run fail with `RECONCILIATION_FAILED` and exit 1, until a run with a sweep that covers the gap succeeds. Data is never silently wrong; the R8.9 guard works as designed. But the job stays failed. Recommendation: keep the default of 10000 and document "re-run with the default sweep" as the runbook action.
- **O-3:** the AC-8.10 `{succeeded, succeeded with 0}` branch was never observed (5/5 runs were `{succeeded, skipped}`). It is still asserted if it occurs.
- **O-4:** `tests/` is not type-checked by `npm run lint`. This predates Sprint 3; vitest/esbuild strips the types.

#### Not covered
- `Admin/RewardImageUpload` component tests (DoD item): the component is not built yet; the UX step is deferred.
- Real Amazon S3 or MinIO, bucket policy, CDN and actual credential-chain behaviour. Only the fake was used, by design (no network).
- AC-7.1 "Sprint 2 DB": simulated by dropping the two new columns from the current schema, not by applying the actual Sprint 2 `schema.sql` from git.
- Visual or manual checks: tall and wide photos in the grid with no layout jump, a 404 image URL in a real browser, and `ItemDetailModal` / `VoucherDetail` / `WalletVoucherCard` rendering (only `ItemImage` and `CatalogCard` are tested).
- ETL: the `ensureDwSchema` failure path (no failed row possible), an in-run failure reached from the CLI (exit 1 is covered via an unreachable DB; in-run failure is covered in-process), the cron schedule, and performance at 1 M rows.
- The image "dimension / EXIF" policy is not validated (out of scope, S3-Q-7).

rr_test is left in whatever state the last test produced; `resetDb()` cleans both schemas before every test.

- **2026-12-06:** QA PASSED (128/128 integration, 54/54 component), signed off by the PO. Status set to SPRINT 3 COMPLETE.

---

## Sprint 4 — dependency setup (Dev)

**Date:** 2026-12-07 · **Status: READY FOR QA** (map and QR scanner deps are installed and verified).

Everything went into the single root `package.json`. `src/client` and `src/server` are folders in that one package, so no nested package.json files were created.

#### Installed
| Package | Section | package.json range | Resolved (`npm ls`) |
|---|---|---|---|
| `react-leaflet` | dependencies | `^4.2.1` | 4.2.1 (React 18 line; pulls in `@react-leaflet/core@2.1.0`) |
| `leaflet` | dependencies | `^1.9.4` | 1.9.4 |
| `@types/leaflet` | devDependencies | `^1.9.23` | 1.9.23 |
| `@yudiel/react-qr-scanner` | dependencies | `^2.6.0` | 2.6.0 (transitive: `barcode-detector@3.2.5` → `zxing-wasm@3.1.8`, `webrtc-adapter@9.0.6`) |

`npm ls @yudiel/react-qr-scanner react-leaflet leaflet @types/leaflet react @capacitor/core` shows a clean tree with a single `react@18.3.1` deduped and no invalid or peer errors. `--force` and `--legacy-peer-deps` were not used.

#### Already present (not touched)
`multer@2.5.0`, `@types/multer ^2.3.0`, `@aws-sdk/client-s3@3.1185.0` (Sprint 3 E7; `npm ls` is clean). Capacitor `@capacitor/core`/`android`/`cli@9.1.0`.

#### QR library decision: `@yudiel/react-qr-scanner` (chosen by the user, 2026-12-07)
`react-qr-reader` was not installed. Every published version (latest `3.0.0-beta-1`, 2021) has peers `react ^16.8 || ^17` or older, so none of them support React 18. The user chose `@yudiel/react-qr-scanner@2.6.0` from these options:
| Candidate | Latest | React peer | Last publish | Notes |
|---|---|---|---|---|
| `@yudiel/react-qr-scanner` | 2.6.0 | `^17 \|\| ^18 \|\| ^19` | 2026-05-13 | Ready-made `<Scanner>` component; deps `barcode-detector`, `webrtc-adapter` |
| `react-zxing` | 3.0.0 | `^16.8 \|\| ^17 \|\| ^18 \|\| ^19` | 2026-06-01 | `useZxing` hook; dep `barcode-detector` |
| `html5-qrcode` | 2.3.8 | none (framework-agnostic) | 2023-04-15 | Not maintained (no publish in about 3.5 years); not recommended |

#### Verification
- `npm run typecheck`: pass (all 3 tsconfigs).
- `npm test`: 54/54 passed (2 files).
- `npm run build:client`: pass. The >500 kB chunk warning is pre-existing; leaflet is not imported yet, so it is not bundled.
- All checks above were rerun after the QR scanner install, with the same results.
- `npm audit`: no new findings (none from barcode-detector, zxing-wasm or webrtc-adapter). Before and after both show 7 (3 moderate, 2 high, 2 critical): vitest, tinypool, vite, tar, esbuild, vite-node, @vitest/mocker. Note that the brief said the baseline was 6; it was already 7 before this install.

#### Follow-up for the map ticket (not wired in)
- Import `leaflet/dist/leaflet.css` once (e.g. in `src/client/main.tsx` or the map component).
- Under Vite the default marker icon breaks because the image URLs are resolved by Leaflet at runtime. Import `marker-icon.png`, `marker-icon-2x.png` and `marker-shadow.png` from `leaflet/dist/images/` and set `L.Icon.Default.mergeOptions({...})` (or pass an explicit `L.icon`).
- Consider lazy-loading the map view (`React.lazy`), since the main chunk is already 560 kB.
- Capacitor/Android: check that the CSP or WebView allows the tile server origin (e.g. `tile.openstreetmap.org`).

#### Follow-up for the scanner ticket (not implemented)
- **Android camera permission:** add `<uses-permission android:name="android.permission.CAMERA" />` and `<uses-feature android:name="android.hardware.camera" android:required="false" />` to `android/app/src/main/AndroidManifest.xml`, then run `npx cap sync android`.
- **Secure context:** `getUserMedia` only works in a secure context. HTTPS on Render and the Capacitor `https://localhost` WebView are fine. Plain `http://<LAN-IP>` dev URLs will not get camera access (only `localhost` is exempt).
- **WASM from CDN:** when the browser has no native `BarcodeDetector` (e.g. Safari/iOS and desktop Chrome on Windows/Linux; Android Chrome usually has it), `barcode-detector` fetches `zxing_reader.wasm` (about 946 kB) at runtime from `https://fastly.jsdelivr.net/npm/zxing-wasm@3.1.8/dist/reader/`. If the app must work offline or behind a CSP, self-host it: copy `node_modules/zxing-wasm/dist/reader/zxing_reader.wasm` into the Vite `public/` folder (or import it with `?url`), then call `prepareZXingModule({ overrides: { locateFile: (p, prefix) => p.endsWith('.wasm') ? '/' + p : prefix + p } })`. `@yudiel/react-qr-scanner` re-exports this function. Its README shows `setZXingModuleOverrides`, which `barcode-detector` marks as deprecated. Otherwise the CSP needs `connect-src https://fastly.jsdelivr.net` and `script-src 'wasm-unsafe-eval'`.
