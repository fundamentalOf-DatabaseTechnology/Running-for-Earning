> **SPRINT 5 COMPLETE (Historical Maps, E12), 2026-12-10: QA passed, PO signed off; on-device checks 1–5 outstanding.** See [Sprint 5](#sprint-5) at the end of this file.
>
> **SPRINT 4 COMPLETE (2026-12-07): QA passed, PO signed off; on-device checks outstanding** (see [S4 QA results](#s4-qa-results); QA low findings O-1 and O-2 FIXED by Dev the same day; the 13-item on-device checklist is still to be run on an Android phone). Sprint 3 COMPLETE (2026-12-06, PO signed off); see [Sprint 3](#sprint-3).

# Sprint 2 — Run logging, anti-cheat speed gate, +20 PTS/km run credit (Epic E6)

| Field | Value |
|---|---|
| Ticket | S2 (Sprint 2, one epic: **E6 Run logging and run credit**) |
| Status | **SPRINT 2 COMPLETE** (2026-12-06). QA passed (82/82 integration, 43/43 component tests on real PostgreSQL 16) and the PO signed off. The items under S2 QA results → not covered carry over to the backlog. |
| Owner (current) | Dev (UI wiring done) → **QA** |
| Next role | **QA** for the whole sprint: server ACs (AC-11.15 – AC-11.26, AC-10.1 – AC-10.7), client ACs (AC-9.1 – AC-9.20, AC-9.22, AC-11.1 – AC-11.14), AC-9.21/AC-11.12 (manifest) and the on-device checklist in [S4 Dev wiring notes](#s4-dev-wiring-notes). |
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

---

<a id="sprint-4"></a>
# Sprint 4 — Live GPS run tracking (E9), real product photos (E10), Wallet QR scanner (E11)

| Field | Value |
|---|---|
| Ticket | S4 (Sprint 4, three epics: **E9 Live GPS run tracking**, **E10 Real product photos in the catalog**, **E11 Staff voucher validation by QR scan on the Wallet screen**) |
| Status | **SPRINT 4 COMPLETE (2026-12-07): QA passed, PO signed off; on-device checks outstanding.** QA passed (132/132 unit/component incl. the O-1 regression test, 161/161 integration on real PostgreSQL 16; build and typecheck pass) and the PO signed off; see [S4 QA results](#s4-qa-results). QA low findings O-1 (live-run reopen history race) and O-2 (manifest comment) FIXED by Dev on 2026-12-07; O-3 is a test-environment note. Carry over to the backlog: the not-yet-automated E9/E11 container ACs and the E10 seed suite, and the on-device checks (S4 QA results). Earlier: QA PASSED (2026-12-07); READY FOR QA (whole sprint, Dev UI wiring pass). |
| UX components outstanding | **DONE (UX, 2026-12-07)**; **wired (Dev, 2026-12-07)**. See [S4 UX notes](#s4-ux-notes) and [S4 Dev wiring notes](#s4-dev-wiring-notes). |
| Owner (current) | — (sprint closed; PO signed off 2026-12-07) |
| Next role | **On-device checks** on an Android phone ([S4 QA results](#s4-qa-results), the 13-item device checklist); then the next sprint. |
| Date | 2026-12-07 |
| Stack | Unchanged: React 18 + Vite, Express 5 + Node 22 (TypeScript), PostgreSQL 16, `pg`, no ORM. Android shell: Capacitor 9.1.0 (`capacitor.config.ts`: `androidScheme: 'https'`, `cleartext: false`, `CapacitorHttp` + `CapacitorCookies` enabled). |
| Dependencies | Already installed and verified in [Sprint 4 — dependency setup (Dev)](#sprint-4--dependency-setup-dev) above: `react-leaflet@4.2.1`, `leaflet@1.9.4`, `@types/leaflet`, `@yudiel/react-qr-scanner@2.6.0`. That entry is **not repeated here**; its "Follow-up for the map ticket" and "Follow-up for the scanner ticket" notes are binding inputs to E9 and E11. **One new dependency** for this sprint: `@capacitor/geolocation` (Dev task D9.1). Nothing else may be added without PO approval. |
| Sources | **User scope for Sprint 4** (three epics: LiveRunScreen with map, timer, Start/Finish using Capacitor Geolocation and posting to `/api/runs`; Unsplash image URLs for all 12 seeded rewards shown in `CatalogView`; a QR scanner on the Wallet screen using `@yudiel/react-qr-scanner` with camera permission in `AndroidManifest.xml`). **User/PO answers of 2026-12-07** to S4-Q-1 … S4-Q-8, including the E11 instruction: "Build a simple server endpoint that takes a voucher_code and marks it as used atomically." **BRD** §4.4 notes D3 ("a 12-item photographic reward catalog"), D4 ("QR codes on wallet vouchers"), D5 ("item photos on wallet vouchers"). **Doc** `running_earning_documentation.html` §13 ("voucher validation at a partner is out of scope"). **Deck p.6** NEXT box "Run ingest + anti-cheat — reject > 25 km/h, GPS jumps". Sprint 2 E6 (R6.1–R6.13, the `POST /api/runs` contract, as built in `src/server/runs.ts` + `validation.ts`). Sprint 1 R5.9 (QR payload = `voucher_code`), A-20/Q-32 (mark-as-used replay = 409 `ALREADY_USED`). Sprint 3 E7 (R7.1–R7.3, `image_url`) and the S3 UX pass (`ItemImage`). As-built code read for this spec: `src/server/{runs,validation,rewards,seed,storage}.ts`, `schema.sql`, `src/client/App.tsx`, `views/{LogRunContainer,CatalogView,WalletView,idempotency}`, `components/{shared/ItemImage,shared/AppShell,shared/validation,Catalog/CatalogCard,Wallet/*,Runs/*}`, `capacitor.config.ts`, `android/app/src/main/AndroidManifest.xml`, `client.Dockerfile`, `server.Dockerfile`, `docker/nginx.conf`, `render.yaml`. |
| Precedence | User scope > Sprint 1–3 conventions (as built) > Docs/Deck. BA assumptions are **[S4-A-n]**; open questions **[S4-Q-n]**. |

## S4 Open questions — ANSWERED by the user/PO (2026-12-07)
| # | Question | Answer (user/PO, 2026-12-07) |
|---|---|---|
| **S4-Q-1** | **What should scanning a QR code on the Wallet screen do?** The docs define no scanner: the Wallet only *shows* each voucher's QR (payload = `voucher_code`, R5.9), and Doc §13 says "voucher validation at a partner is out of scope". The options were: (A) the runner opens their own voucher by scanning it; (B) staff scan **another user's** voucher and mark it used; (C) something else. | **ANSWERED: Option B.** Staff scan another user's voucher to mark it as used. User: "Build a simple server endpoint that takes a voucher_code and marks it as used atomically." **PO decision: this supersedes Doc §13 ("voucher validation at a partner is out of scope") for Sprint 4.** Option A is dropped. E11 below is specified for B. |
| S4-Q-2 | Show the Unsplash photographer credit ("Photo by X on Unsplash")? The Unsplash License allows free use; attribution is appreciated but not required. | **ANSWERED: yes, as a small text credit in the seed script COMMENTS only**, e.g. `// Photo by <name> on Unsplash — https://unsplash.com/photos/<id>` next to each URL. **Not shown in the UI.** |
| S4-Q-3 | Map tiles: OpenStreetMap's public tile servers or a commercial provider? | **ANSWERED: OpenStreetMap tiles.** Keep the "© OpenStreetMap contributors" attribution. **Risk (kept):** OSM's tile usage policy allows light use only (valid User-Agent/Referer, no bulk download or prefetch, no heavy traffic) and offers no production SLA; OSM can block heavy users. Before a high-traffic launch, revisit with a keyed provider (one constant, D9.6). |
| S4-Q-4 | Hotlink from `images.unsplash.com`, or copy the photos into our own object storage? | **ANSWERED: hotlink from `images.unsplash.com`.** If a photo is removed by its author, `ItemImage` shows the placeholder. |
| S4-Q-5 | Keep the placeholder catalog names (Q-28) and only add photos? | **ANSWERED: keep the placeholder names; only add photos.** |
| S4-Q-6 | Send the raw GPS track to the server for verification/storage? | **ANSWERED: send only distance and time** (the Sprint 2 contract: `distance_km`, `duration_seconds`, `started_at`). **No GPS route goes to the server.** |
| S4-Q-7 | Keep the screen awake: Screen Wake Lock API or a plugin? | **ANSWERED: the browser Screen Wake Lock API** (feature-detected; no new dependency). |
| S4-Q-8 | Self-host `zxing_reader.wasm` or load it from the CDN? | **ANSWERED: keep the CDN** (`fastly.jsdelivr.net`). |

<a id="s4-dev-start-order"></a>
### S4 Dev start order (user instruction, 2026-12-07)
1. **E11 backend:** the schema change + the `redemptions_guard_update` trigger change (R11.10, R11.11; D11.2), the `requireAdminWith` refactor (R11.2; D11.3), and the `POST /api/staff/vouchers/redeem` endpoint with idempotency and the rate limiter (R11.1, R11.3, R11.13–R11.15; D11.4), including the test seams `staffHooks` and `staffRateLimit`. `is_admin` exposure to the client is already built (R11.12); no change is needed there.
2. **E10 seed:** Unsplash URLs with photographer-credit comments, the NULL-only backfill and the `seed.ts` refactor (D10.1–D10.4).
3. **Native:** `npm install @capacitor/geolocation@^9` (D9.1), the `AndroidManifest.xml` location + camera entries ([S4 cross-cutting](#s4-cross-cutting)), then `npx cap sync android`.
4. **UI wiring after UX delivers:** the E9 non-visual client modules (`geo.ts`, `liveRunTrack.ts`, `runSubmit.ts`, `pendingRun.ts`) and their unit tests can be built before UX; the containers (`LiveRunContainer`, `StaffVoucherScanner`) and the `App.tsx`/`WalletView` wiring wait for the UX components.

### Conflicts and findings from reading the code (for the user/PO)
1. **E10 is mostly data.** `CatalogView` → `CatalogGrid` → `CatalogCard` already renders `ItemImage` with `item.image` (Sprint 3 UX pass), and so do `ItemDetailModal`, `VoucherDetail` and `WalletVoucherCard`. All read paths return `image = COALESCE(image_url, image)` (R7.3). No component change is needed to "display them in CatalogView".
2. **No `S3_PUBLIC_BASE_URL` restriction exists on `image_url`.** The only rule is the DB CHECK `reward_items_image_url_chk` (`^https?://[^[:space:]]+$`). `S3_PUBLIC_BASE_URL` is used only by `storage.ts` to build URLs for admin uploads. Seeded Unsplash URLs and uploaded URLs can coexist in `image_url`.
3. **Editing the seed data alone will not add images in production.** `seedCatalog()` uses `INSERT … ON CONFLICT (slug) DO NOTHING`, so existing rows are skipped. The seed is also not run on deploy (`render.yaml` and `server.Dockerfile` do not run it), only by hand with `npm run seed`. E10 adds a guarded backfill (R10.3) and a runbook step (R10.5).
4. **`seed.ts` runs `main()` at import time** and closes the pool, so it cannot be tested in-process today. E10 asks Dev to export the catalog functions and guard `main()` (D10.3).
5. **The `/api/runs` contract works for GPS runs without change.** Constraints the LiveRunScreen must respect: distance ≥ 0.1 km and ≤ 250 km with ≤ 3 decimals; duration is an integer 1 … 86 400 s; `started_at` has an explicit offset (the existing `toLocalISOWithOffset` gives whole seconds); the run must have started within 30 days and must not end more than 5 min in the future; one run per `started_at` instant (409 `RUN_ALREADY_LOGGED`); the average-speed gate is > 25 km/h. The **GPS-jump** part of Deck p.6's anti-cheat stays client-side only (S4-Q-6).
6. **QR purpose:** Doc §13 says partner validation is out of scope. **Resolved:** the user chose staff validation (option B) on 2026-12-07, and the PO decision supersedes Doc §13 for Sprint 4 (S4-Q-1).
6a. **`requireAdmin`'s 403 message is image-specific** ("Only admins can change reward images.", asserted verbatim by `09-reward-images.test.ts:327`). It is also applied router-wide to `/api/admin/*`. So the voucher endpoint lives on a **separate `/api/staff` router**, guarded by a message-parameterised version of the same check (R11.2). The Sprint 3 behaviour and test stay unchanged.
6b. **`is_admin` already reaches the client:** `USER_COLUMNS` in `src/server/users.ts` includes it, so `/auth/me`, login, register, `/profile` and `/onboarding` return `user.is_admin`, and `src/client/components/types.ts` `User.is_admin` exists. No server change is needed for the client to know it (R11.12).
7. **Android back button:** `@capacitor/app` is not installed. With the app's state-based routing (no browser history), the hardware back button closes the activity. That sends the app to the background and stops foreground GPS tracking. E9 specifies a `history.pushState` guard (R9.14), so no new dependency is needed.
8. **The onboarding "Fitness Tracking" toggle** (R2.5) is client-only and not persisted. It does **not** gate GPS tracking; the OS permission is the only gate.
9. **There is no CSP** in `docker/nginx.conf`, the server or `index.html`. The dependency entry's note "check that the CSP allows the tile server origin" needs no action today. The Android WebView loads `https://` tiles and images normally; `CapacitorHttp` only patches fetch/XHR, not `<img>` tiles.
10. **Privacy:** OSM tile requests reveal the runner's approximate area (tile coordinates) and IP to the tile provider. Coordinates are never sent to our server in Sprint 4.
11. The dependency setup entry above is still "READY FOR QA" (install only; no feature code). It does not block Dev or UX.

---

## S4.0 Conventions inherited (still binding)
- Everything in **S2.0** and **S3.0** applies: `/api` base, JSON error envelope, identity only from `rr_session` (`requireSession`), no `user_id` from body/query, idempotency key format `^[A-Za-z0-9_-]{1,128}$` sent in the body **and** the `Idempotency-Key` header (as `LogRunContainer` does), ledger append-only, balance = `SUM(delta)` (server-authoritative; the client never computes a balance as old + points).
- **Server changes in Sprint 4 are limited to:** `seed.ts` (E10); and for E11, `schema.sql` (the `redemptions` columns, constraint, index and trigger), a new `src/server/staff.ts`, a small refactor of `requireAdmin` in `admin.ts` (same behaviour and message for the image route), the mount in `app.ts`, and the voucher-code check in `validation.ts`. `runs.ts` and the `/api/runs` contract are unchanged (E9 needs no server change). `point_ledger` is never touched by E11. If Dev finds another server change necessary, stop and ask the BA/PO.
- UX components are presentational React 18 + TS + Tailwind in `src/client/components/<Area>/`, props and callbacks only, exported from `components/index.ts`. Library code that needs a device or a heavy bundle (react-leaflet, `@yudiel/react-qr-scanner`, `@capacitor/geolocation`) is injected through a **slot or render prop** (the `renderQrCode` pattern of `VoucherQrCode`) or lives in a separately lazy-loaded component, so component tests run in jsdom without a camera, GPS or Leaflet.
- **Bundle budget:** the main chunk is ~560 kB today. Leaflet, react-leaflet, `@capacitor/geolocation`'s web code and `@yudiel/react-qr-scanner` must **not** enter the main chunk; they load with `React.lazy` + dynamic `import()` when the screen opens (AC-9.20, AC-11.14).

---

## Epic E9 — Live GPS run tracking (`LiveRunScreen`)

### User stories
- **E9-S1** (User scope; Deck p.2 "Every kilometre pays"): As a runner, I want to press Start, run with my phone, and press Finish, so my run is measured by GPS and I don't have to type distance and time.
- **E9-S2** (User scope): As a runner, I want to see a map with my route and current position, a running timer, my distance and the points I'm earning, so I know how my run is going.
- **E9-S3** (Sprint 2 E6): As a runner, I want the finished run credited like any logged run (+20 PTS per km, the 25 km/h gate, never twice), so GPS runs and manual runs follow the same rules.
- **E9-S4** (CLAUDE.md idempotency): As a runner on a bad connection, I want my finished run kept and retried safely until it is saved, so I never lose a run or get credited twice.
- **E9-S5**: As a runner, I want clear guidance when location permission is denied, location is off, the signal is weak, or my device can't track, and I want manual logging as a fallback.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R9.1 | **Foreground-only tracking (explicit Sprint 4 limitation).** `@capacitor/geolocation` `watchPosition` delivers fixes only while the app is in the foreground with the screen on. When the screen locks or the app is backgrounded, fixes stop; tracking resumes when the app is visible again. The UI must say so before Start and during the run (copy in UX note 4). **Background tracking (a background-geolocation plugin + an Android foreground service, `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE_LOCATION`) is out of scope.** | User facts; **[S4-A-9]** |
| R9.2 | **Server contract unchanged.** On Finish the client sends exactly the Sprint 2 `POST /api/runs` body `{ distance_km, duration_seconds, started_at, idempotency_key }` plus the `Idempotency-Key` header. No track, no coordinates, no new fields. Responses and error codes are exactly the Sprint 2 table (201, 200 replay, 400, 401, 409, 422, 500). | R6.1–R6.13; S4-Q-6 |
| R9.3 | **`started_at`** = the instant Start was pressed, **floored to the whole second**, serialized with `toLocalISOWithOffset(new Date(startMs))` (existing helper in `components/shared/validation.ts`; it outputs whole seconds and the local offset). | R6.1 |
| R9.4 | **`duration_seconds`** = elapsed time from Start to Finish, measured with a monotonic clock (`performance.now()`) so a device clock change does not affect it: `Math.max(1, Math.round((finishPerf - startPerf) / 1000))`. It is wall-clock elapsed time (no pause/resume in Sprint 4) and includes time while the app was backgrounded. Hard cap: at **86 400 s** the run auto-finishes (R6.1 limit). | R6.1; **[S4-A-10]** |
| R9.5 | **`distance_km`** = `Math.floor(total_m) / 1000`, where `total_m` is the filtered haversine sum (R9.6–R9.9). Flooring to whole metres gives ≤ 3 decimals (R6.2) and never overstates. The client never rounds up. | R6.2, R6.5 |
| R9.6 | **Haversine:** `d = 2R·asin(√(sin²(Δφ/2) + cos φ1·cos φ2·sin²(Δλ/2)))` with **R = 6 371 008.8 m** (mean Earth radius), in a pure function `haversineMeters(a, b)`. | **[S4-A-11]** |
| R9.7 | **Fix acceptance filter** (applied to every fix before it can extend the track): (a) drop if `coords.accuracy > 25` m (**MAX_ACCURACY_M = 25**); (b) drop if the fix `timestamp` is ≤ the last accepted fix's timestamp (duplicate or out of order); (c) drop if the fix is older than **15 s** on arrival (`Date.now() - timestamp > 15000`; a cached fix); (d) drop if latitude/longitude are not finite or out of range. Dropped fixes still update the GPS-quality indicator (R9.11). | **[S4-A-12]** |
| R9.8 | **Jitter filter:** an accepted fix extends the track only if `d = haversine(anchor, fix) >= max(5 m, fix.accuracy)` (**MIN_SEGMENT_M = 5**), where `anchor` is the last point added to the track. Smaller moves are ignored and the anchor stays where it is. Slow movement is therefore not lost: it is counted once the runner is far enough from the anchor. | **[S4-A-12]** |
| R9.9 | **Jump filter:** with `dt = (fix.timestamp - anchor.timestamp) / 1000` s, a segment is a **jump** and is discarded (no distance added, anchor unchanged) if its speed `d / dt` is above **12 m/s** (43.2 km/h, **MAX_SEGMENT_SPEED_MPS = 12**) when `dt <= 30` s, or above **6.944 m/s** (25 km/h, the server limit, **MAX_GAP_SPEED_MPS = 125/18**) when `dt > 30` s (a signal gap, e.g. the screen was locked). A gap segment that passes is counted as a straight line (an underestimate, never an overestimate). **Re-anchor rule:** after **5 consecutive** jump rejections (**REANCHOR_AFTER = 5**), the next fix that passes R9.7 becomes the new anchor with **no** distance added (this recovers from a bad anchor). The counts of dropped fixes, jumps and gaps are kept for the summary and for QA. | Deck p.6 "GPS jumps" (client-side only, S4-Q-6); **[S4-A-12]** |
| R9.10 | **Start gating:** after permission is granted, the screen shows "Finding GPS…" and starts watching. **Start** is enabled when the first fix passes R9.7, or after **30 s** without one (hint: "Weak GPS signal: you can start, but distance may be under-counted until the signal improves"). Tracking after Start uses the same watch. The first fix accepted after Start becomes the first anchor; fixes before Start never count. | **[S4-A-13]** |
| R9.11 | **GPS quality indicator** (for UX): `good` = last fix accuracy ≤ 10 m; `fair` ≤ 25 m; `weak` > 25 m; `none` = no fix for > 10 s. | **[S4-A-13]** |
| R9.12 | **Finish:** "Finish" opens a confirmation ("Finish run?" Finish / Keep running). On confirm, the watch is cleared (`clearWatch`), the wake lock is released, and the payload is computed (R9.3–R9.5). If `distance_m < 100` (server minimum 0.1 km), the run is **not** sent: show "too short" with **Keep running** (the watch restarts; `started_at` and the track are unchanged) and **Discard**. Otherwise send immediately (R9.13). | R6.1; **[S4-A-14]** |
| R9.13 | **Idempotency: exactly one key per finished run.** The key is created once at Finish confirmation (`newIdempotencyKey()`), together with the frozen payload. Every automatic retry and every "Try again", including after an app restart (R9.15), reuses **that** key and **that** payload. A new key is used only for a new run. Retry policy as in `LogRunContainer`: up to **3 attempts** on `NETWORK_ERROR`, back-off 800 ms × (attempt − 1), timeout 15 s per request. 201 and 200 replay are both success and show the same success state. | CLAUDE.md; R6.8; LogRunContainer |
| R9.14 | **Leaving during a run:** while `phase` is `running`, closing the screen (X button, Android hardware back, browser back) shows "Discard this run? Your progress will be lost." (Discard / Keep running). Implementation: when the screen opens, `history.pushState({ liveRun: true }, '')`; on `popstate` while running, push the state again and show the confirm dialog; on close, remove the state (`history.back()` once if the entry is still on top). `beforeunload` is also guarded while running. No new dependency (`@capacitor/app` is not installed). | Finding 7; **[S4-A-15]** |
| R9.15 | **Unsent run persistence:** right after Finish confirmation (before the first POST) the client writes `localStorage["rr.liveRun.pending.v1." + user.id] = JSON { payload, idempotency_key, saved_at }`. The entry is **removed** on success (201/200), on a **terminal** error (`VALIDATION_ERROR`, `SPEED_LIMIT_EXCEEDED`, `RUN_ALREADY_LOGGED`, `IDEMPOTENCY_KEY_MISMATCH`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID`), or when the user taps **Discard**. It is **kept** on `NETWORK_ERROR`, `ROLLED_BACK`, any other 5xx, `ONBOARDING_INCOMPLETE`, and `401` (the session-expired handler logs the user out, and the pending run is offered again after login). When the LiveRunScreen opens, or the Dashboard mounts, and a pending entry exists for the current user, show "You have an unsaved run from {date}, {km} km" with **Save now** (sends the stored payload with the stored key) / **Discard**. Only the payload is stored, **never coordinates**. At most one pending run per user; a new run cannot start until the pending one is saved or discarded. | R9.13; **[S4-A-16]** |
| R9.16 | **Points and speed preview:** during the run and on the summary, show `runPointsFor(Math.floor(total_m))` and the average pace/speed (existing helpers). If `exceedsRunSpeedLimit(distance_m, duration_seconds)` is true at Finish, still send the run (the server decides, as in S2) and expect 422 `SPEED_LIMIT_EXCEEDED`. The client never displays a balance it computed. | R6.13; S2 UX note 2 |
| R9.17 | **Permissions (native, Android):** before watching, call `Geolocation.checkPermissions()`. If `location` is `prompt`/`prompt-with-rationale`, show the pre-permission explainer (UX note 3), then call `Geolocation.requestPermissions({ permissions: ['location', 'coarseLocation'] })`. `location === 'granted'` → continue. `location !== 'granted'` but `coarseLocation === 'granted'` (the Android 12+ "Approximate" choice) → state `approximate-only`: tracking is blocked, because approximate fixes (accuracy of about a kilometre) all fail R9.7. `denied` → state `permission-denied`, with instructions: Android Settings → Apps → StrideRewards → Permissions → Location → "Allow only while using the app" + "Use precise location". **Never request background location.** | User facts; **[S4-A-17]** |
| R9.18 | **Web (plain browser, Render HTTPS):** `@capacitor/geolocation` falls back to the browser Geolocation API. The browser shows its own prompt on the first `watchPosition`. In the web implementation `requestPermissions()` is not implemented (it throws "Not implemented on web"; Dev verifies this with the installed version), so the container calls `watchPosition` directly and maps a `PERMISSION_DENIED` error to `permission-denied`. Requirements: a secure context (`window.isSecureContext`: HTTPS or `http://localhost`) and `navigator.geolocation`. If either is missing → state `unsupported` with the copy "GPS tracking needs a secure (https) connection and location support. Use Log a run instead." and a button that opens the manual LogRunModal. In a desktop browser the screen works, but Wi-Fi-based accuracy is usually worse than 25 m, so the indicator shows `weak` and the distance may stay at 0. The screen shows the info line "GPS tracking works best in the StrideRewards Android app." whenever `Capacitor.getPlatform() === 'web'`. | User facts; **[S4-A-18]** |
| R9.19 | **Location services off** (the device-level switch on Android): the plugin rejects the permission check or the watch with a "location disabled/unavailable" error. Map that to state `location-off`: "Location is turned off. Turn on Location in your phone's quick settings, then tap Try again." Try again re-runs the permission check and the watch. Dev confirms the exact error code/message of the installed plugin version and records it in the Dev notes. The browser's `POSITION_UNAVAILABLE` → also `location-off`; `TIMEOUT` → stay in `acquiring`/`weak` (the watch keeps going). | User facts |
| R9.20 | **Keep the screen on:** at Start, if `'wakeLock' in navigator`, call `navigator.wakeLock.request('screen')`; request it again on `visibilitychange` → `visible` while running; release it on Finish/Discard/unmount. A failure or missing support is silent apart from the standing guidance copy. When the app returns to the foreground after a gap > 30 s, show a dismissible banner "Tracking paused while the app was in the background ({m} min). Distance for that gap was estimated in a straight line." | S4-Q-7 |
| R9.21 | **Map:** react-leaflet `MapContainer` with an OSM `TileLayer` `https://tile.openstreetmap.org/{z}/{x}/{y}.png`, `maxZoom: 19`, attribution `&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors` (always visible; the Leaflet attribution control must not be removed). Tile URLs **must be https** (Android `cleartext: false`). Initial zoom **16**, centred on the first fix. Before a fix, it shows a neutral world view at zoom 2 with "Finding GPS…" overlaid. It shows the accepted track as a `Polyline` and the current position as a marker or `CircleMarker`, plus an accuracy `Circle` (radius = accuracy in metres). The map **follows** the runner until the user pans or zooms by hand; then a **Re-center** button appears, which resumes following. Track points are kept in memory only. Beyond **20 000** points, only every 5th point is added to the polyline (distance accounting is not affected). | User facts; S4-Q-3; dependency follow-up notes |
| R9.22 | **Onboarding required** (as R6.11): the entry points are only shown inside `MainApp` (onboarded users). A 409 `ONBOARDING_INCOMPLETE` is still handled: the run is kept pending and "Complete setup" is offered, as in LogRunModal. | R6.11 |

### UX notes (what UX must deliver; presentational, props only, `src/client/components/LiveRun/`)
1. **Entry points (UX decides the exact placement and states it):** (a) a primary "Start GPS run" action next to the existing "Log a run" in `WeeklyGoalProgress`/`ProfileHeader` (new optional prop `onStartLiveRun?: () => void`); (b) in `AppShell`, next to the existing `onLogRun` button (new optional prop `onStartLiveRun?`); (c) in the `LogRunModal` idle state, a secondary link "Track with GPS instead" (new optional prop `onSwitchToLiveRun?`). All of them are optional props, so existing tests stay green.
2. **`LiveRunScreen`** (a full-screen overlay above `AppShell`; mobile-first, safe-area padding, touch targets ≥ 48 px). Proposed props (UX may refine them, but keep the names stable once published):
   ```ts
   export type LiveRunPhase =
     | 'checking'            // permission check in progress
     | 'explain-permission'  // pre-permission explainer, before the OS prompt
     | 'permission-denied' | 'approximate-only' | 'location-off' | 'unsupported'
     | 'acquiring'           // watching, waiting for a good fix (Start disabled until R9.10)
     | 'ready'               // good fix (or 30 s elapsed): Start enabled
     | 'running'
     | 'confirm-finish' | 'confirm-discard'
     | 'too-short'           // distance < 100 m after Finish
     | 'submitting' | 'retrying' | 'success' | 'error';
   export type GpsQuality = 'good' | 'fair' | 'weak' | 'none';
   export interface LiveRunScreenProps {
     phase: LiveRunPhase;
     platform: 'android' | 'web';
     elapsedSeconds: number;            // the container ticks it every 1 s from performance.now()
     distanceM: number;                 // floored metres
     pointsPreview: number;             // runPointsFor(distanceM)
     paceSecondsPerKm: number | null;   // null under 100 m
     gpsQuality: GpsQuality;
     accuracyM: number | null;
     startEnabled: boolean;             // R9.10
     weakSignalHint: boolean;           // 30 s without a good fix
     gapNotice: { minutes: number } | null;                          // R9.20 banner
     pendingRun: { startedAt: string; distanceKm: number } | null;   // R9.15 banner
     retryAttempt: number; maxRetries: number;
     error: RunLogError | null;         // reuse getRunErrorCopy()
     result: RunLogResult | null;       // success: reuse RunSummary
     mapSlot: ReactNode;                // the lazy LiveRunMap, injected by the container
     onRequestPermission(): void; onRetryPermission(): void; onOpenManualLog(): void;
     onStart(): void; onFinish(): void; onConfirmFinish(): void; onKeepRunning(): void;
     onClose(): void; onConfirmDiscard(): void;
     onTryAgain(): void; onDiscardPending(): void; onSavePending(): void;
     onDismissGapNotice(): void; onDone(): void; onCompleteOnboarding?: () => void;
   }
   ```
3. **Pre-permission explainer** (`explain-permission`): why location is needed ("to measure your distance while you run"), "only while the app is open", "your route stays on your phone; we only save distance, time and start time", then the button "Allow location" (→ `onRequestPermission`).
4. **Foreground-only guidance (mandatory copy, R9.1):** shown in `ready` above Start, and as a compact reminder while `running`: "Keep StrideRewards open and your screen on while you run. Tracking pauses if you lock the phone or switch apps."
5. **Running layout:** the map (top ~55%); a stats panel with the timer `h:mm:ss` (tabular numerals, `aria-live="off"`; announce only each full km through a polite live region), distance `x.xx km`, pace `m:ss /km`, "+N PTS", and a GPS quality chip (`good`/`fair`/`weak`/`none` with text, not colour only); a large **Finish** button. No Pause button in Sprint 4.
6. **States** as listed in `LiveRunPhase`, each with copy: `permission-denied` and `approximate-only` (the Settings instructions from R9.17, plus "Log manually instead"); `location-off` (R9.19, Try again); `unsupported` (R9.18); `too-short` ("Runs under 0.1 km can't earn points", Keep running / Discard); `submitting`/`retrying` (locked, `aria-busy`, "Saving your run… attempt n of 3"); `success` (reuse `RunSummary`, "+N PTS credited", the new balance from the server; identical for a 200 replay); `error` (reuse `getRunErrorCopy()`). Special cases: `SPEED_LIMIT_EXCEEDED` (show `speed_kmh` and "No points were awarded"; only Discard), `RUN_ALREADY_LOGGED` (Discard), `NETWORK_ERROR`/`ROLLED_BACK` ("Your run is saved on this phone. Try again", plus Discard with a confirm).
7. **`LiveRunMap`** (`components/LiveRun/LiveRunMap.tsx`; it imports react-leaflet and is only ever loaded lazily): props `track: Array<[lat: number, lng: number]>`, `position: { lat; lng; accuracyM } | null`, `follow: boolean`, `onUserPan(): void`, `onRecenter(): void`, `tileUrl: string`, `attribution: string`. It owns the Leaflet CSS import and the default-icon fix (D9.6).
8. Accessibility: the map is decorative (`aria-hidden`) next to a labelled stats panel; every state has a visible heading; all buttons are reachable with the keyboard; colour is never the only signal.
9. Not in UX scope: run history, route replay, pause/resume, background tracking, sharing.

### Dev tasks (E9)
| # | Task | Files |
|---|---|---|
| D9.1 | **Install** `@capacitor/geolocation` with the major matching Capacitor 9. First run `npm view @capacitor/geolocation@^9 version peerDependencies` (the peer must accept `@capacitor/core` 9.x), then `npm install @capacitor/geolocation@^9`. **No `--force` / `--legacy-peer-deps`.** If no 9.x exists, stop and report to the PO (do not install 8.x). Then run `npm run cap:sync` (= `build:mobile` + `npx cap sync android`) and confirm that `android/capacitor.settings.gradle` / `android/app/capacitor.build.gradle` list the plugin. Record `npm ls @capacitor/geolocation` and `npm audit` before/after in the Dev notes. | `package.json`, lockfile, generated files under `android/` |
| D9.2 | **Android manifest:** add the location permissions and the GPS feature (exact XML in [S4 cross-cutting](#s4-cross-cutting)). Do **not** add `ACCESS_BACKGROUND_LOCATION` or any foreground-service permission. | `android/app/src/main/AndroidManifest.xml` |
| D9.3 | **Geolocation seam** `src/client/geo.ts`: `interface GeoSource { platform(): 'android' \| 'web'; check(): Promise<GeoPermission>; request(): Promise<GeoPermission>; watch(onFix: (f: GeoFix) => void, onError: (e: GeoError) => void): Promise<() => Promise<void>> }`, with `GeoFix = { lat, lng, accuracy, timestamp }`, `GeoPermission = 'granted' \| 'approximate' \| 'prompt' \| 'denied'` and `GeoError = { kind: 'denied' \| 'location-off' \| 'timeout' \| 'unavailable' \| 'unsupported'; message }`. The default implementation wraps `@capacitor/geolocation` (`watchPosition({ enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }, cb)`, `clearWatch({ id })`; on web it skips `requestPermissions`, per R9.18). Export `setGeoSource()` for tests (same pattern as `setObjectStorage`). Verify the option names against the installed typings. | new `src/client/geo.ts` |
| D9.4 | **Pure track logic** in `src/client/liveRunTrack.ts` (no React, no Leaflet): `haversineMeters`; `createTrackState()`; `addFix(state, fix, nowMs) → { state, accepted: boolean, reason?: 'accuracy'\|'stale'\|'order'\|'invalid'\|'jitter'\|'jump'\|'gap-accepted'\|'reanchor' }`; `toPayload(state, startMs, durationSeconds) → RunPayload`; and the constants `MAX_ACCURACY_M = 25`, `MIN_SEGMENT_M = 5`, `MAX_SEGMENT_SPEED_MPS = 12`, `MAX_GAP_SPEED_MPS = 125/18`, `GAP_SECONDS = 30`, `STALE_FIX_MS = 15000`, `REANCHOR_AFTER = 5`, `START_WAIT_MS = 30000`, `MAX_DURATION_S = 86400`. It implements R9.5–R9.9 exactly. | new |
| D9.5 | **Submit logic:** extract the POST/retry loop of `LogRunContainer` into `src/client/views/runSubmit.ts` (`submitRun(payload, key, { onRetry, isCurrent }) → Promise<RunLogResult>`, throws `ApiFailure`) and use it from **both** containers. `LogRunContainer` behaviour must not change (its 43 component tests stay green). Add the pending-run storage helpers `loadPendingRun(userId)`, `savePendingRun(userId, entry)` and `clearPendingRun(userId)` (R9.15). They treat `localStorage` errors and corrupt JSON as "no pending run". | `views/LogRunContainer.tsx`, new `views/runSubmit.ts`, new `views/pendingRun.ts` |
| D9.6 | **`LiveRunContainer`** (`src/client/views/LiveRunContainer.tsx`, default export, loaded with `React.lazy`). It owns: the phase machine; the `GeoSource` watch lifecycle (clear the watch on Finish, Discard, unmount and session expiry); the timer (a 1 s `setInterval` that reads `performance.now()`); the wake lock (R9.20); `visibilitychange` gap detection; the history guard (R9.14); the key/payload freeze at Finish (R9.13); persistence (R9.15); and `onLogged(result)` → `onBalance(result.balance)` + `setLastRun(result)`, exactly as `LogRunContainer` does. The map: `const LiveRunMap = lazy(() => import('../components/LiveRun/LiveRunMap'))`, rendered into `mapSlot` inside `<Suspense>`. Inside `LiveRunMap`: `import 'leaflet/dist/leaflet.css'` and the Vite default-icon fix (`import iconUrl from 'leaflet/dist/images/marker-icon.png'`, `iconRetinaUrl` from `marker-icon-2x.png`, `shadowUrl` from `marker-shadow.png`; `L.Icon.Default.mergeOptions({ iconUrl, iconRetinaUrl, shadowUrl })`). The tile URL and attribution come from one constant `MAP_TILES` in `components/constants.ts`. | new; `components/constants.ts` |
| D9.7 | **Wiring in `App.tsx` → `MainApp`:** a `liveRunOpen` state; `<Suspense fallback={<Spinner/>}>{liveRunOpen ? <LiveRunContainer … user={session.user} /> : null}</Suspense>`; pass `onStartLiveRun` to `AppShell` and to `DashboardView` (→ `ProfileHeader` → `WeeklyGoalProgress`), and `onSwitchToLiveRun` to `LogRunContainer` (it closes the modal and opens the live run). The pending-run banner on the Dashboard (R9.15) opens the LiveRunScreen in its pending state. | `App.tsx`, `views/DashboardView.tsx`, `views/LogRunContainer.tsx` |
| D9.8 | **No server change.** Do not modify `runs.ts` or `validation.ts`. | – |

### Acceptance criteria — E9
Unit tests (Vitest, node env; new `tests/components/liveRunTrack.test.ts`). Pure functions, no device:
- **AC-9.1 (haversine)** `haversineMeters` of (0,0)→(1,0) = 111 195 m ± 1 m; (0,0)→(0,1) = 111 195 m ± 1 m; two identical points = 0; a generated 400 m straight fixture sums to 400 m ± 0.5%.
- **AC-9.2 (accuracy)** A fix with accuracy 25 is accepted; 25.1 is dropped (`reason 'accuracy'`) and adds no distance.
- **AC-9.3 (stale/order/invalid)** A fix whose timestamp ≤ the previous accepted one → `'order'`; `nowMs - timestamp = 15001` → `'stale'`; `lat = NaN` or `|lat| > 90` → `'invalid'`.
- **AC-9.4 (jitter)** 60 fixes randomly within 4 m of one point (accuracy 5 m) → total 0 m. A runner moving 3 m per fix for 10 fixes → total 30 m ± 5 m (the anchor holds, nothing is lost).
- **AC-9.5 (jump)** A 1 s-spaced track at 3 m/s with one fix offset by 200 m → that fix is `'jump'`, and the total equals the track without it (± 1 m). 13 m/s with dt ≤ 30 s → jump; 11.9 m/s → accepted.
- **AC-9.6 (gap)** dt = 120 s and d = 800 m (6.67 m/s) → accepted as `'gap-accepted'` (+800 m); dt = 120 s and d = 900 m (7.5 m/s) → jump.
- **AC-9.7 (re-anchor)** A first anchor 1 km off, followed by consistent true fixes → after 5 jump rejections the 6th fix re-anchors with 0 m added; distance then accumulates normally.
- **AC-9.8 (payload)** `toPayload` gives `distance_km = Math.floor(total_m)/1000` (e.g. 5049.9 m → 5.049), an integer `duration_seconds ≥ 1`, and `started_at` matching `^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$` and equal to the floored start second. The R6.1 rules (client `validateRunLog`) accept it whenever `total_m ≥ 100`.

Component/container tests (jsdom; new `tests/components/LiveRun.test.tsx`; a fake `GeoSource` via `setGeoSource`; `api` mocked; `LiveRunMap` replaced by a stub so Leaflet is never loaded):
- **AC-9.9 (permission flows)** check → `prompt` → explainer → request → `granted` → `acquiring`. `denied` → `permission-denied` with the Settings copy and a "Log manually instead" button that calls `onOpenManualLog`. `approximate` → `approximate-only`. A watch error `location-off` → `location-off`, and Try again re-runs check + watch. Web platform with no `navigator.geolocation`, or `isSecureContext = false` → `unsupported`.
- **AC-9.10 (start gating)** Start is disabled in `acquiring`. It is enabled after the first fix with accuracy ≤ 25, or after 30 s (fake timers) together with the weak-signal hint.
- **AC-9.11 (foreground copy)** The R9.1 guidance text is visible in `ready` and in `running`.
- **AC-9.12 (happy path)** Start → feed fixes covering 1.2 km over 420 s → Finish → confirm → exactly **one** `POST /api/runs`. Its body has exactly the keys `distance_km, duration_seconds, started_at, idempotency_key`; the `Idempotency-Key` header equals the body key; the values follow AC-9.8. On 201 → `success` with `RunSummary`; `onBalance` is called with the response `balance` (not old + points); the pending entry is removed; the watch's stop function is called once.
- **AC-9.13 (retry, same key)** Two `NETWORK_ERROR`s then a 201 → 3 POSTs, all with the same key and identical bodies. After 3 failures → `error` with Try again; Try again sends the same key and body again. A 200 replay is treated exactly like a 201.
- **AC-9.14 (one key per run)** Two runs in a row (success, then "Start another") use **different** keys. After Keep running from `too-short`, finishing again uses the key created at that later Finish (no POST was made with an earlier key).
- **AC-9.15 (too short)** Finish with 99 m → no POST, `too-short`. Keep running resumes the watch with the original `started_at`. Discard closes with nothing stored.
- **AC-9.16 (terminal errors)** 422 `SPEED_LIMIT_EXCEEDED` → the error copy shows `speed_kmh` and "No points were awarded", only Discard is offered, and the pending entry is removed. 409 `RUN_ALREADY_LOGGED` → pending entry removed. 400 `VALIDATION_ERROR` → pending entry removed.
- **AC-9.17 (persistence across restart)** The POST fails with `NETWORK_ERROR` ×3 → `localStorage["rr.liveRun.pending.v1.<id>"]` holds the payload + key. Unmount and remount the container → the pending banner appears; **Save now** sends the **stored key and payload** unchanged; on success the entry is removed. A pending entry for another user id is ignored. Corrupt JSON in the entry is treated as none (no crash). Starting a new run is blocked while a pending run exists.
- **AC-9.18 (leave guard)** In `running`, `onClose` and a `popstate` event both show the discard confirm. Keep running continues (the watch is not cleared); Discard clears the watch and creates no pending entry.
- **AC-9.19 (no coordinates leave the device)** Across AC-9.12–9.17, no request body and no `localStorage` value contains `lat`, `lng`, `latitude`, `longitude` or a coordinate array.

Build/static:
- **AC-9.20 (lazy chunks)** After `npm run build:client`, Leaflet, react-leaflet and `@capacitor/geolocation` are in separate chunks that load only when the LiveRunScreen opens: the entry chunk in `dist/client/assets` must not contain the string `leaflet` or `L.TileLayer`. The entry chunk grows by ≤ 15 kB compared with the pre-Sprint-4 build (record both sizes). `leaflet.css` is not in the entry CSS.
- **AC-9.21 (manifest)** `AndroidManifest.xml` contains `ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION` and `<uses-feature android:name="android.hardware.location.gps" android:required="false" />`, and does **not** contain `ACCESS_BACKGROUND_LOCATION` or `FOREGROUND_SERVICE`.
- **AC-9.22 (tiles https + attribution)** `MAP_TILES.url` starts with `https://`. The rendered `LiveRunMap` (in a test that does load react-leaflet) shows "OpenStreetMap" in the attribution control.

On-device checks (manual QA on an Android phone with the `npm run cap:run` build, and in Chrome on the Render HTTPS URL): see the QA notes.

### Edge cases (E9)
- A manual run already logged with exactly the same `started_at` second → 409 `RUN_ALREADY_LOGGED` (terminal). Unlikely in practice.
- A pending run older than 30 days → 400 `VALIDATION_ERROR` `fields.started_at` → terminal: removed, message shown.
- The device clock is more than 5 min fast → server 400 "Run can't end in the future" (terminal). Copy: "Check your phone's date and time."
- Midnight or a DST change during a run: `started_at` carries the offset at the start instant, and the duration is monotonic, so both are correct.
- The 24 h cap is reached → auto-finish (R9.4) and the normal send flow.
- Two tabs/devices: each run has its own key; duplicate start seconds → 409 as above.
- The app is killed by Android while running (not just backgrounded): the in-progress run is lost, because there is no pending entry until Finish. Accepted for Sprint 4 (see Out of scope: in-progress recovery).
- The session expires during `running`: no API call is made while running, so nothing happens until Finish. A 401 at Finish keeps the pending entry and logs the user out; after login the pending banner appears.

### QA notes (E9)
- Run the unit and component suites above, plus the full existing suites (128 integration, 54 component), unchanged.
- **On-device (Android, required):**
  1. First launch: the explainer, then the OS prompt. Choose "Approximate" → `approximate-only`. Then grant precise "While using the app" → tracking works.
  2. Deny ("Don't allow") twice → `permission-denied` with the Settings copy. Enable it in Settings, return, Try again → works.
  3. Turn Location off in quick settings → `location-off`. Turn it on → Try again works.
  4. A real outdoor run of ≥ 1 km on a known route (e.g. a 400 m track × 3) → distance within ±5% of the reference; points = floor(distance_m/50); the server row matches.
  5. Lock the screen for 2 min mid-run, then unlock → gap banner; the gap distance is a straight-line estimate or 0; no crash.
  6. Hardware back during a run → the discard confirm appears and the app does not close.
  7. Airplane mode at Finish → retries, then the error with "saved on this phone". Force-close the app, reopen, log in if needed → pending banner → Save now with network → exactly one run and one `run_credit` in the DB (`SELECT count(*) FROM runs WHERE user_id=…`).
  8. Tiles load over https with the attribution visible; the map follows the runner and Re-center works.
  9. The screen stays on during a run (wake lock), or record that it does not (S4-Q-7).
- **Browser (Render HTTPS; Chrome Android and desktop Chrome):** the prompt appears when watching starts; the info line about the Android app is shown; on desktop, `weak` is shown and the run can still be finished and sent if it is ≥ 0.1 km. Over `http://<LAN-IP>` → `unsupported`.
- Record the device model, Android version, WebView version and plugin version in the QA results.

### S4 E9 Definition of Done
- [ ] AC-9.1 – AC-9.22 pass; on-device checks 1–9 are recorded with results.
- [ ] `@capacitor/geolocation` 9.x installed without force flags; `npx cap sync android` done; manifest updated; the app builds and runs on a device.
- [ ] No server file changed; Sprint 1–3 suites green; `npm run lint`, `npm test` and `npm run build` pass.
- [ ] Entry chunk budget respected (AC-9.20).

---

## Epic E10 — Real product photos for the 12 seeded rewards

### User stories
- **E10-S1** (User scope; BRD D3 "photographic reward catalog"): As a runner, I want to see a real photo for every reward in the catalog, so I know what I'm redeeming.
- **E10-S2** (BRD D5): As a runner, I want the same photo on my wallet vouchers. This is already true through the shared read path.
- **E10-S3** (operator): As the operator, I want existing production catalog rows to get photos without resetting stock or overwriting an image an admin uploaded.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R10.1 | **Column:** seeded photos go into **`reward_items.image_url`** (the Sprint 3 column; its CHECK `^https?://…` applies). The legacy `image` column stays NULL for seeded rows (S3-Q-2: it is to be dropped later). The read paths already return `image = COALESCE(image_url, image)`, so there is **no API or client contract change**. | R7.1–R7.3; Finding 2 |
| R10.2 | **URL format (seed-time assertion):** every seeded URL must match `^https://images\.unsplash\.com/photo-[A-Za-z0-9-]+\?` and include exactly the parameters `w=800&q=80&auto=format&fit=crop` (in any order; no other parameters except an optional `h=` or `crop=`), with length ≤ 512. The seed script throws before touching the DB if any entry fails this check or if two items share a URL. https only (Android `cleartext: false`). | User facts; **[S4-A-19]** |
| R10.3 | **Backfill for existing rows (the seed uses `ON CONFLICT DO NOTHING`):** after the INSERT loop, run **one** statement per catalog item: `UPDATE reward_items SET image_url = $2 WHERE slug = $1 AND image_url IS NULL AND image IS NULL`. It never overwrites an admin-uploaded image (`image_url` set) or a legacy image (`image` set), and it changes **only** `image_url` (never `stock`, `cost`, `title`, `description`, `terms`, `fulfillment`, `voucher_valid_days`). New rows get `image_url` directly in the INSERT. Re-running is a no-op (0 rows updated). These are single autocommit statements: no `users` lock, no ledger access. | Finding 3; **[S4-A-20]** |
| R10.4 | **Seed output:** `[seed] reward_items: N inserted, M already present` (as today), plus `[seed] images: X set on existing rows, Y left unchanged (already had an image)`. | – |
| R10.5 | **Production rollout (runbook, not automated):** after deploying the new server image to Render, open the `server` service Shell and run `npm run seed -- --no-demo` once (`tsx` is a production dependency and `src/server` is in the image; `NODE_ENV=production` also skips the demo user). Re-running is safe. To replace a broken URL later, use a manual SQL fix scoped to the old value: `UPDATE reward_items SET image_url = '<new>' WHERE slug = '<slug>' AND image_url = '<old>'`. | `server.Dockerfile`; `render.yaml` |
| R10.6 | **Display:** no component change. `CatalogCard` (fixed `h-40` box, `object-cover`, `alt = title`, lazy loading), `ItemDetailModal`, `VoucherDetail` and `WalletVoucherCard` already render `ItemImage`, which falls back to the gift placeholder when the image is `null` or fails to load (S3 UX pass). | Finding 1 |
| R10.7 | **Licence/credit:** Unsplash License (free commercial use, no permission needed; attribution appreciated but not required). **No credit is shown in the UI (S4-Q-2, answered).** Each URL in `seed.ts` gets a small text credit comment next to it: `// Photo by <photographer name> on Unsplash — https://unsplash.com/photos/<id>`. Avoid photos whose main subject is an identifiable brand logo or a recognisable face: placeholder products must not imply a partner brand. | S4-Q-2 |

### What each photo must depict (Dev chooses real photos; the BA has no web access, so **no photo IDs are given here**)
| slug | Title (placeholder, Q-28) | Photo should show |
|---|---|---|
| `energy-gel-pack` | Energy Gel Pack | Several unbranded energy-gel sachets, or a runner's hand holding a gel |
| `insulated-water-bottle` | Insulated Water Bottle | A plain stainless-steel insulated bottle, ideally outdoors or on a trail |
| `running-socks` | Running Socks | A pair of athletic/running socks, or running shoes with socks visible |
| `reflective-armband` | Reflective Armband | Night running with reflective/high-visibility gear on an arm |
| `5k-race-entry` | 5K Race Entry Voucher | A road-race start line, or a race bib with runners (no readable brand) |
| `sports-massage-discount` | Sports Massage Discount | A sports/physio massage of a leg or calf |
| `running-cap` | Running Cap | A runner wearing a lightweight running cap, or the cap on its own |
| `coffee-voucher` | Post-Run Coffee Voucher | A cup of coffee in a café setting |
| `gym-day-pass` | Gym Day Pass | A gym interior with equipment (treadmills or weights) |
| `running-shoe-discount` | Running Shoe Discount | A pair of running shoes (no dominant visible logo) |
| `half-marathon-entry` | Half Marathon Entry Voucher | A crowd of runners in a city road race or marathon |
| `vip-trail-race-pass` | VIP Trail Race Entry Pass | A trail runner on a mountain or forest trail |

### UX notes (E10)
- No new component. UX checks the 12 real photos in the catalog grid, the item detail, the confirm modal and the wallet (mobile 360 px and desktop) for cropping (`object-cover` must keep the subject visible in the `h-40` card box). UX records any photo whose subject is cropped badly, so Dev can pick another photo or add `&crop=entropy`/`&h=` to the URL. That is a data change, not a component change.

### Dev tasks (E10)
| # | Task | Files |
|---|---|---|
| D10.1 | Choose 12 real Unsplash photos per the table and build the URLs `https://images.unsplash.com/photo-<id>?w=800&q=80&auto=format&fit=crop`. **Verify that each returns HTTP 200 with `Content-Type: image/*`** (e.g. `curl -sI "<url>"` from a scratch script that is not committed; CI has no network). Record the 12 URLs with their status and content type in the Dev notes. Add the `// Photo by <name> on Unsplash` credit comment next to each URL (R10.7, S4-Q-2). | `src/server/seed.ts` |
| D10.2 | `SeedItem` gets `image_url: string` (required for all 12). The INSERT writes `image_url` (the legacy `image` stays `null`). Add the R10.2 assertion, the R10.3 backfill and the R10.4 log line. Update the header comment (the "no image assets yet" note). Do not change the slugs, titles, costs, stock or descriptions. | `src/server/seed.ts` |
| D10.3 | **Testability:** export `PLACEHOLDER_CATALOG`, `seedCatalog(db: Queryable = getPool())` (returns `{ inserted, imagesSet }`) and `assertCatalogImages(items)`. Run `main()` only when the file is executed directly (`if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()…`), so importing the module has no side effects. `npm run seed` behaves as before apart from the image changes. | `src/server/seed.ts` |
| D10.4 | README: add the R10.5 runbook line (one paragraph). | `README.md` |

### Acceptance criteria — E10 (new `tests/integration/11-seed-images.test.ts`; Sprint 1 harness; real PostgreSQL 16; **no network**)
- **AC-10.1 (data shape)** `PLACEHOLDER_CATALOG` has 12 items; every `image_url` passes `assertCatalogImages` (R10.2); the 12 URLs are distinct. `assertCatalogImages` throws for an `http://` URL, a non-Unsplash host, a missing `w=800` parameter, and a duplicate.
- **AC-10.2 (fresh DB)** `seedCatalog()` on an empty catalog → 12 rows inserted, each with `image_url` equal to its catalog URL and `image` NULL. `GET /api/rewards/catalog` returns `image` = that URL for all 12.
- **AC-10.3 (existing rows backfilled)** Insert the 12 rows as the Sprint 1–3 seed did (`image_url` NULL), then set the `stock` of one item to 7 and redeem another item once (stock −1). `seedCatalog()` → `inserted = 0`, `imagesSet = 12`; every `image_url` is set; `stock`, `cost`, `title`, `description`, `terms`, `fulfillment`, `voucher_valid_days` and `created_at` are byte-identical to before (md5 of those columns); `point_ledger` and `redemptions` counts are unchanged.
- **AC-10.4 (never overwrite)** One row with an admin-uploaded `image_url = 'https://cdn.example.com/rewards/3/x.webp'` and one row with a legacy `image = 'https://legacy.example.com/a.png'` → after `seedCatalog()` both are unchanged, the other 10 get Unsplash URLs, and `imagesSet = 10`.
- **AC-10.5 (idempotent)** Running `seedCatalog()` twice → the second run returns `inserted = 0`, `imagesSet = 0`, and every row is identical to after the first run.
- **AC-10.6 (no side effect on import)** Importing `src/server/seed.ts` in the test does not run `main()`, does not create the demo user and does not close the pool.
- **AC-10.7 (wallet/detail)** A voucher redeemed before the backfill shows the Unsplash URL in `GET /api/rewards/wallet` and `/vouchers/:id` after it (read-time COALESCE).

### QA notes (E10)
- Manual, on the Render web app and on the Android app after running the seed: all 12 cards show photos, with no broken-image icon and no layout jump; the out-of-stock card is grayscale; the item detail and the wallet cards show the same photo. Point one `image_url` at a 404 URL with SQL → the placeholder is shown.
- Manual one-off (outside CI): `curl -sI` each of the 12 URLs → 200 `image/*`.

### S4 E10 Definition of Done
- [ ] AC-10.1 – AC-10.7 pass on real PostgreSQL 16 without network; existing suites green.
- [ ] 12 verified URLs recorded in the Dev notes; the seed has been run on the deployed DB and the result recorded (or the runbook step handed to the PO).

---

## Epic E11 — Staff voucher validation by QR scan (Wallet screen)

> **Decided (user/PO, 2026-12-07; S4-Q-1 = option B).** Staff scan **another user's** voucher QR and the server marks it as used, atomically. This **supersedes Doc §13** ("voucher validation at a partner is out of scope") for Sprint 4. Option A (a runner finding their own voucher by scanning) is **dropped**: it would add UI states and tests for little value. The runner's own E5 "Mark as used" flow is unchanged.

### User stories
- **E11-S1** (User scope; S4-Q-1): As a staff member (an admin account), I want a "Validate voucher" action on the Wallet screen that opens the camera, so I can scan a runner's voucher QR at the counter.
- **E11-S2** (User: "takes a voucher_code and marks it as used atomically"): As staff, I want a scanned Active voucher marked as used exactly once, even if two staff members scan it at the same moment or my connection drops and the app retries.
- **E11-S3**: As staff, I want a clear result: validated (with the reward and the runner's display name), already used (when and by whom), expired, not found, or invalid code; a typed-code fallback when the camera can't be used; and clear camera-permission guidance.
- **E11-S4** (Deck p.2 "Trust"): As the operator, I want only admins to validate vouchers, every validation attributed to the staff member who did it, guessing of codes throttled, and points never touched.

### Business rules
| ID | Rule | Source |
|---|---|---|
| R11.1 | **Voucher code format.** Client and server normalise with `trim()` + `toUpperCase()`. The result is valid only if it matches `^RUN-[A-Z0-9]{3}-[0-9]{4}$` (the existing `redemptions_voucher_code_fmt` CHECK; R5.9: the QR payload is exactly `voucher_code`). Client: anything else → `invalid-code`, and no request is sent. **Scanned content is never opened, navigated to, fetched or rendered as HTML**; at most it is shown as plain text, truncated to 64 characters. Server: a missing, non-string, longer than 64 characters or wrongly formatted `voucher_code` → 400 `VALIDATION_ERROR` with `fields.voucher_code = "Enter a code like RUN-ABC-1234."`. | R5.9; schema.sql |
| R11.2 | **Staff identity = `users.is_admin`** (Sprint 3 R7.9; granted by SQL only; no new role table). The endpoint lives on a **new router mounted at `/api/staff`** with `requireSession` (401) → an admin check (403 `FORBIDDEN`, message **"Only staff can validate vouchers."**). Implementation: refactor `admin.ts` to export a factory `requireAdminWith(message: string)` and keep `export const requireAdmin = requireAdminWith('Only admins can change reward images.')`, so the image route and its verbatim test (`09-reward-images.test.ts:327`) are unchanged. A separate router is needed because `adminRouter.use(requireSession, requireAdmin)` applies the image message to every `/api/admin/*` path (finding 6a). Both checks run before the body is used. An admin may validate any user's voucher, including their own. | R7.9; PO decision S4-Q-1 |
| R11.3 | **Atomic validation (CLAUDE.md redemption rule).** One transaction (READ COMMITTED): `SELECT … FROM redemptions r JOIN reward_items ri ON ri.id = r.item_id WHERE r.voucher_code = $1 FOR UPDATE OF r`. The status is computed with the existing **`voucher_status(r.used_at, r.created_at + make_interval(days => ri.voucher_valid_days), now())`**. `'Used'` → 409 `ALREADY_USED`; `'Expired'` → 409 `VOUCHER_EXPIRED`; `'Active'` → `UPDATE redemptions SET used_at = now(), used_by_user_id = $staff, used_idempotency_key = $key WHERE id = $1 AND used_at IS NULL` (0 rows → 409 `ALREADY_USED`, defensive). The only lock is the `redemptions` row (`FOR UPDATE OF r`; no `users` or `reward_items` lock), so this cannot deadlock with redeem (users → reward_items → INSERT redemptions) or with E5 mark-as-used (the same single-row lock). **`point_ledger` is not touched**: marking a voucher as used never changes points. | CLAUDE.md; R5.1; E5 |
| R11.4 | **Scanner settings:** `@yudiel/react-qr-scanner` `<Scanner>` with `formats={['qr_code']}`, `constraints={{ facingMode: 'environment' }}`, `sound={false}`, `allowMultiple={false}`, the torch and zoom controls when the device supports them (the library `components` option), and `paused` = true while a result is being handled or while the modal is not in `scanning`. After a detection the scanner pauses; when scanning resumes, the same value is ignored for 2 s. Dev verifies the prop names against the installed 2.6.0 typings. | Library; **[S4-A-22]** |
| R11.5 | **Camera errors** (from the library's `onError` / the `getUserMedia` `DOMException.name`): `NotAllowedError` / `PermissionDeniedError` / `SecurityError` → `camera-denied`; `NotFoundError` / `OverconstrainedError` / `DevicesNotFoundError` → `no-camera`; `NotReadableError` / `TrackStartError` / `AbortError` → `camera-busy` ("The camera is being used by another app"); `!window.isSecureContext` or `!navigator.mediaDevices?.getUserMedia` (checked before the scanner is mounted) → `insecure-context` ("The camera needs a secure (https) connection"); anything else → `camera-error` with Try again. | Dependency follow-up (secure context) |
| R11.6 | **Manual entry fallback:** in every state of the modal, a "Type the code instead" field accepts a voucher code with the same R11.1 validation and sends the same request as a scan (R11.13). It is the only path when the camera is unavailable. | **[S4-A-23]** |
| R11.7 | **Android camera permission:** the app must declare `<uses-permission android:name="android.permission.CAMERA" />` and `<uses-feature android:name="android.hardware.camera" android:required="false" />` in `android/app/src/main/AndroidManifest.xml`, followed by `npx cap sync android`. The Capacitor WebView asks for the runtime permission when `getUserMedia` is called. Denied → `camera-denied` with "Allow camera access in Settings → Apps → StrideRewards → Permissions → Camera". `required="false"` keeps the app installable on devices without a camera; those devices get `no-camera`. | **User requirement**; dependency follow-up |
| R11.8 | **WASM decoder:** keep the library default (CDN `fastly.jsdelivr.net`), per S4-Q-8. If the WASM fetch fails (offline, blocked), the scanner reports an error → `camera-error` with the copy "The scanner couldn't start. Check your connection or type the code instead." | S4-Q-8 |
| R11.9 | The scanner (the library + `barcode-detector` + `webrtc-adapter`) is loaded **lazily** when staff tap "Validate voucher". The camera stream is stopped whenever the modal closes or the app is hidden (`visibilitychange`), so the camera indicator turns off. | S4.0 bundle budget |
| R11.10 | **Schema: who validated, and the staff idempotency key** (DDL below). New nullable columns on `redemptions`: `used_by_user_id INT NULL` (FK `users(id) ON DELETE RESTRICT`; NULL = marked used by the owner in-app via E5, or not used yet) and `used_idempotency_key VARCHAR(128) NULL` (same format CHECK as the other keys). Table CHECK `redemptions_used_by_chk`: the two are both NULL or both set, and when set, `used_at` is set. Partial unique index `idx_redemptions_used_by_idempotency (used_by_user_id, used_idempotency_key) WHERE used_by_user_id IS NOT NULL`. Existing rows stay NULL (no backfill). `ON DELETE RESTRICT`, not `SET NULL`, because a `SET NULL` action would be an UPDATE that the guard trigger rejects (users cannot be deleted in practice anyway: `point_ledger` is RESTRICT). | User/coordinator decision; CLAUDE.md |
| R11.11 | **Guard trigger change.** `redemptions_guard_update()` must allow **only** the one-time transition of `used_at` (with `used_by_user_id` and `used_idempotency_key` set together, or both left NULL for the E5 owner path) from NULL to a value. Every other column change → `REDEMPTION_IMMUTABLE`; any update of a row whose `used_at` is already set, or an update that leaves `used_at` NULL → `REDEMPTION_USED_AT_ONCE` (the existing codes, so `07-immutability.test.ts` stays green). The pair and order rules are backed by `redemptions_used_by_chk`. | R5.6; this ticket |
| R11.12 | **How the client knows a user is staff:** already built. `GET /api/auth/me` (and login, register, `/profile`, `/onboarding`) returns `user.is_admin` (`USER_COLUMNS` in `src/server/users.ts`), and `src/client/components/types.ts` `User.is_admin` exists. **No server change.** `MainApp` passes `session.user.is_admin` to `WalletView` as `isStaff`. Non-admins never see the entry point (it is not rendered, not just disabled). The flag is a display hint only: the server re-checks on every request (R11.2). | R7.9; Sprint 3 Dev notes |
| R11.13 | **Idempotency (CLAUDE.md; same transport and replay pattern as redeem, R4.4/`readIdempotencyKey`):** the key is required (body `idempotency_key` or header `Idempotency-Key`; equal if both). It is scoped **per staff user** and stored on the validated row (`used_by_user_id`, `used_idempotency_key`). Same key + same (normalised) code → **200 replay**: the current voucher, `replayed: true`, header `Idempotent-Replayed: true`, no second update. Same key + a different code → **422 `IDEMPOTENCY_KEY_MISMATCH`**. **Failed attempts persist nothing and do not consume the key** (404/409/429/500, as in E4/E6), so a retry with the same key re-evaluates and gets the same 409 or 404, or the original 200 if the first attempt committed. Client: one new key per submitted code; it is reused for automatic network retries (3 attempts, back-off 800 ms × (n − 1), timeout 15 s) and for "Try again"; a new key for the next code. | CLAUDE.md; R4.4; `rewards.ts` redeem pattern |
| R11.14 | **Rate limit against code guessing:** per staff user, at most **10 `VOUCHER_NOT_FOUND` (404) results in any rolling 60 s**. Once 10 failures sit inside the window, every further non-replay request from that staff user gets **429 `RATE_LIMITED`** (with `retry_after_seconds` and a `Retry-After` header) **before any DB lookup**, until the oldest failure is older than 60 s. Only 404s count (400 format errors don't probe the code space; 409s prove the code exists, so they are not guessing). Successes don't reset the counter. Replays (fast path) are never limited. **Implementation: in-memory** in `staff.ts` (`Map<staffUserId, number[]>` of failure timestamps, pruned on every check; empty entries deleted). Test seam: `staffRateLimit = { maxFailures: 10, windowMs: 60_000, now: () => Date.now(), reset() }`. **Why in-memory:** (1) only SQL-granted admins can reach the endpoint, so the threat is a stolen admin session, not anonymous traffic; (2) at 10 failures/min a guesser gets ≤ 14 400 tries/day against ~4.7 × 10⁸ codes; (3) Render runs one `server` instance (`render.yaml`, plan starter), so a per-process counter is exact; (4) no schema or write load. **Limitation (accepted):** the counter resets on restart and is per instance; if the server is scaled out, move it to a DB table like `login_attempts`. | User/coordinator; **[S4-A-24]** |
| R11.15 | **What staff see (privacy):** the response voucher contains `id`, `redemption_code`, `voucher_code`, `item { id, title, image, fulfillment }`, `status`, `created_at`, `voucher_expires_at`, `used_at`, `owner { display_name }` and `validated_by { id, display_name } \| null` (`null` = the owner marked it used in the app). It has **no** owner email, user id, date of birth or shipping address (the address is not needed at the counter). `display_name` may be null; the client then shows "StrideRewards member". | Coordinator decision; data minimisation |
| R11.16 | **No change to other contracts:** `GET /api/rewards/wallet`, `/vouchers/:id` and `POST /vouchers/:id/use` responses are unchanged (they do not expose `used_by_user_id`). After staff validation, the owner's wallet shows the voucher as `Used` through the existing `voucher_status()` read path. The ETL (`dw`) is unaffected (it reads only `point_ledger` and `users`). | E5; E8 |

### API contract — **POST `/api/staff/vouchers/redeem`** (cookie `rr_session`, admin)
```http
POST /api/staff/vouchers/redeem
Content-Type: application/json
Idempotency-Key: 6f1c2e0a-9b7d-4f53-8a21-3c4d5e6f7a8b      (or body "idempotency_key"; equal if both)
```
```json
{ "voucher_code": "RUN-SOC-4821" }
```
**200 OK** (validated now):
```json
{ "voucher": {
    "id": 42, "redemption_code": "RDM-48213", "voucher_code": "RUN-SOC-4821",
    "item": { "id": 3, "title": "Running Socks", "image": "https://images.unsplash.com/photo-…", "fulfillment": "digital" },
    "status": "Used",
    "created_at": "2026-12-01T09:00:00.000Z",
    "voucher_expires_at": "2026-12-31T09:00:00.000Z",
    "used_at": "2026-12-07T15:04:05.123Z",
    "owner": { "display_name": "Demo Runner" },
    "validated_by": { "id": 7, "display_name": "Counter Staff" } },
  "replayed": false }
```
**200 OK (replay)**: the same shape with the current voucher (same `used_at`, same `validated_by`), `"replayed": true`, header `Idempotent-Replayed: true`.

| Status | code | When | Extra body fields | Side effects |
|---|---|---|---|---|
| 400 | `VALIDATION_ERROR` + `fields.voucher_code` | Missing, non-string, > 64 chars, or not `^RUN-[A-Z0-9]{3}-[0-9]{4}$` after trim + upper-case | – | none; not counted for the rate limit |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID` | As R4.4 (`readIdempotencyKey`) | – | none |
| 400 | `MALFORMED_JSON` | Global handler (as built) | – | none |
| 401 | `UNAUTHENTICATED` | No valid `rr_session` | – | none |
| 403 | `FORBIDDEN` "Only staff can validate vouchers." | Session valid, `is_admin = false` | – | none |
| 404 | `VOUCHER_NOT_FOUND` "No voucher with this code." | No `redemptions` row with this `voucher_code` | – | none; **counts** toward the rate limit |
| 409 | `ALREADY_USED` "This voucher has already been used." | Status `Used` (by anyone: staff or the owner in-app) | `"voucher"` (R11.15 shape, incl. the original `used_at` and `validated_by`) | none (rolled back) |
| 409 | `VOUCHER_EXPIRED` "This voucher has expired and can't be used." | Status `Expired` | `"voucher"` | none (rolled back) |
| 422 | `IDEMPOTENCY_KEY_MISMATCH` "This idempotency key was already used for a different voucher." | This staff user already used the key for another code | – | none |
| 429 | `RATE_LIMITED` "Too many unknown codes. Try again in N seconds." | R11.14 | `"retry_after_seconds"`: integer 1 … 60; header `Retry-After` | none; no DB lookup |
| 500 | `INTERNAL_ERROR` | Any unexpected error inside the transaction | – | rolled back; key not consumed |

### Exact server algorithm (`src/server/staff.ts → staffRouter`; `api.use('/staff', staffRouter)` in `app.ts`)
1. `requireSession` (401) → `requireAdminWith('Only staff can validate vouchers.')` (403), via `staffRouter.use(...)`.
2. `code = normaliseVoucherCode(body.voucher_code)` (new helper in `validation.ts`; R11.1) → 400 `fields.voucher_code`. `key = readIdempotencyKey(req, body)` (import from `rewards.ts`) → 400.
3. **Fast-path replay** (no transaction): `SELECT id, voucher_code FROM redemptions WHERE used_by_user_id = $staff AND used_idempotency_key = $key`. Found with the same code → 200 replay (load the voucher, step 12). Found with a different code → 422 `IDEMPOTENCY_KEY_MISMATCH`.
4. **Rate limit** (R11.14): if limited → 429 (no DB access).
5. `BEGIN` (READ COMMITTED).
6. `SELECT r.id, voucher_status(r.used_at, r.created_at + make_interval(days => ri.voucher_valid_days), now()) AS status FROM redemptions r JOIN reward_items ri ON ri.id = r.item_id WHERE r.voucher_code = $code FOR UPDATE OF r`.
7. **Re-check the key** (after the row lock, so a parallel same-key request that committed first is seen): repeat step 3's SELECT. Same code → `ROLLBACK`, 200 replay; different code → `ROLLBACK`, 422.
8. No row from step 6 → `ROLLBACK`, record a failure for this staff user, 404 `VOUCHER_NOT_FOUND`.
9. `status = 'Used'` → `ROLLBACK`, 409 `ALREADY_USED` + voucher. `status = 'Expired'` → `ROLLBACK`, 409 `VOUCHER_EXPIRED` + voucher.
10. `UPDATE redemptions SET used_at = now(), used_by_user_id = $staff, used_idempotency_key = $key WHERE id = $id AND used_at IS NULL`. `rowCount !== 1` → `ROLLBACK`, 409 `ALREADY_USED` + voucher. SQLSTATE 23505 on `idx_redemptions_used_by_idempotency` → `ROLLBACK`, then step 3's lookup (replay or 422).
11. Test seam `staffHooks.afterUpdate?.(client)`; then `COMMIT`.
12. Load the voucher with the staff SELECT (`VOUCHER_SELECT` columns without the address, `+ JOIN users o ON o.id = r.user_id` for `owner.display_name` `+ LEFT JOIN users v ON v.id = r.used_by_user_id` for `validated_by`), `WHERE r.id = $id`. Return 200 `{ voucher, replayed: false }`.
13. Any other error: `ROLLBACK`, release the client in `finally`, 500 `INTERNAL_ERROR` (log `[staff-validate] rolled back:` without the voucher owner's data).

Static rules: `staff.ts` contains no statement touching `point_ledger` and no `FOR UPDATE` on `users` or `reward_items`. The Sprint 1 ledger grep gate stays clean.

### DB changes (`src/server/schema.sql`; idempotent; exact names, QA checks them)
Place the new block right after `idx_redemptions_user`, and replace the body of `redemptions_guard_update()` in the existing E5 block:
```sql
-- ---------------------------------------------------------------- E11 (Sprint 4): staff voucher validation
-- R11.10: who validated + the staff idempotency key. Existing rows stay NULL (no backfill).
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS used_by_user_id INT NULL
  CONSTRAINT redemptions_used_by_user_id_fkey REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE redemptions ADD COLUMN IF NOT EXISTS used_idempotency_key VARCHAR(128) NULL
  CONSTRAINT redemptions_used_idem_fmt CHECK (used_idempotency_key IS NULL OR used_idempotency_key ~ '^[A-Za-z0-9_-]{1,128}$');
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'redemptions_used_by_chk' AND conrelid = 'redemptions'::regclass) THEN
    ALTER TABLE redemptions ADD CONSTRAINT redemptions_used_by_chk CHECK (
          (used_by_user_id IS NULL) = (used_idempotency_key IS NULL)
      AND (used_by_user_id IS NULL OR used_at IS NOT NULL));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_redemptions_used_by_idempotency
  ON redemptions (used_by_user_id, used_idempotency_key) WHERE used_by_user_id IS NOT NULL;
```
```sql
-- R5.6 + R11.11: redemptions is append-only except ONE NULL -> value transition of used_at
-- (optionally with used_by_user_id + used_idempotency_key in the same statement).
CREATE OR REPLACE FUNCTION redemptions_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'used_at' - 'used_by_user_id' - 'used_idempotency_key')
     IS DISTINCT FROM (to_jsonb(OLD) - 'used_at' - 'used_by_user_id' - 'used_idempotency_key') THEN
    RAISE EXCEPTION 'REDEMPTION_IMMUTABLE: only used_at, used_by_user_id and used_idempotency_key may be updated on redemptions'
      USING ERRCODE = 'P0001';
  END IF;
  IF OLD.used_at IS NOT NULL OR NEW.used_at IS NULL THEN
    RAISE EXCEPTION 'REDEMPTION_USED_AT_ONCE: used_at (and who validated) can be set once and never changed or cleared'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
```
- Because `redemptions_used_by_chk` requires `used_at` whenever `used_by_user_id` is set, and the trigger only lets a row change while `OLD.used_at IS NULL`, `used_by_user_id`/`used_idempotency_key` can only be set in the same statement that sets `used_at`, and never changed afterwards.
- The `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER` lines stay as they are. No change to `users`, `point_ledger`, `runs`, `reward_items`.

### UX notes (E11; presentational, `src/client/components/Wallet/`)
1. **Entry (staff only):** `WalletList` gets an optional prop `onValidateVoucher?: () => void`. When it is set (the container sets it only when `isStaff`, R11.12), show a "Validate voucher" button (QR icon + text) in the header card in **every** list status (loading, error, empty, ready), because a staff member's own wallet may be empty. When it is not set, nothing is rendered, so existing tests are unchanged.
2. **`StaffVoucherScannerModal`** (new, `components/Wallet/StaffVoucherScannerModal.tsx`; full-screen on mobile, a centred modal on desktop; reuses `shared/Modal`). Proposed props (UX may refine them, but keep the names stable once published):
   ```ts
   export type StaffScanPhase =
     | 'starting' | 'scanning'
     | 'submitting' | 'retrying'
     | 'success' | 'already-used' | 'expired' | 'not-found' | 'invalid-code'
     | 'rate-limited' | 'forbidden' | 'error'
     | 'camera-denied' | 'no-camera' | 'camera-busy' | 'insecure-context' | 'camera-error';
   export interface StaffVoucher {               // R11.15; add to components/types.ts
     id: number; redemption_code: string; voucher_code: string;
     item: { id: number; title: string; image: string | null; fulfillment: 'digital' | 'physical' };
     status: VoucherStatus; created_at: string; voucher_expires_at: string; used_at: string | null;
     owner: { display_name: string | null };
     validated_by: { id: number; display_name: string | null } | null;
   }
   export interface StaffVoucherScannerModalProps {
     open: boolean;
     phase: StaffScanPhase;
     platform: 'android' | 'web';
     scannerSlot: ReactNode;          // the lazy <Scanner>; rendered only in 'starting' | 'scanning'
     voucher: StaffVoucher | null;    // success / already-used / expired
     lastValue: string | null;        // plain text, truncated to 64 chars (invalid-code / not-found)
     retryAfterSeconds: number | null;// rate-limited
     retryAttempt: number; maxRetries: number;
     error: ApiError | null;          // 'error' phase (NETWORK_ERROR / INTERNAL_ERROR)
     manualCode: string;
     manualError: string | null;      // "Enter a code like RUN-ABC-1234."
     onManualCodeChange(v: string): void;
     onSubmitManualCode(): void;
     onScanNext(): void;              // from every result phase: back to 'scanning'
     onTryAgain(): void;              // 'error': resend with the SAME key
     onRetryCamera(): void;           // from the camera-* phases
     onClose(): void;
   }
   ```
3. **States and copy:**
   - `starting`: spinner, "Starting camera…". `scanning`: viewfinder with a square guide and the hint "Point the camera at the customer's voucher QR code".
   - `submitting` / `retrying`: locked, `aria-busy`, "Validating…" / "Connection problem, retrying (n of 3)…".
   - `success`: a large green check, **"Voucher validated"**, the reward title + image, the voucher code, "Customer: {owner.display_name ?? 'StrideRewards member'}", "Validated {time}". Button **Scan next**.
   - `already-used`: an amber warning, **"Already used"**, "Used on {used_at, local date + time}" and "by {validated_by.display_name}" or "by the customer in the app" when `validated_by` is null. **Scan next**. It must look clearly different from success: the customer must not get the reward twice.
   - `expired`: red, **"Expired"**, "Expired on {voucher_expires_at}". **Scan next**.
   - `not-found`: "No voucher with this code." + the code. `invalid-code`: "This QR code isn't a StrideRewards voucher." + the plain-text value (never a link). Both offer **Scan next**.
   - `rate-limited`: "Too many unknown codes. Try again in {n} s." (a countdown; Scan next is disabled until 0).
   - `forbidden`: "Your account doesn't have staff access." (Close only).
   - `error`: "Couldn't validate. Check the connection." **Try again** (same key) and Scan next.
   - The camera phases: `camera-denied` (Android: the Settings path from R11.7; web: "Allow camera access in your browser's site settings"), `no-camera`, `camera-busy` ("The camera is being used by another app"), `insecure-context` ("The camera needs a secure (https) connection"), `camera-error` (R11.8 copy) with **Retry camera**.
   - The manual "Type the code instead" field is visible in every phase except `submitting`/`retrying`/`forbidden`.
4. Accessibility: results are announced through an assertive live region (success, already-used, expired); colour is never the only signal (icon + heading text); the viewfinder has `aria-label="Camera preview"`; Close is keyboard-focusable and Escape closes the modal (blocked while submitting).
5. Not in UX scope: a staff dashboard, validation history, partner/store selection, scanning other barcode types, a preview-and-confirm step before marking used (the user asked for scan → mark used).

### Dev tasks (E11)
| # | Task | Files |
|---|---|---|
| D11.1 | **Android manifest (user requirement):** add `<uses-permission android:name="android.permission.CAMERA" />` and `<uses-feature android:name="android.hardware.camera" android:required="false" />` (exact block in [S4 cross-cutting](#s4-cross-cutting)), then run `npx cap sync android` (or `npm run cap:sync`). | `android/app/src/main/AndroidManifest.xml` |
| D11.2 | **Schema** (R11.10, R11.11): the E11 block and the new `redemptions_guard_update()` body, exactly as in "DB changes" above. | `src/server/schema.sql` |
| D11.3 | **Admin guard refactor** (R11.2): `requireAdminWith(message)` factory; `requireAdmin` keeps its current message and behaviour. | `src/server/admin.ts` |
| D11.4 | **Endpoint** (R11.1, R11.3, R11.13–R11.15, the algorithm above): new `src/server/staff.ts` exporting `staffRouter`, `staffHooks` (`afterUpdate?: (client) => Promise<void>`) and `staffRateLimit` (R11.14 seam); `normaliseVoucherCode(raw): string \| null` in `validation.ts` (server) and a client twin `parseVoucherCode` in `components/shared/validation.ts` (same rules); mount `api.use('/staff', staffRouter)` in `app.ts` before `notFoundHandler`. | `src/server/staff.ts` (new), `validation.ts`, `app.ts` |
| D11.5 | **Client** (after UX delivers): `src/client/views/StaffVoucherScanner.tsx` (default export, lazy-loaded): renders `<Scanner>` per R11.4 into `scannerSlot`, maps `onScan`/`onError` to R11.1/R11.5, stops the camera on close or when hidden (R11.9), and owns the key lifecycle and retries (R11.13) and the phase mapping (200 → `success`, 409 `ALREADY_USED` → `already-used`, 409 `VOUCHER_EXPIRED` → `expired`, 404 → `not-found`, 429 → `rate-limited`, 403 → `forbidden`, `NETWORK_ERROR`/500 → `error`). `WalletView` gets the prop `isStaff: boolean` and a `staffScannerOpen` state, and passes `onValidateVoucher` to `WalletList` only when `isStaff`. `App.tsx` passes `isStaff={session.user.is_admin}`. `StaffVoucher` type in `components/types.ts`. | `views/StaffVoucherScanner.tsx` (new), `views/WalletView.tsx`, `App.tsx`, `components/types.ts` |

### Acceptance criteria — E11, server (new `tests/integration/12-staff-vouchers.test.ts`; Sprint 1 harness; real PostgreSQL 16; no DB mocks)
Fixtures: admin A1 and admin A2 (`is_admin = true` via SQL), a normal onboarded runner R with vouchers redeemed through the API (Active, plus one back-dated so it is Expired, plus one marked used by R via E5), and a non-admin user N. `staffRateLimit.reset()` and the hooks are cleared in `afterEach`.
- **AC-11.15 (schema)** `ensureSchema()` twice succeeds. `redemptions.used_by_user_id` (int, nullable, FK `redemptions_used_by_user_id_fkey` → `users(id)` ON DELETE RESTRICT), `redemptions.used_idempotency_key` (varchar(128), nullable), `redemptions_used_idem_fmt`, `redemptions_used_by_chk` and `idx_redemptions_used_by_idempotency` (unique, partial) exist with these exact names. On a DB with existing redemptions (some used via E5), applying the schema leaves both new columns NULL and every other column byte-identical.
- **AC-11.16 (happy path)** A1 POSTs R's Active `voucher_code` with key K → 200, `replayed: false`, `voucher.status = 'Used'`, `used_at` set, `validated_by = { id: A1, display_name }`, `owner.display_name` = R's. The body contains **no** `email`, `user_id`, `date_of_birth` or `address` key at any depth. In the DB: `used_by_user_id = A1`, `used_idempotency_key = K`. R's `GET /api/rewards/wallet` shows the voucher as `Used` with the same `used_at`. `point_ledger` count and `SUM(delta)` are unchanged for R and A1, and `reward_items.stock` is unchanged. Lower-case input with spaces (`" run-xxx-1234 "`) is accepted and normalised.
- **AC-11.17 (idempotent replay)** The same key and code sent 3 more times → 200 with `replayed: true`, header `Idempotent-Replayed: true`, and identical `used_at` and `validated_by`; exactly one UPDATE happened (`used_at` unchanged). The same key with a different (Active) code → 422 `IDEMPOTENCY_KEY_MISMATCH`, and that second voucher stays Active. A2 using key K for the second code → 200 (keys are per staff user).
- **AC-11.18 (concurrency, different keys)** A1 and A2 scan the same Active code in parallel (separate connections, different keys), repeated ×5 on fresh vouchers → each time exactly **one 200** and **one 409 `ALREADY_USED`**; the 409's `voucher.used_at` and `validated_by` equal the winner's; the row has exactly the winner's `used_by_user_id`. Also 10 parallel requests from A1 and A2 with distinct keys → exactly one 200 and nine 409.
- **AC-11.19 (concurrency, same key)** 10 parallel requests from A1 with the **same** key and code → exactly one 200 with `replayed: false` and nine 200 with `replayed: true` (no 409, no 500).
- **AC-11.20 (state conflicts)** A voucher R marked used in-app (E5) → 409 `ALREADY_USED` with `validated_by: null` and the original `used_at`. The Expired voucher → 409 `VOUCHER_EXPIRED` with `voucher.status = 'Expired'`, and `used_at` stays NULL. In both cases the key is not consumed: the same key with an Active code afterwards → 200.
- **AC-11.21 (auth)** No cookie, an unknown cookie, or an expired session → 401. N → 403 `FORBIDDEN` with the exact message "Only staff can validate vouchers.", and the voucher is unchanged. The Sprint 3 image route still answers N with "Only admins can change reward images." (`09-reward-images` green).
- **AC-11.22 (validation)** `voucher_code` missing, `123`, `null`, `"RUN-SO-4821"`, `"RUN-SOC-482"`, `"RDM-12345"`, a 65-char string → 400 `fields.voucher_code`. No key → 400 `IDEMPOTENCY_KEY_REQUIRED`; `"bad key!"` → 400 `IDEMPOTENCY_KEY_INVALID`; header ≠ body key → 400 `IDEMPOTENCY_KEY_INVALID`. None of these count toward the rate limit.
- **AC-11.23 (not found + rate limit)** An unknown well-formed code → 404 `VOUCHER_NOT_FOUND`. A1 sends 10 unknown codes → ten 404s; the 11th request (even a valid Active code) → 429 `RATE_LIMITED` with a `Retry-After` header, `retry_after_seconds` in 1…60, and the voucher stays Active (no DB lookup: assert via the unchanged row). While A1 is limited: A2 is not limited; A1's replay of an earlier successful key still returns 200 replay. With `staffRateLimit.now` advanced by 60 s → A1 works again. 409 and 400 responses do not count (10 × 409 then a valid code → 200).
- **AC-11.24 (trigger)** Direct SQL on redemptions: `SET used_by_user_id = A1, used_idempotency_key = 'k'` on an unused row (`used_at` stays NULL) → `REDEMPTION_USED_AT_ONCE`. `SET used_by_user_id = A2` on a row validated by A1 → `REDEMPTION_USED_AT_ONCE`. `SET used_at = now(), used_by_user_id = A1` (no key) → violates `redemptions_used_by_chk`. `SET cost = 1` → `REDEMPTION_IMMUTABLE`. `SET used_at = now()` alone on an unused row → succeeds (the E5 path). The existing `07-immutability` tests pass unchanged.
- **AC-11.25 (rollback)** `staffHooks.afterUpdate` throws → 500 `INTERNAL_ERROR`; `used_at`, `used_by_user_id` and `used_idempotency_key` stay NULL; the hook cleared, the same key → 200 with `replayed: false`.
- **AC-11.26 (ledger untouched, static)** `grep -niE "point_ledger|for\s+update\s+of\s+(u|ri)\b|from\s+users[^;]*for\s+update" src/server/staff.ts` returns nothing. The Sprint 1 ledger grep gate over `src/ scripts/` stays clean. Around every request in this file, `COUNT(point_ledger)` and `SUM(delta)` are identical.

### Acceptance criteria — E11, client (jsdom; new `tests/components/StaffVoucherScanner.test.tsx`; `<Scanner>` replaced by a test double that can emit `onScan`/`onError`; `api` mocked)
- **AC-11.1 (parse)** `parseVoucherCode` (client) and `normaliseVoucherCode` (server): `"RUN-SOC-4821"` and `" run-soc-4821 \n"` → `"RUN-SOC-4821"`; `"RUN-SO-4821"`, `"RUN-SOC-482"`, `"https://evil.example/RUN-SOC-4821"`, `"RDM-12345"`, `""` and a 5 000-char string → `null`.
- **AC-11.2 (entry, staff only)** `WalletView` with `isStaff=false` renders no "Validate voucher" button in any list status. With `isStaff=true` the button is shown in loading, error, empty and ready states. `WalletList` without `onValidateVoucher` is unchanged (existing tests green).
- **AC-11.3 (submit)** A scanned valid code → exactly one `POST /api/staff/vouchers/redeem` with body `{ voucher_code: "<normalised>" }` and an `Idempotency-Key` header; the scanner is paused while submitting. No request for an invalid code.
- **AC-11.4 (success)** A 200 → `success` showing the item title, voucher code, owner display name ("StrideRewards member" when null) and time; Scan next → `scanning`; the next code uses a **new** key. A 200 with `replayed: true` shows the same success state.
- **AC-11.5 (retry, same key)** Two `NETWORK_ERROR`s then 200 → 3 POSTs with the same key and body. After 3 failures → `error`; Try again sends the same key again.
- **AC-11.6 (invalid)** A URL payload → `invalid-code`; the value is rendered as text (no `<a>`, no navigation, `window.open` not called); a value longer than 64 characters is truncated; no request.
- **AC-11.7 (conflicts)** 409 `ALREADY_USED` → `already-used` showing `used_at` and "by {validated_by.display_name}", or "by the customer in the app" when it is null. 409 `VOUCHER_EXPIRED` → `expired`. Both look different from `success` (a different heading text and icon).
- **AC-11.8 (camera errors)** Emitting `DOMException('…','NotAllowedError')` → `camera-denied` (the Android copy when `platform='android'`); `NotFoundError` → `no-camera`; `NotReadableError` → `camera-busy`; `isSecureContext=false` → `insecure-context`, and the scanner stub is **not** mounted; an unknown error → `camera-error`. Retry camera mounts the scanner again.
- **AC-11.9 (manual entry)** In `camera-denied`, typing `run-abc-1234` and submitting → the same POST as a scan; typing `abc` → `manualError` and no request.
- **AC-11.10 (debounce)** Two `onScan` events with the same value within 2 s → one POST.
- **AC-11.11 (camera released)** Closing the modal, or `visibilitychange` to hidden, unmounts the scanner stub (its cleanup is called).
- **AC-11.12 (manifest)** `AndroidManifest.xml` contains exactly `<uses-permission android:name="android.permission.CAMERA" />` and `<uses-feature android:name="android.hardware.camera" android:required="false" />`.
- **AC-11.13 (404 / 429 / 403)** 404 → `not-found` with the code; 429 → `rate-limited` with a countdown from `retry_after_seconds`, and Scan next disabled until 0; 403 → `forbidden` (Close only).
- **AC-11.14 (lazy)** The entry chunk does not contain `@yudiel/react-qr-scanner`, `barcode-detector` or `webrtc-adapter` code (a grep for `BarcodeDetector` and `zxing` in the entry chunk returns nothing).

### QA notes (E11)
- **Setup:** make a staff account with `UPDATE users SET is_admin = true WHERE lower(email) = '…';`, then log out and in again (or reload) so `/auth/me` returns `is_admin: true`. A normal account must not see "Validate voucher".
- **On-device (Android, required):** log in as staff; Validate voucher → the OS camera prompt; Allow → the viewfinder. Scan a runner's **Active** voucher QR shown on another phone or the web app → `success`; on the runner's device, the wallet now shows it as Used. Scan the same QR again → `already-used` "by {staff}". Scan a voucher the runner marked used in-app → `already-used` "by the customer in the app". Scan an expired voucher → `expired`. Scan a QR with a random URL → `invalid-code`, and no browser opens. Type 11 unknown codes → the 11th shows `rate-limited`. Airplane mode during a scan → `error`; back online → Try again → `success` (one validation in the DB: `SELECT used_by_user_id, used_at FROM redemptions WHERE voucher_code = …`). Deny the camera ("Don't allow") → `camera-denied` with the Settings copy; enable it in Settings → Retry works. Close the modal → the camera indicator (green dot) turns off. Try the torch toggle on a device with a flash.
- **Two-device race (manual):** two staff phones scan the same Active voucher at the same moment → one `success`, one `already-used`.
- **Browser:** Render HTTPS on Chrome Android (native BarcodeDetector) and desktop Chrome on Windows (WASM from jsDelivr; check in DevTools Network that `zxing_reader.wasm` loads once). A `http://<LAN-IP>` dev URL → `insecure-context`. Safari/iOS if available.
- Go offline in desktop Chrome before the first scan → the WASM fails to load → `camera-error` copy (R11.8); manual entry still works.

<a id="e11-edge-cases"></a>
### Edge cases (E11)
- **Two staff, same voucher, same instant:** the `FOR UPDATE OF r` row lock serialises them; the second sees `Used` → 409 (AC-11.18).
- **The runner presses "Mark as used" in the app while staff scan:** both paths lock the same row; whichever commits first wins; the other gets 409 `ALREADY_USED` (E5 path: `ALREADY_USED` with its voucher, as today).
- **Staff validates their own voucher** (an admin is also a runner): allowed; nothing is gained over E5 self-service.
- **The voucher expires between the scan and the commit:** `voucher_status(…, now())` is evaluated in the locked transaction, so the decision uses the transaction's `now()`; a voucher is either validated or `VOUCHER_EXPIRED`, never both.
- **Admin rights revoked mid-session:** the next request → 403 `forbidden`; the client entry stays visible until `/auth/me` is read again (a display-only flag; acceptable).
- **Server restart:** the rate-limit counters reset (accepted, R11.14).
- **Network drop after commit:** the client retries with the same key → 200 replay, never a misleading `already-used` (AC-11.19, AC-11.5).

### S4 E11 Definition of Done
- [ ] AC-11.1 – AC-11.26 pass (server tests on real PostgreSQL 16, stable across 3 runs; client tests in jsdom); the on-device checks are recorded.
- [ ] `schema.sql` applies idempotently with the exact names; `07-immutability` and `09-reward-images` stay green unchanged.
- [ ] `point_ledger` untouched (AC-11.26); grep gates clean.
- [ ] Manifest camera entries present; `npx cap sync android` done; existing Wallet tests green.

---

<a id="s4-cross-cutting"></a>
## S4 Cross-cutting: Android, HTTPS, dependencies

### Android manifest (`android/app/src/main/AndroidManifest.xml`): required changes
Replace the current permissions block (which has only `INTERNET`) with:
```xml
    <!-- Permissions -->
    <uses-permission android:name="android.permission.INTERNET" />

    <!-- Sprint 4 E9: live GPS run tracking (foreground only). Never add ACCESS_BACKGROUND_LOCATION. -->
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-feature android:name="android.hardware.location.gps" android:required="false" />

    <!-- Sprint 4 E11: Wallet QR scanner (camera via WebView getUserMedia). -->
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
```
- Both `ACCESS_COARSE_LOCATION` and `ACCESS_FINE_LOCATION` are required (Android 12+ offers "Approximate" vs "Precise"; R9.17 handles approximate-only).
- `required="false"` on both features keeps the app installable on devices without GPS or a camera (they see `unsupported`/`location-off` or `no-camera`).
- After editing, run **`npx cap sync android`** (or `npm run cap:sync`, which runs `build:mobile` first). `cap sync` does not edit the manifest; the manifest edits are made and committed by hand.
- Then rebuild and install (`npm run cap:run` or Android Studio) and test on a real device. The emulator's camera and GPS are only good enough for smoke tests.

### HTTPS / secure-context requirements
| Environment | Geolocation | Camera | Notes |
|---|---|---|---|
| Android app (Capacitor, origin `https://localhost`) | Native plugin | WebView `getUserMedia` | Secure context. `cleartext: false`: every tile and image URL must be `https://`. |
| Render web (`https://…onrender.com`) | Browser Geolocation API | `getUserMedia` | Secure context; browser permission prompts. |
| `npm run dev` on `http://localhost:5173` (desktop) | Works (localhost counts as secure) | Works | Desktop accuracy is poor (Wi-Fi based). |
| Phone → `http://<LAN-IP>:5173` | **Blocked** | **Blocked** | Not a secure context → `unsupported` / `insecure-context`. Test on a device with the Capacitor build or Render. |

### Dependencies
| Package | Action | Notes |
|---|---|---|
| `@capacitor/geolocation` | **Add** (D9.1): version `^9`, matching `@capacitor/core@9.1.0`; no force flags | then `npx cap sync android` |
| `react-leaflet@4.2.1`, `leaflet@1.9.4`, `@types/leaflet` | Already installed ([dependency setup](#sprint-4--dependency-setup-dev)) | lazy-loaded; CSS + icon fix (D9.6) |
| `@yudiel/react-qr-scanner@2.6.0` | Already installed | lazy-loaded; WASM from the CDN (S4-Q-8) |
| Anything else (`@capacitor/app`, keep-awake, background geolocation, a native settings opener) | **Not added** in Sprint 4 | needs PO approval (S4-Q-7) |

### Privacy and policy notes
- GPS coordinates stay on the device, in memory only. The server receives only distance, duration and start time (R9.2). Nothing with coordinates is written to `localStorage` (AC-9.19).
- Map tile requests send tile coordinates (an approximate area) and the IP address to the OSM tile servers (S4-Q-3). OSM tile usage policy: attribution required, no bulk download or prefetch, light use only.
- Unsplash images are hotlinked (S4-Q-4); attribution is not required.
- The camera stream is processed on the device only; no image or frame is uploaded. Only the decoded `voucher_code` is sent (E11).
- Staff see only the reward, the voucher's codes and dates, and the runner's `display_name` (R11.15). They never see the runner's email, date of birth or shipping address.

---

### Out of scope for Sprint 4
- Background location tracking (a background-geolocation plugin, an Android foreground service, `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE_LOCATION`), pause/resume, auto-pause, recovering an in-progress run after the app is killed, audio cues.
- Sending or storing GPS tracks on the server, GPX export, server-side GPS-jump verification (S4-Q-6), run history and route replay, offline map caching, a commercial tile provider (S4-Q-3).
- Self-hosting the zxing WASM (S4-Q-8); scanning anything other than voucher QR codes; option A (a runner finding their own voucher by scanning; dropped per S4-Q-1).
- For E11: a separate staff/partner role or partner table, partner scoping (which store may validate which reward), a validation history screen, a preview-and-confirm step before marking used, a DB-backed or distributed rate limiter, and showing "validated by" in the runner's wallet.
- Copying the Unsplash photos into object storage (S4-Q-4); the admin `RewardImageUpload` UI (Sprint 3 carry-over); replacing the placeholder catalog (Q-28); a photographer credit in the UI (S4-Q-2).
- The iOS platform; any new runtime dependency other than `@capacitor/geolocation`.

### S4 Definition of Done (sprint)
- [ ] The E9, E10 and E11 DoD lists above are all checked.
- [ ] `npm run lint`, `npm test` and `npm run build` pass; `npm run test:integration` passes (the 128 existing tests + the E10 and E11 tests), stable across 3 runs.
- [ ] Android: manifest updated (location + camera), `npx cap sync android` done, debug APK installed on a real device, on-device checks recorded by QA.
- [ ] Server changes limited to those listed in S4.0 (`seed.ts`; E11: `schema.sql`, `staff.ts`, `admin.ts` guard refactor, `app.ts` mount, `validation.ts`); the Sprint 1–3 grep gates (ledger, runs, ETL read-only, secrets) are still clean.
- [x] Open questions S4-Q-1 … S4-Q-8 answered by the user/PO (2026-12-07) and recorded in the S4 open-questions table.

Decisions and assumptions: **S4-A-1** *(superseded)*: E11 is staff validation (option B, user/PO decision 2026-12-07), not "open your own voucher"; **S4-A-2** photo credit in seed comments only, not in the UI (answered); **S4-A-3** OSM tiles (answered); **S4-A-4** hotlink Unsplash (answered); **S4-A-5** keep the placeholder titles (answered); **S4-A-6** no track sent to the server (answered); **S4-A-7** Wake Lock API (answered); **S4-A-8** zxing WASM from the CDN (answered); **S4-A-9** foreground-only tracking; **S4-A-10** wall-clock duration, no pause, 24 h cap; **S4-A-11** haversine with R = 6 371 008.8 m; **S4-A-12** filters (25 m accuracy, 5 m jitter, 12 m/s jump, 25 km/h gap cap, 15 s stale, re-anchor after 5); **S4-A-13** start gating (first good fix or 30 s) and the quality bands; **S4-A-14** runs under 100 m are not sent; **S4-A-15** history-based back guard; **S4-A-16** the pending run in `localStorage`, per user, payload only; **S4-A-17** precise location required; **S4-A-18** web fallback behaviour; **S4-A-19** Unsplash URL format assertion; **S4-A-20** backfill only where `image_url` and `image` are both NULL; **S4-A-21** strict voucher-code parsing, scanned content never opened; **S4-A-22** scanner settings; **S4-A-23** manual code entry fallback; **S4-A-24** in-memory per-staff rate limit (10 unknown codes per rolling 60 s), justified in R11.14.

---
*Sprint 4 spec by BA, 2026-12-07. User/PO answers recorded and E11 specified again as option B (staff validation) the same day. Status: **READY FOR DEV**. Dev follows the [Dev start order](#s4-dev-start-order) (backend + native first). UX in parallel: E9 `LiveRunScreen`/`LiveRunMap`, E11 `StaffVoucherScannerModal` + `WalletList onValidateVoucher`. Then Dev UI wiring, then QA.*

<a id="s4-dev-notes"></a>
### S4 Dev notes (2026-12-07): backend + seed + native (start-order steps 1–3)
**Status: READY FOR QA for these three parts. UI wiring (step 4) is OUTSTANDING and waits for UX.** Nothing was committed or pushed.

#### Files
- `src/server/schema.sql`: the E11 block after `idx_redemptions_user`, copied verbatim from "DB changes" (`used_by_user_id` + `redemptions_used_by_user_id_fkey` ON DELETE RESTRICT, `used_idempotency_key` + `redemptions_used_idem_fmt`, guarded `redemptions_used_by_chk`, partial unique `idx_redemptions_used_by_idempotency`). The `redemptions_guard_update()` body is replaced exactly as specified (R11.11). The trigger DDL is unchanged and the header comment now says Sprint 4.
- `src/server/admin.ts`: `requireAdminWith(message)` factory; `export const requireAdmin = requireAdminWith('Only admins can change reward images.')` (behaviour and message unchanged).
- `src/server/staff.ts` (new): `staffRouter`, `staffHooks.afterUpdate`, `staffRateLimit { maxFailures, windowMs, now, reset() }`, type `StaffVoucher`.
- `src/server/validation.ts`: `normaliseVoucherCode`, `VOUCHER_CODE_RE`, `VOUCHER_CODE_FIELD_ERROR`.
- `src/server/app.ts`: `api.use('/staff', staffRouter)` before `notFoundHandler`.
- `src/client/components/shared/validation.ts`: the client twin `parseVoucherCode` (D11.4; pure helper, appended at the end of the file; nothing uses it yet).
- `src/server/seed.ts`: E10 (below). `README.md`: R10.5 runbook paragraph under "Notes".
- `package.json`/lockfile: `@capacitor/geolocation ^9.0.0`. `android/app/src/main/AndroidManifest.xml`: the cross-cutting block verbatim. `android/capacitor.settings.gradle` and `android/app/capacitor.build.gradle` were regenerated by `cap sync`.

#### E11 endpoint as built (differences from the spec, all minor)
The algorithm follows steps 1–13 in order: code check, then key check, then the fast-path replay, then the rate limit (before any voucher lookup), then one READ COMMITTED transaction with `FOR UPDATE OF r`, the key re-check after the lock, `voucher_status()`, the UPDATE, `staffHooks.afterUpdate`, and COMMIT. The only lock taken is the single `redemptions` row.
1. **400 `VALIDATION_ERROR` top-level `error`** = "Enter a code like RUN-ABC-1234." (the spec defines only `fields.voucher_code`, which has the same text).
2. **500 code is `INTERNAL_ERROR`** as specified. Note that redeem uses `ROLLED_BACK`, so the two endpoints differ. The log line is `[staff-validate] rolled back: <sqlstate> <message>` (no pg `detail`, so no row values).
3. **`Retry-After`** = the seconds until the failure that keeps the user at the limit leaves the window, clamped to 1…60. With exactly 10 failures that is the oldest one, as specified. If parallel 404s push the count above 10, it is the 10th-newest.
4. **Same key + two different codes in parallel** (step 10, SQLSTATE 23505): the loser rolls back and re-runs the key lookup → 422 (or 200 replay for the same code). Smoke-tested.
5. The voucher object is exactly R11.15. It has **no `cost`**, because cost is not in the R11.15 list. Wallet/E5 responses are unchanged (R11.16).
6. The rate-limit map is module-level, so it is shared by everything in one process. Suites must call `staffRateLimit.reset()` in `afterEach`, as the AC fixtures already say.

#### E10 photos (S4-Q-2 credits are in `seed.ts` comments; S4-Q-4 hotlinked; S4-Q-5 titles unchanged)
How the photos were found: unsplash.com pages and its search API sit behind a bot challenge, which was **not** bypassed. Candidate IDs came from Wikimedia Commons (Unsplash imports) and from Wayback Machine snapshots of unsplash.com search pages. Only entries whose schema.org licence is `https://unsplash.com/license` were kept; Unsplash+/`plus.unsplash.com`/Getty entries were excluded. Each chosen ID was then confirmed three ways: (a) `https://unsplash.com/photos/<page-id>/download` 302-redirects to the same `images.unsplash.com/photo-…` ID, with the photographer's slug in the `dl=` filename; (b) `curl -sI -L` on the exact seeded URL returned **200 `image/jpeg`**; (c) the photo was viewed and matched against the "Photo should show" table. All 11 URLs are `https://images.unsplash.com/<id>?w=800&q=80&auto=format&fit=crop`:

| slug | photo id | Photographer (Unsplash page) | HTTP | Note |
|---|---|---|---|---|
| `energy-gel-pack` | **NULL** | – | – | No real Unsplash photo of energy gels/sachets could be found or verified; left NULL (placeholder shown) as the user allowed. |
| `insulated-water-bottle` | `photo-1506353219544-65860ffc5f41` | Martin Sanchez (`igSCxtyORzY`) | 200 image/jpeg | Orange steel bottle on moss, outdoors. |
| `running-socks` | `photo-1730447153639-f559d50a91ec` | Anna Evans (`90kNrvWerXs`) | 200 image/jpeg | Grey socks next to white sneakers. |
| `reflective-armband` | `photo-1480179087180-d9f0ec044897` | Filip Mroz (`XCkRGOX2VgM`) | 200 image/jpeg | **Partial match:** a runner wearing an armband, but in daylight and not reflective. No night/reflective-gear photo was found. |
| `5k-race-entry` | `photo-1613936360976-8f35cf0e5461` | Miguel A Amutio (`QDv-uBc-poY`) | 200 image/jpeg | Road-race runners with numbered bibs (no brand). |
| `sports-massage-discount` | `photo-1649751361457-01d3a696c7e6` | yury kirillov (`pbUWW-CBoqY`) | 200 image/jpeg | Physio treating a leg; the therapist's face is visible (not the main subject). |
| `running-cap` | `photo-1588850561407-ed78c282e89b` | Mediamodifier (`t8HiP3e5abg`) | 200 image/jpeg | Plain white cap on its own. |
| `coffee-voucher` | `photo-1543233604-3baca4d35513` | Yoshiko Evanka (`6rvanRNA2Jc`) | 200 image/jpeg | Latte on a café window ledge; a book title is legible (not a brand). |
| `gym-day-pass` | `photo-1571902943202-507ec2618e8f` | Risen Wang (`20jX9b35r_M`) | 200 image/jpeg | Gym interior with treadmills (black and white). |
| `running-shoe-discount` | `photo-1562183241-b937e95585b6` | Martin Katler (`Y4fKN-RlMV4`) | 200 image/jpeg | Grey running shoes, no dominant logo. |
| `half-marathon-entry` | `photo-1452626038306-9aae5e071dd3` | Mārtiņš Zemlickis (`NPFu4GfFZ7E`) | 200 image/jpeg | City road race crowd. |
| `vip-trail-race-pass` | `photo-1702449414685-1ed9316b7253` | Markus Spiske (`eRINBXKOqIA`) | 200 image/jpeg | Trail runner in a forest. |

`seed.ts` changes:
- `SeedItem.image_url: string | null`. **Deviation from D10.2** ("required for all 12"), because of the NULL energy-gel item.
- `assertCatalogImages(items)` enforces R10.2 on every non-null URL (https Unsplash CDN, exactly w/q/auto/fit plus optional `h`/`crop`, ≤ 512 chars, no duplicates, no repeated parameter) and skips null. It runs before any DB access.
- `seedCatalog(db = getPool(), items = PLACEHOLDER_CATALOG)` returns `{ inserted, imagesSet, imagesUnchanged }`. The INSERT writes `image_url` with `image` NULL. The R10.3 backfill is one autocommit `UPDATE … WHERE slug = $1 AND image_url IS NULL AND image IS NULL` per item that has a URL and existed before this run.
- R10.4 log: `[seed] images: X set on existing rows, Y left unchanged (already had an image)`. Y counts only pre-existing rows that already had an image (rows inserted in this run and the NULL-photo item are not counted).
- `main()` runs only when the file is the entry point. The comparison is path-based: `realpath`, case-insensitive on Windows, and works for both `tsx src/server/seed.ts` and `node dist/server/seed.js`. **`loadEnv()` moved inside `main()`**, so importing the module has no side effects.

#### Native
- `npm view @capacitor/geolocation@^9` → **9.0.0**, peer `@capacitor/core >=9.0.0`. `npm install @capacitor/geolocation@^9` with no force flags. `npm ls`: `@capacitor/geolocation@9.0.0` with `@capacitor/core@9.1.0` deduped. Its only new transitive dependency is `@capacitor/synapse@1.0.4`.
- Manifest: the old `INTERNET`-only block was replaced by the exact cross-cutting block (COARSE + FINE location, `android.hardware.location.gps` required=false, CAMERA, `android.hardware.camera` required=false). There is no `ACCESS_BACKGROUND_LOCATION` and no `FOREGROUND_SERVICE`.
- `npm run cap:sync`: `build:mobile` ok, then "Found 1 Capacitor plugin for android: @capacitor/geolocation@9.0.0". `capacitor.settings.gradle` includes `:capacitor-geolocation` and `app/capacitor.build.gradle` has `implementation project(':capacitor-geolocation')`. No Gradle build was run (no JDK/Android SDK on this machine).
- Facts for the E9 UI work, read from the installed 9.0.0 sources:
  - Web `requestPermissions()` throws `unimplemented('Not implemented on web.')`, which confirms R9.18.
  - Android error codes (R9.19): `OS-PLUG-GLOC-0007` "Location services are not enabled." (location off); `OS-PLUG-GLOC-0017` "…both Network and Location turned off."; `OS-PLUG-GLOC-0003` "Location permission request was denied."; `OS-PLUG-GLOC-0010` timeout.
  - `PositionOptions` has `enableHighAccuracy`, `timeout`, `maximumAge` (D9.3 names are valid), plus `minimumUpdateInterval` and `enableLocationFallback`.

#### Checks
- `npm run typecheck`: pass (3 tsconfigs). `npm test`: **54/54** (2 files). `npm run build:client`: pass. The entry chunk is **560.70 kB** (gzip 146.04 kB), the same as before Sprint 4 because nothing imports the plugin yet. Use it as the AC-9.20 baseline.
- `npm run test:integration`: **128/128, three runs in a row**, including `07-immutability`, `09-reward-images` and the ledger grep gate. Environment: `rr-qa-pg`/`rr-dev-pg` were stopped and were not touched. A throwaway `postgres:16` container (PostgreSQL 16.15, `--rm`, `127.0.0.1:55434/rr_test`) was used through `TEST_DATABASE_URL` and removed afterwards.
- Dev smoke scripts (scratch files, not committed, same harness and DB):
  - Staff endpoint, **70/70**: schema names, `ensureSchema` twice, the happy path with lower-case input and no PII keys, ×3 replay with header, the 422 mismatch, per-staff keys, 401/403 (exact copy; the image route copy is unchanged), all AC-11.22 400 cases, 5× A1-vs-A2 races (one 200 + one 409 carrying the winner's `used_at`/`validated_by`), 10 parallel distinct keys (1×200, 9×409), 3× 10 parallel same key (1 fresh + 9 replays), same key + two codes in parallel (200 + 422), E5-used → 409 with `validated_by: null`, expired → 409 with the key not consumed, the rate limit (409s don't count; 10×404 then 429 with `Retry-After`; the other admin is not limited; replay still works; `now + 60 s` works again), the AC-11.24 trigger cases, the `afterUpdate` rollback then the same key → 200, and `point_ledger` count/SUM plus stock unchanged.
  - Seed, **11/11**: AC-10.2 – AC-10.5 and AC-10.7. `npm run seed` run twice works and prints the new images line.
  - The AC-11.26 grep on `staff.ts` returns nothing.
- `npm audit`: **7 (3 moderate, 2 high, 2 critical)**, the same as the baseline. Nothing new from geolocation/synapse.

#### For QA / BA / UX
1. **AC-10.1 needs adjusting:** 11 URLs + 1 NULL (`energy-gel-pack`). "12 distinct URLs" and "every image_url passes" should read "every non-null image_url". To add a gel photo later, edit the one catalog entry; the backfill picks it up on the next seed.
2. The new suites `11-seed-images` and `12-staff-vouchers` and the client test files are QA's; Dev added only the hooks (`staffHooks`, `staffRateLimit`, exported `seedCatalog`/`assertCatalogImages`/`PLACEHOLDER_CATALOG`). The "expired session → 401" case in AC-11.21 was not smoke-tested by Dev (no cookie and an unknown cookie were).
3. Stale spec text that contradicts S4-Q-1 = B: "Out of scope for Sprint 4" still lists "partner/staff voucher validation (E11 alternative B)", and the heading "E11 alternative B … NOT in scope unless the user chooses it" is still there. BA to tidy up.
4. UX: please check cropping in the `h-40` card for the reflective-armband (portrait runner), coffee (portrait) and socks (portrait) photos, and say whether the armband photo is acceptable or should be swapped. Swapping is a data-only change in `seed.ts`, plus the R10.5 scoped SQL on deployed DBs.
5. Production rollout of the photos is still the R10.5 runbook step (`npm run seed -- --no-demo` in the Render Shell). It has not been run on any deployed DB.
6. The UI wiring (start-order step 4: `geo.ts`, `liveRunTrack.ts`, `runSubmit.ts`, `pendingRun.ts`, `LiveRunContainer`, `StaffVoucherScanner`, the `WalletView`/`App.tsx` props) is **not started**.

<a id="s4-ux-notes"></a>
### S4 UX notes (2026-12-07): E9 + E11 presentational components
**Status: DONE → next: Dev UI wiring pass** (start-order step 4). Props and callbacks only: no fetch, no geolocation, no camera, no timers (except the existing `useCountdown` display tick for the 429 countdown), no Leaflet in anything the main bundle imports. Nothing under `src/server`, `src/client/views`, `App.tsx` or `api.ts` was touched. Nothing was committed. UX could not run commands: the caller runs typecheck, tests and build.

#### Files
| File | Status | What |
|---|---|---|
| `src/client/components/LiveRun/LiveRunScreen.tsx` | new | `LiveRunScreen` (full-screen overlay, every `LiveRunPhase`), plus `GpsQualityChip`, `LiveRunMapFallback` (Suspense fallback, no Leaflet), `LIVE_RUN_COPY`, `getLiveRunErrorView()` |
| `src/client/components/LiveRun/LiveRunMap.tsx` | new | `LiveRunMap` (named + **default** export, for `React.lazy`). **Imports Leaflet**: `leaflet/dist/leaflet.css`, the Vite default-icon fix, react-leaflet. Never import it statically. |
| `src/client/components/Wallet/StaffVoucherScannerModal.tsx` | new | `StaffVoucherScannerModal` (every `StaffScanPhase`), `STAFF_SCAN_COPY`, `displayScannedValue()` |
| `src/client/components/Wallet/WalletList.tsx` | changed | optional `onValidateVoucher` |
| `src/client/components/Dashboard/WeeklyGoalProgress.tsx`, `ProfileHeader.tsx` | changed | optional `onStartLiveRun` |
| `src/client/components/shared/AppShell.tsx` | changed | optional `onStartLiveRun` |
| `src/client/components/Runs/RunLogForm.tsx` (→ `LogRunModal` passes it through) | changed | optional `onSwitchToLiveRun` |
| `src/client/components/types.ts` | changed | `LiveRunPhase`, `GpsQuality`, `AppPlatform`, `LatLngTuple`, `LiveRunPosition`, `PendingRunSummary`, `StaffScanPhase`, `StaffVoucher`, `StaffValidateResult`, `StaffValidateErrorCode`, `StaffValidateError` |
| `src/client/components/constants.ts` | changed | `MAP_TILES` (D9.6: `url` https OSM, `attribution`, `maxZoom: 19`), `LIVE_RUN` (zooms, world centre, polyline thinning) |
| `src/client/components/shared/format.ts` | changed | `formatClock(s)` → `h:mm:ss`; `formatLiveKm(m)` → floored km with 2 decimals |
| `src/client/components/index.ts` | changed | exports the above; **only `type LiveRunMapProps`** from `LiveRunMap` (erased at build time, so Leaflet stays out of the entry chunk) |

Every existing prop and default is unchanged; all new props are optional, and when they are omitted the existing DOM renders exactly as before (`WalletList`, `WeeklyGoalProgress`, `RunLogForm`). In `AppShell` the new button is a sibling that only renders when the prop is set.

#### Entry points (placement decided per E9 UX note 1 / E11 UX note 1)
| Component | New prop | Renders |
|---|---|---|
| `WeeklyGoalProgress` (via `ProfileHeader`) | `onStartLiveRun?: () => void` | Primary **"Start GPS run"** (pin icon) in the goal-card header. When `onLogRun` is also set, "Log a run" becomes the secondary button next to it (both `md`, 44 px). Without the new prop: unchanged (`sm` primary "Log a run"). |
| `ProfileHeader` | `onStartLiveRun?` | Passes it to `WeeklyGoalProgress`. |
| `AppShell` | `onStartLiveRun?` | Desktop sidebar: "Start GPS run" (glass button) right under the volt "Log a run". Mobile header: a compact dark **"GPS"** button (`aria-label="Start GPS run"`) after "Log run". |
| `RunLogForm` / `LogRunModal` | `onSwitchToLiveRun?: () => void` | Secondary link-button **"Track with GPS instead"** under the form actions, in the form view only (idle/error), hidden while submitting/retrying. Container: close the modal, open the live run (D9.7). |
| `WalletList` | `onValidateVoucher?: () => void` | **"Validate voucher"** (QR icon, primary, 44 px) in the header card, in **every** status (loading / error / empty / ready); the status filters sit under it when present. Pass only when `isStaff` (R11.12). |

#### `LiveRunScreen` props (names as in E9 UX note 2; refinements marked)
| Prop | Type | Notes |
|---|---|---|
| `phase` | `LiveRunPhase` | Exactly the spec's union. |
| `platform` | `'android' \| 'web'` (`AppPlatform`) | Picks the Settings copy; `web` adds the "works best in the Android app" line. |
| `elapsedSeconds` | `number` | Container ticks it each 1 s. Keep it **frozen** after Finish (shown in too-short / submitting / error). |
| `distanceM` | `number` | Floored metres. Displayed with `formatLiveKm` (2 decimals, floored, never rounded up). Frozen after Finish. |
| `pointsPreview` | `number` | `runPointsFor(distanceM)`. |
| `paceSecondsPerKm` | `number \| null` | `null` under 100 m → "–:––". |
| `gpsQuality` | `GpsQuality` | Chip: text + 3 bars + optional "±N m". |
| `accuracyM` | `number \| null` | |
| `startEnabled` | `boolean` | R9.10. The screen **also** disables Start while `pendingRun` is set (R9.15). |
| `weakSignalHint` | `boolean` | Shown above Start in acquiring/ready. |
| `gapNotice` | `{ minutes } \| null` (**optional**) | R9.20 banner while running. |
| `pendingRun` | `PendingRunSummary \| null` (**optional**) | `{ startedAt, distanceKm }`; banner in every pre-run phase. |
| `retryAttempt`, `maxRetries` | `number` (**optional**) | "attempt n of 3". |
| `error` | `RunLogError \| null` (**optional**) | Read in `error`. |
| `result` | `RunLogResult \| null` (**optional**) | Read in `success`; a 200 replay looks identical. |
| `mapSlot` | `ReactNode` | The lazy `LiveRunMap` inside `<Suspense fallback={<LiveRunMapFallback />}>`. Rendered only in acquiring / ready / running / confirm-*. |
| `onRequestPermission`, `onRetryPermission`, `onOpenManualLog`, `onStart`, `onFinish`, `onConfirmFinish`, `onKeepRunning`, `onClose`, `onConfirmDiscard`, `onTryAgain`, `onDiscardPending`, `onSavePending`, `onDismissGapNotice`, `onDone` | `() => void` | Required, as in the spec. See the table below for where each fires. |
| `onCompleteOnboarding` | `() => void` (optional) | ONBOARDING_INCOMPLETE → "Complete setup". |
| `onStartAnother` | `() => void` (optional, **added**) | Success → "Start another run" (AC-9.14 mentions "Start another"). New key for the next run. |

The data props the spec lists as `X | null` are optional (`?: X | null`) so tests don't have to pass every null. Passing them explicitly, as in the spec, still type-checks.

#### `LiveRunScreen` state → render
Layout: a fixed full-screen `role="dialog"` (`aria-modal`, labelled by the header title "GPS run"). It has a dark header with X (`aria-label="Close GPS run"`, 44 px, hidden while busy) and safe-area padding top and bottom. **Map phases** (acquiring, ready, running, confirm-*) show the map (`flex-1`, min 35 dvh, `isolate` so Leaflet's z-indexes stay inside) above a white stats panel. All other phases show a centred state card (max-w-md).

| Phase | Render | Buttons → callback |
|---|---|---|
| `checking` | Spinner, **"Checking location access…"**, "This only takes a moment." | X → `onClose` |
| `explain-permission` | **"Allow location to track your run"** + 3 bullets: "We use your location to measure your distance while you run." / "Only while the app is open. Tracking pauses if you lock the phone or switch apps." / "Your route stays on your phone. We only save distance, time and start time." | **Allow location** → `onRequestPermission`; Log manually instead → `onOpenManualLog` |
| `permission-denied` | **"Location access is blocked"** (`role="alert"`). Android: "To track runs, open **Settings → Apps → StrideRewards → Permissions → Location**, choose **"Allow only while using the app"** and turn on **"Use precise location"**. Then come back and tap Try again." Web: "Your browser blocked location for this site. Allow location in the browser's site settings (the icon next to the address bar), then tap Try again." | **Try again** → `onRetryPermission`; Log manually instead → `onOpenManualLog` |
| `approximate-only` | **"Precise location needed"**: "You shared your approximate location only. It isn't accurate enough to measure a run." + Android: "Open Settings → Apps → StrideRewards → Permissions → Location, keep "Allow only while using the app" and turn on "Use precise location". Then tap Try again." / Web: "Allow precise location for this site in your browser settings, then tap Try again." | same as above |
| `location-off` | **"Location is turned off"**: "Location is turned off. Turn on Location in your phone's quick settings, then tap Try again." (R9.19 verbatim) | same as above |
| `unsupported` | **"GPS tracking isn't available here"**: "GPS tracking needs a secure (https) connection and location support. Use Log a run instead." (R9.18 verbatim) | **Log a run instead** → `onOpenManualLog` |
| `acquiring` | Map (its own "Finding GPS…" pill until the first fix) + panel heading **"Finding GPS…"**, GPS chip, stats at 0, pending banner, weak hint (if set), the R9.1 guidance box, Start **disabled** + "Start unlocks when GPS finds you (or after 30 seconds)." | Start (disabled); Log a run manually instead → `onOpenManualLog` |
| `ready` | Heading **"Ready to run"**; R9.1 guidance **above Start**: "Keep StrideRewards open and your screen on while you run. Tracking pauses if you lock the phone or switch apps."; weak hint "Weak GPS signal: you can start, but distance may be under-counted until the signal improves" when `weakSignalHint`; pending banner (Start disabled + "Save or discard your unsaved run first.") | **Start run** (green, 56 px) → `onStart`; Log a run manually instead → `onOpenManualLog` |
| `running` | Heading **"Running"**, GPS chip; Time `h:mm:ss` (5xl mono, tabular, `aria-live="off"`); Distance `x.xx km`, Avg pace `m:ss /km`, Points `+N PTS`; gap banner (dismissible); **> 25 km/h warning** "Your average speed is over 25 km/h. Runs faster than that don't earn points." (only when ≥ 100 m and `exceedsRunSpeedLimit(distanceM, elapsedSeconds)`); compact R9.1 reminder (same text); a polite sr-only live region "N km completed" at each full km | **Finish run** → `onFinish`; X → `onClose` (container shows `confirm-discard`, R9.14) |
| `confirm-finish` | Running layout + `role="alertdialog"` **"Finish run?"**: "{x.xx} km in {h:mm:ss}. You'll earn +N PTS." Under 100 m: "Runs under 0.1 km can't earn points. Keep running to reach 0.1 km." Over 25 km/h: "Your average speed is over 25 km/h, so this run will probably not earn points." | **Keep running** (initial focus) → `onKeepRunning`; **Finish** → `onConfirmFinish`; Escape → `onKeepRunning` |
| `confirm-discard` | Alertdialog **"Discard this run?"** "Your progress will be lost." | **Keep running** (initial focus) → `onKeepRunning`; **Discard** (red) → `onConfirmDiscard` |
| `too-short` | **"Too short to save"**: "Runs under 0.1 km can't earn points. You covered N m. Nothing was sent." + frozen distance/time | **Keep running** → `onKeepRunning`; Discard → `onConfirmDiscard` |
| `submitting` | Spinner, **"Saving your run…"**, "Your run will only be credited once." + frozen stats; root `aria-busy`; no X; Escape ignored | – |
| `retrying` | **"Connection problem. Retrying…"**, "Saving your run… attempt n of 3. Your run will only be credited once." | – |
| `success` | Green check, **"+N PTS credited"**, "Nice run! Your GPS run is saved and the points are in your balance.", New balance card (server `balance`), `RunSummary`. Identical for a 200 replay. | **Done** → `onDone` (the X also calls `onDone` here); Start another run → `onStartAnother` (if passed) |
| `error` | `getLiveRunErrorView(error)` (below), `role="alert"`, + frozen stats | per kind |

`error` kinds (`getLiveRunErrorView`):
| Code | Kind | Title / body | Buttons |
|---|---|---|---|
| `NETWORK_ERROR` | retry | "We couldn't confirm your run" / "The connection dropped before we heard back. Your run is saved on this phone. Try again when you're online. Trying again is safe: this run will only be credited once." (never says "no points") | **Try again** → `onTryAgain`; Discard → inline confirm "Discard this run? It hasn't been saved to your account and will be deleted from this phone." → **Discard run** → `onConfirmDiscard` / Keep it |
| `ROLLED_BACK` | retry | "Your run wasn't saved yet" / "We hit a problem and safely rolled everything back. Your run is saved on this phone. Try again. …" | as above |
| `INTERNAL_ERROR`, `MALFORMED_JSON`, `null` error | retry | "Something went wrong on our side" / "Your run is saved on this phone. Try again. …" | as above |
| `SPEED_LIMIT_EXCEEDED` | terminal | "Run not credited: faster than 25 km/h" / "Your average speed was {speed_kmh} km/h. The limit is 25 km/h. No points were awarded." | **Discard run** only → `onConfirmDiscard` |
| `RUN_ALREADY_LOGGED` | terminal | "Run already logged" / "You've already logged a run that started at this exact time. No points were awarded." | Discard run |
| `VALIDATION_ERROR` | terminal | "This run couldn't be saved" / the `fields` messages (or `error`); if the text mentions "future", it adds "Check your phone's date and time."; then "No points were awarded." | Discard run |
| `ONBOARDING_INCOMPLETE` | onboarding | "Finish setting up first" / "{server message} Your run is saved on this phone. You can save it once setup is done." | Close → `onClose`; **Complete setup** → `onCompleteOnboarding` (if passed) |
| `UNAUTHENTICATED` | session | "Your session has expired" / "Please sign in again. Your run is saved on this phone. We'll offer to save it after you sign in." | Close → `onClose` |
| `IDEMPOTENCY_KEY_*`, anything else | terminal | "Something went wrong" / "We couldn't save this run. No points were awarded." | Discard run |

Pending banner (R9.15, amber `Alert`, every pre-run phase): title "You have an unsaved run from {Dec 6, 2026, 7:30 AM}, {5.2 km}", body "It's stored on this phone only. Save it before starting a new run." **Save now** → `onSavePending`; Discard → inline confirm "Discard this unsaved run? It will be deleted from this phone and no points will be awarded." → **Yes, discard it** → `onDiscardPending` / Keep it.

Gap banner (running): "Tracking paused while the app was in the background ({m} min). Distance for that gap was estimated in a straight line." with a 44 px Dismiss (×) → `onDismissGapNotice`.

**What `onConfirmDiscard` means per phase (Dev):** confirm-discard → clear the watch, no pending entry, close (R9.14). too-short → discard, close or reset. error/terminal → the container already removed the pending entry (R9.15); close or reset. error/retry (after the inline confirm) → `clearPendingRun`, then close.

#### `LiveRunMap` (map-slot contract)
Props (E9 UX note 7): `track: LatLngTuple[]` (accepted points, oldest first), `position: { lat, lng, accuracyM } | null`, `follow: boolean`, `onUserPan(): void`, `onRecenter(): void`, `tileUrl?` (default `MAP_TILES.url`), `attribution?` (default `MAP_TILES.attribution`), `className?`.
- It imports `leaflet/dist/leaflet.css` and applies the Vite icon fix (`marker-icon.png`, `marker-icon-2x.png`, `marker-shadow.png` + `Icon.Default.mergeOptions`). **Design choice:** the runner is drawn as a `CircleMarker` (white ring, indigo fill), so no PNG is needed at runtime. The fix is still applied, so a future `<Marker>` works.
- OSM `TileLayer` over https, `maxZoom 19`. The Leaflet attribution control stays on ("© OpenStreetMap contributors" visible, bottom-right). `zoomControl={false}` (pinch/scroll zoom still works) and `keyboard={false}` (no stray focus stop in the map).
- Before a fix: world view (zoom 2, centre [20, 0]) + a "Finding GPS…" pill. On the first fix, while `follow` is true: `setView(fix, max(currentZoom, 16))`, then it keeps following on every new position.
- `dragstart` and a user-initiated `zoomstart` call `onUserPan` (our own `setView` is flagged as programmatic and ignored). While `follow === false` and there is a position, a **Re-center** button (44 px) shows bottom-right above the attribution → `onRecenter`. Container: `onUserPan` → `follow=false`; `onRecenter` → `follow=true`.
- Accuracy `Circle` (radius = accuracy m) + `Polyline` (indigo, 5 px). R9.21 thinning is done **inside the map**: beyond 20 000 points it keeps every 5th extra point plus the last one, so Dev can pass the full in-memory track.
- **Lazy loading (AC-9.20):** `const LiveRunMap = lazy(() => import('../components/LiveRun/LiveRunMap'));` (default export) and `mapSlot={<Suspense fallback={<LiveRunMapFallback />}><LiveRunMap … /></Suspense>}`. **Never** `import { LiveRunMap }` statically, and never re-export it as a value from `index.ts`. Only `type LiveRunMapProps` is exported there. Give the container a stable `track` array reference between fixes (a new array only when a point is added), so the memoised thinning doesn't recompute on every timer tick.
- jsdom tests of `LiveRunScreen` pass any node as `mapSlot` (e.g. `<div data-testid="map-stub" />`), so Leaflet is never loaded. AC-9.22 (which does load react-leaflet) can assert the text "OpenStreetMap".

#### `StaffVoucherScannerModal` props (names as in E11 UX note 2; refinements marked)
| Prop | Type | Notes |
|---|---|---|
| `open` | `boolean` | Uses `shared/Modal` (bottom sheet on mobile, centred from `sm`). `dismissible` is false while submitting/retrying. |
| `phase` | `StaffScanPhase` | Exactly the spec's union. |
| `platform` | `AppPlatform` | camera-denied copy. |
| `scannerSlot` | `ReactNode` | **Rendered only in `starting` / `scanning`**. In every other phase it is unmounted, which stops the camera (R11.9). |
| `voucher` | `StaffVoucher \| null` | success / already-used / expired (from the 200 body or the 409's `voucher`). |
| `lastValue` | `string \| null` | not-found / invalid-code. Rendered as plain text, capped at 64 characters + "…" (`displayScannedValue`). Never a link. |
| `retryAfterSeconds` | `number \| null` | rate-limited countdown (display tick via `useCountdown`; no fetch). |
| `retryAttempt`, `maxRetries` | `number` | retrying copy. |
| `error` | `StaffValidateError \| null` | The 'error' phase (spec said `ApiError`; `StaffValidateError` extends it). |
| `manualCode`, `onManualCodeChange(v)` | controlled input | |
| `manualError` | `string \| null` | Extra error from the container (e.g. a server 400). The modal **also** validates locally with `parseVoucherCode` and shows "Enter a code like RUN-ABC-1234." without calling back. |
| `onSubmitManualCode` | **`(code: string) => void`** (refined) | Called **only** with a normalised valid code (trim + upper-case). A container written as `() => …` still type-checks. |
| `onScanNext`, `onTryAgain`, `onRetryCamera`, `onClose` | `() => void` | As in the spec. |

#### `StaffVoucherScannerModal` state → render
The manual-entry form ("Type the code instead", placeholder `RUN-ABC-1234`, hint "The voucher code under the customer's QR code, e.g. RUN-ABC-1234.", button **Validate code**) is shown in every phase except `submitting` / `retrying` / `forbidden`. It is highlighted (indigo, primary button) in the camera phases, and its submit is disabled while a 429 countdown runs.

| Phase | Render | Buttons |
|---|---|---|
| `starting` | Square viewfinder (`role="group"`, `aria-label="Camera preview"`) with the slot mounted underneath, a dimmed surround, volt corner brackets, a spinner overlay **"Starting camera…"** | Close |
| `scanning` | The same viewfinder without the overlay; hint **"Point the camera at the customer's voucher QR code"** | Close |
| `submitting` | Spinner **"Validating…"**, "Keep this screen open. The voucher will only be marked once."; `aria-busy`; Escape/backdrop/X blocked | – |
| `retrying` | **"Connection problem, retrying (n of 3)…"** | – |
| `success` | **Solid green band**, big white check, **"Voucher validated"**, **"MARKED AS USED"**; the reward photo + title + voucher code; "Customer: {owner.display_name ?? 'StrideRewards member'}"; "Validated: {used_at, local date + time}" | **Scan next** (green) → `onScanNext` |
| `already-used` | **Solid amber band**, warning triangle, **"Already used"**, **"DO NOT HAND OVER THE REWARD."**; reward + code; "Used on: {used_at}"; "Used: by {validated_by.display_name}" or "by the customer in the app" when `validated_by` is null ("a staff member" if their display name is null); Customer | Scan next |
| `expired` | **Solid red band**, ✕ icon, **"Expired"**, "DO NOT HAND OVER THE REWARD."; reward + code; "Expired on: {voucher_expires_at date}"; Customer | Scan next |
| result phase with `voucher === null` | Defensive neutral "Result unavailable": "We couldn't show this voucher. Check it again before handing anything over." (never a success look without data) | Scan next |
| `not-found` | **"Voucher not found"**: "No voucher with this code." + the code as plain text | Scan next |
| `invalid-code` | **"Not a StrideRewards voucher"**: "This QR code isn't a StrideRewards voucher." + "Scanned content" as plain mono text (`break-all`, ≤ 64 chars + "…") | Scan next |
| `rate-limited` | **"Too many unknown codes"**: "Too many unknown codes. Try again in {n} s." (counts down), then "You can scan again now." | Scan next **disabled until 0**; manual Validate is also disabled until 0 |
| `forbidden` | **"No staff access"**: "Your account doesn't have staff access." (`role="alert"`); manual entry hidden | **Close** only |
| `error` | **"Couldn't validate"**: NETWORK_ERROR/no code → "Couldn't validate. Check the connection." + "The voucher may or may not have been marked. Trying again is safe: it will only be marked once." INTERNAL_ERROR/MALFORMED_JSON → "Something went wrong on our side. Couldn't validate." (+ same note). UNAUTHENTICATED → "Your session has expired. Please sign in again." Any other code → the server `error` text. | **Try again** → `onTryAgain` (retryable codes only); Scan next |
| `camera-denied` | **"Camera access is off"**. Android: "Allow camera access in Settings → Apps → StrideRewards → Permissions → Camera, then tap Retry camera." Web: "Allow camera access in your browser's site settings, then tap Retry camera." | **Retry camera** → `onRetryCamera` |
| `no-camera` | **"No camera found"**: "This device has no camera we can use. Type the code instead." | Retry camera |
| `camera-busy` | **"Camera in use"**: "The camera is being used by another app. Close it, then tap Retry camera." | Retry camera |
| `insecure-context` | **"Camera unavailable"**: "The camera needs a secure (https) connection. Type the code instead." | **No Retry camera** (retrying can't help; see deviations) |
| `camera-error` | **"Scanner couldn't start"**: "The scanner couldn't start. Check your connection or type the code instead." (R11.8) | Retry camera |

The three outcomes that decide whether the reward is handed over differ in **colour, icon, heading text and a second line**. Success is the only one that says "Marked as used"; the other two say "Do not hand over the reward."

#### Scanner-slot contract (Dev, `views/StaffVoucherScanner.tsx`)
- Load lazily: `const Scanner = lazy(() => import('@yudiel/react-qr-scanner').then((m) => ({ default: m.Scanner })));` and pass `scannerSlot={<Suspense fallback={null}><Scanner … /></Suspense>}`. While the chunk loads, keep `phase='starting'` (the modal shows "Starting camera…").
- Before mounting, check `window.isSecureContext && navigator.mediaDevices?.getUserMedia`. If that fails, go to `insecure-context` and don't render the scanner (AC-11.8).
- Suggested `<Scanner>` props (R11.4; verify the names against the installed 2.6.0 typings): `formats={['qr_code']}`, `constraints={{ facingMode: 'environment' }}`, `sound={false}`, `allowMultiple={false}`, `paused={phase !== 'scanning'}`, `components={{ finder: false, torch: true, zoom: true }}` (**`finder: false`**: the modal draws its own square guide, so the library's must be off to avoid two frames), `styles={{ container: { width: '100%', height: '100%' }, video: { objectFit: 'cover' } }}`. The slot box is a square, and the modal also forces any `<video>` inside to `h-full w-full object-cover`.
- `onScan={(codes) => …}`: take `codes[0]?.rawValue`, ignore the same value for 2 s after resuming (AC-11.10), `parseVoucherCode(raw)` → null → `phase='invalid-code'`, `lastValue=raw` (no request); otherwise submit. `onError={(e) => …}` → map `DOMException.name` per R11.5.
- Remount the scanner for **Retry camera** with a React `key` bump. Unmount on close and on `visibilitychange → hidden` (setting a phase other than starting/scanning already unmounts it, because the modal renders the slot only there).
- 429: set `retryAfterSeconds` from `retry_after_seconds` (or `Retry-After`). For a second 429 with the same value, the countdown restarts anyway, because the modal leaves `rate-limited` (submitting) in between.
- Phase mapping as in D11.5. A 200 with `replayed: true` → `success` (same view).

#### Accessibility
- LiveRunScreen: a full-screen `role="dialog"` with `aria-modal`, Tab trapped inside (inside the alertdialog while confirming), Escape = close (not while busy; = Keep running in the confirms), and body scroll locked while mounted. Focus goes to each state's heading on every phase change, to **Finish** in `running`, and to **Keep running** in the confirms. The map is a labelled group "Route map (visual only; your stats are listed below)"; the stats are a `<dl>` labelled "Run stats". The timer is `aria-live="off"`; full km are announced politely; errors and permission problems use `role="alert"`. The GPS chip uses text + bars, never colour only. Touch targets are ≥ 44 px (Start/Finish 56 px, X 44 px). Safe-area insets are respected.
- Scanner modal: `shared/Modal` focus trap/restore. Focus moves to the result heading on every result or camera phase. An **assertive** sr-only live region announces success ("Voucher validated. Marked as used. {title}."), already-used and expired ("… Do not hand over the reward."); other notices use `role="status"` (forbidden, error and camera problems use `role="alert"`). The viewfinder is labelled "Camera preview". Scanned text is never a link and never HTML.

#### Deviations / gaps resolved (spec text unchanged)
1. **Map accessibility:** the spec says the map is `aria-hidden`. Leaflet's attribution link and the Re-center button are focusable, and focusable content inside `aria-hidden` is an a11y violation, so the map is a **labelled group** (visual only) instead. Zoom and keyboard controls are off, so the only focus stops are the attribution link and Re-center.
2. **`insecure-context` has no "Retry camera"** (retrying can't change the page's protocol); manual entry is highlighted instead. The other camera phases have Retry camera, as specified.
3. **`onSubmitManualCode(code)`** receives the normalised code (the spec had no argument). The modal runs `parseVoucherCode` itself (as the brief asked), so the container only needs to send it.
4. **`onStartAnother?`** added to LiveRunScreen (AC-9.14's "Start another"). Optional.
5. **The error-phase Discard (retryable codes) and the pending-banner Discard** each get a small inline confirm, as E9 UX note 6 asks for the network case. Terminal errors have a single "Discard run".
6. **The 25 km/h warning** is shown live while running (≥ 100 m) and in the Finish confirm. The run is still sent, as R9.16 says; the server decides.
7. **The X in `success` calls `onDone`**, so closing after success never looks like a discard.
8. Data props shown as `X | null` in the spec are optional in the type (`?: X | null`).
9. `StaffVoucherScannerModal` uses `shared/Modal` (a bottom sheet up to 100 dvh on mobile, a centred card on desktop) rather than a separate full-screen layout. It already fills the screen on phones.
10. Dev's E10 question (portrait-photo cropping in `h-40` cards): not assessed in this pass, because UX can't view the hotlinked photos from here. `ItemImage` centre-crops with `object-cover`. Raise it again in the QA visual pass if any crop looks wrong.

#### Dev wiring checklist
- `App.tsx`/`MainApp`: `onStartLiveRun` → `AppShell` and `DashboardView` → `ProfileHeader`. `onSwitchToLiveRun` → `LogRunContainer` → `LogRunModal`. `isStaff` → `WalletView` → `WalletList onValidateVoucher` (only when staff).
- `LiveRunContainer`: render `<LiveRunScreen … mapSlot={…lazy LiveRunMap…} />`; its overlay is `z-50` like `Modal`, so close the live screen before opening `LogRunModal` from `onOpenManualLog`. `paceSecondsPerKm = distanceM >= 100 ? Math.round(elapsedSeconds * 1000 / distanceM) : null`; `pointsPreview = runPointsFor(distanceM)`.
- The copy constants `LIVE_RUN_COPY` and `STAFF_SCAN_COPY` are exported for QA's assertions (AC-9.11 foreground text, etc.).

<a id="s4-dev-wiring-notes"></a>
### S4 Dev wiring notes (2026-12-07): UI wiring pass (start-order step 4)
**Status: READY FOR QA (whole sprint). Next role: QA.** Nothing was committed or pushed. No server code was changed in this pass. **One dependency was added after user approval (2026-12-07): `@capacitor/app@9.0.2`** (see [Hardware back button](#s4-hardware-back)).

#### Files
| File | Status | What |
|---|---|---|
| `src/client/liveRunTrack.ts` | new | **Pure GPS module** (no React/Leaflet/Capacitor): R9.4–R9.11. QA unit-tests it directly (node env). |
| `src/client/geo.ts` | new | `GeoSource` seam (D9.3) over `@capacitor/geolocation` (dynamic import), `setGeoSource()` / `getGeoSource()`, `toGeoError()`, `mapPermissionStatus()`, `WATCH_OPTIONS`. |
| `src/client/platform.ts` | new | `getAppPlatform()`: reads `window.Capacitor.getPlatform()` (injected by the native bridge), so `@capacitor/core` stays out of the entry chunk. |
| `src/client/views/runSubmit.ts` | new | `postIdempotent(path, body, key, { onRetry, isCurrent })`, `submitRun(payload, key, opts)`, `MAX_ATTEMPTS = 3`, `REQUEST_TIMEOUT_MS = 15000`, `RETRY_BACKOFF_MS = 800`, `DROP_KEY_CODES`. The Sprint 2 loop, extracted (D9.5). |
| `src/client/views/pendingRun.ts` | new | `loadPendingRun`, `savePendingRun`, `clearPendingRun`, `pendingRunStorageKey`, `PENDING_RUN_PREFIX` (R9.15). |
| `src/client/views/useLiveRun.ts` | new | **The live-run hook** (phase machine, watch, tick, wake lock, history guard, key freeze, persistence, POST). Exports `TERMINAL_RUN_CODES`. |
| `src/client/views/LiveRunContainer.tsx` | new | Default export (lazy from `App.tsx`): `useLiveRun` + `LiveRunScreen` + the lazy `LiveRunMap` in `<Suspense fallback={<LiveRunMapFallback />}>`. |
| `src/client/backButton.ts` | new | Android hardware back (`@capacitor/app`, dynamic import, native only): `installBackButton()`, `pushBackHandler()`, `handleBackButton()`, `setBackButtonSource()` / `getBackButtonSource()`. |
| `src/client/views/StaffVoucherScanner.tsx` | new | Default export (lazy from `WalletView`): E11 container; lazy `Scanner`; exports `cameraPhaseFor()`, `cameraContextAvailable()`, `SAME_VALUE_IGNORE_MS`. |
| `src/client/views/LogRunContainer.tsx` | changed | Uses `submitRun` (same behaviour: same states, same key rules); new optional prop `onSwitchToLiveRun` (reset + close the modal, then call it). |
| `src/client/views/DashboardView.tsx` | changed | Optional `onStartLiveRun` → `ProfileHeader`. |
| `src/client/views/WalletView.tsx` | changed | Optional `isStaff` (default false); `onValidateVoucher` passed to `WalletList` **only when `isStaff`**; renders the lazy scanner; reloads the list on close if something was validated. |
| `src/client/App.tsx` | changed | `App`: `useEffect(() => installBackButton(), [])` (one app-wide listener). `MainApp`: `liveRunOpen` state, lazy `LiveRunContainer`, all entry points, `isStaff={session.user.is_admin === true}`. |

#### Hook API (`useLiveRun`)
`useLiveRun({ userId, onLogged, onExit, onOpenManualLog, onCompleteOnboarding? }) → { screen, map }`. `screen` = every `LiveRunScreenProps` field except `mapSlot` (including `onStartAnother`); `map` = `{ track, position, follow, onUserPan, onRecenter }` for `LiveRunMap`. `track` is a new array only when a point is accepted (the pure module copies on append), so the map's memoised thinning does not run on timer ticks. The `GeoSource` is read **once at mount**, so tests must call `setGeoSource(fake)` before rendering.

Phase machine: mount → `checking` (`unsupported` if web without a secure context or `navigator.geolocation`) → `check()`: granted → `acquiring`; prompt → `explain-permission`; approximate → `approximate-only`; denied → `permission-denied`; a rejected check → `location-off`/`permission-denied`/`unsupported` by error kind. "Allow location": Android → `requestPermissions`, web → start the watch directly (the browser prompts; R9.18). Try again from `approximate-only`/`permission-denied` on Android calls `requestPermissions` again (Android shows the precise-upgrade or permission dialog unless the user chose "don't ask again"). Elsewhere Try again re-runs the check. `acquiring` → `ready` on the first fix that passes R9.7, or after 30 s with the weak hint. Start: new track, `startPerf = performance.now()`, `startMs = Date.now()`, wake lock; the acquiring watch continues. Finish → `confirm-finish` → confirm: clear the watch, release the wake lock, `duration = durationSecondsFor(now − startPerf)`, distance floored; `< 100 m` → `too-short` (Keep running restarts the watch, same `started_at`, and the next Finish makes a new key); otherwise `toPayload` + **one** `newIdempotencyKey()`, write the pending entry, then `submitRun`. 201/200 → `success`, the pending entry is cleared, and `onLogged(result)` → MainApp `onBalance(result.balance)` + `setLastRun(result)` (the same callback object as LogRunContainer, so the Dashboard patches and quietly reloads). Errors: `TERMINAL_RUN_CODES` clear the pending entry; NETWORK_ERROR / ROLLED_BACK / 5xx / ONBOARDING_INCOMPLETE / 401 keep it. Try again resends the frozen payload with the frozen key. The 24 h cap auto-finishes from the tick (no confirm). GPS errors **while running** never end the run: quality drops to `none`, and a dead or quiet watch is restarted at most every 10 s, and on return to the foreground.

#### Pure module `src/client/liveRunTrack.ts` (exports for QA)
Constants: `EARTH_RADIUS_M = 6371008.8`, `MAX_ACCURACY_M = 25`, `MIN_SEGMENT_M = 5`, `MAX_SEGMENT_SPEED_MPS = 12`, `MAX_GAP_SPEED_MPS = 125/18`, `GAP_SECONDS = 30`, `STALE_FIX_MS = 15000`, `REANCHOR_AFTER = 5`, `START_WAIT_MS = 30000`, `MAX_DURATION_S = 86400`, `GOOD_ACCURACY_M = 10`, `NO_FIX_AFTER_MS = 10000`, `MIN_RUN_M = 100`.
Types: `GeoFix { lat, lng, accuracy, timestamp }`, `TrackState { anchor, lastPassedTs, totalM, track, consecutiveJumps, counts { dropped, jitter, jumps, gaps, reanchors } }`, `FixReason`, `AddFixResult { state, accepted, reason? }`.
Functions: `haversineMeters(a, b)`, `isValidFix(fix)`, `checkFix(fix, nowMs) → 'invalid'|'accuracy'|'stale'|null`, `createTrackState()`, `addFix(state, fix, nowMs)` (pure; reasons `accuracy|stale|order|invalid|jitter|jump|gap-accepted|reanchor`; first anchor = accepted with no reason; normal segment = accepted with no reason), `flooredMeters(m)`, `distanceKmFor(m)`, `elapsedSecondsBetween(startPerf, nowPerf)`, `durationSecondsFor(elapsedMs)` (≥ 1, round, ≤ 86400), `startedAtFor(startMs)` (floored second, local offset), `toPayload(state, startMs, durationSeconds)`, `paceSecondsPerKm(distanceM, elapsedS)` (null < 100 m), `gpsQualityFor(accuracyM, lastFixAtMs, nowMs)`.
Check order inside `addFix`: invalid → accuracy → stale → order → (first anchor) → re-anchor (after 5 consecutive jumps) → jitter (`d < max(5, fix.accuracy)`) → jump/gap speed test → accept. Jitter rejections do not reset the consecutive-jump counter; only an accepted segment or a re-anchor resets it.

**Dev smoke test (scratch script, not committed), 29/29:** haversine (0,0)→(1,0) and (0,0)→(0,1) = 111 195.08 m; identical points = 0; a 1 km straight track (335 fixes, 3 m/s, ±5 m) sums to 1001.99… m (−0.0002 %) and floors to `distance_km 1.001` (the float sum is just under 1002, so flooring never overstates); payload format OK with no coordinates; one 200 m side-offset fix → `jump` and the total equals the track without it (177 m vs 177 m); accuracy 25.1 → `accuracy`, 25 → accepted; stale (15 001 ms) / order / NaN / |lat| > 90; 60 fixes jittering within 2 m → 0 m; 3 m per fix ×10 → 30 m; 13 m/s → jump, 11.9 m/s → accepted; 800 m / 120 s → `gap-accepted` +800 m, 900 m / 120 s → jump; a first anchor 1 km off → 5 × jump → `reanchor` with 0 m added, then normal accumulation; 5049.9 m → 5.049; duration clamps; quality bands; `track` array reused when nothing is appended.

#### Entry points (how each one is wired)
| Entry | Wiring |
|---|---|
| AppShell sidebar "Start GPS run" + mobile header "GPS" | `AppShell onStartLiveRun={openLiveRun}` |
| WeeklyGoalProgress "Start GPS run" | `DashboardView onStartLiveRun` → `ProfileHeader onStartLiveRun` → `WeeklyGoalProgress` |
| RunLogForm "Track with GPS instead" | `LogRunContainer onSwitchToLiveRun={openLiveRun}`: the container resets and closes `LogRunModal` first, then opens the live run (`openLiveRun` also sets `logRunOpen=false`) |
| LiveRunScreen "Log manually instead" / "Log a run instead" | the hook exits (watch cleared, wake lock released), then MainApp closes the live run and opens `LogRunModal` |
| ONBOARDING_INCOMPLETE "Complete setup" | exit, then `onReloadSession` (as LogRunModal) |
| WalletList "Validate voucher" | `onValidateVoucher` only when `isStaff` (`session.user.is_admin === true`), otherwise `undefined`, so the button is not rendered |
The live run is a **state** in `MainApp` (`liveRunOpen`), rendered after `LogRunContainer` inside `<Suspense>` (full-screen spinner fallback). No router was added.

#### History / back guard (R9.14) as built
On mount: `history.pushState({ liveRun: true }, '')` (skipped if the top entry is already ours). `popstate` while `running`/`confirm-*`/`submitting`/`retrying` → push the entry again; `running`/`confirm-finish` → `confirm-discard`. `popstate` in any other phase = close (the entry is already gone). `beforeunload` is guarded while running/submitting. Unmount removes the listeners and, deferred by one task, calls `history.back()` if our entry is still on top (the deferral lets a React StrictMode remount cancel it).

#### Geolocation API as verified (`@capacitor/geolocation@9.0.0`)
- `watchPosition(options, callback(position | null, err?)) → Promise<CallbackID (string)>`, `clearWatch({ id })`, `checkPermissions()` / `requestPermissions({ permissions: ['location', 'coarseLocation'] })` → `{ location, coarseLocation }` with `'granted' | 'denied' | 'prompt' | 'prompt-with-rationale'`.
- Options used: `{ enableHighAccuracy: true, timeout: 10000, maximumAge: 0, interval: 1000, minimumUpdateInterval: 1000 }`. `interval` and `minimumUpdateInterval` are Android-only. Without them Android would use `interval = timeout` (10 s) and `minimumUpdateInterval = 5000`, which is too coarse for a run.
- Web: `requestPermissions()` throws "Not implemented on web." (not called on web); `checkPermissions()` throws without the Permissions API → treated as `prompt`; watch errors are `GeolocationPositionError` (1/2/3).
- Error mapping (`toGeoError`): `OS-PLUG-GLOC-0003` → denied; `0007` (location services off; also thrown by check/request), `0009` (the user declined the enable-location dialog), `0016` (settings error), `0017` (network + location off) → location-off; `0010` → timeout (ignored, keep watching); `0002`, `0014`, `0015` → unavailable (pre-run: `location-off` phase); `0018` (manifest permissions missing) → unsupported. Browser 1 → denied, 2 → location-off, 3 → timeout.
- Approximate: `location !== 'granted' && coarseLocation === 'granted'` → `approximate-only`.

#### Scanner as verified (`@yudiel/react-qr-scanner@2.6.0`, `dist/components/Scanner.d.ts`)
Props used: `onScan(detectedCodes: IDetectedBarcode[])` (`rawValue`), `onError(error: IScannerError)`, `formats={['qr_code']}`, `constraints={{ facingMode: 'environment' }}`, `sound={false}`, `allowMultiple={false}`, `paused={false}`, `components={{ finder: false, torch: false, zoom: false, onOff: false }}`, `styles={{ container: { width: '100%', height: '100%' }, video: { objectFit: 'cover' } }}`, `ref` → `IScannerHandle { getVideoElement(), getStream() }`, plus children (our camera watcher). All names and types match the typings.
- `onError` receives `IScannerError { kind, message, cause }` with `kind ∈ permission-denied | no-camera | in-use | overconstrained | insecure-context | unsupported | aborted | security | type-error | unknown`; `cause` is the original DOMException. **Camera mapping (`cameraPhaseFor`)**: the DOMException name (on the error or on `cause`) wins: NotAllowedError / PermissionDeniedError / SecurityError → `camera-denied`; NotFoundError / DevicesNotFoundError / OverconstrainedError / ConstraintNotSatisfiedError → `no-camera`; NotReadableError / TrackStartError / AbortError → `camera-busy`. Otherwise by kind: permission-denied/security → camera-denied; no-camera/overconstrained → no-camera; in-use/aborted → camera-busy; insecure-context → insecure-context; anything else (unsupported, type-error, unknown, a WASM/detector failure, the 3 s `play()` timeout) → `camera-error`. `isSecureContext && navigator.mediaDevices.getUserMedia` is checked **before** mounting; if it fails → `insecure-context` and the scanner is never rendered.
- `starting` → `scanning`: 2.6.0 has no "camera started" callback, so a child polls `ref.getStream()` every 250 ms until the video track is `live`.
- Retry camera / Scan next = React `key` bump + `starting`. `visibilitychange` → hidden unmounts the scanner (the library's unmount cleanup stops the stream); visible → key bump + `starting`.

#### Staff response → phase mapping
200 (incl. `replayed: true`) → `success`; 409 `ALREADY_USED` → `already-used` (+ `voucher`); 409 `VOUCHER_EXPIRED` → `expired` (+ `voucher`); 404 `VOUCHER_NOT_FOUND` → `not-found` (`lastValue` = the code); 429 `RATE_LIMITED` → `rate-limited` with `retryAfterSeconds = retry_after_seconds` clamped to 1…60 (60 if missing); 403 `FORBIDDEN` → `forbidden`; 400 `VALIDATION_ERROR` → `invalid-code` + `manualError` (it should never happen, because codes are pre-validated); 401 → `error` (the global session-expired handler has already signed out, so MainApp unmounts); NETWORK_ERROR / INTERNAL_ERROR / MALFORMED_JSON / anything else → `error` (Try again resends the same code with the same key; after a key-format/mismatch error the next try uses a fresh key). Request: `POST /api/staff/vouchers/redeem`, body `{ voucher_code }`, header `Idempotency-Key` (header only, as AC-11.3), with the shared retry policy. **One new key per scanned or typed code**, reused only by the automatic retries and Try again. Scans are ignored while a request is in flight or outside `starting`/`scanning`, and the same raw value is ignored for 2 s (also for 2 s after Scan next). Invalid content → `invalid-code` with `lastValue` = the raw text cut to 65 chars (the modal shows 64 + "…"), and no request is sent.

#### localStorage key format
`rr.liveRun.pending.v1.<userId>` → `{"payload":{"distance_km":…,"duration_seconds":…,"started_at":"…"},"idempotency_key":"…","saved_at":"<ISO>"}`. It is written right after Finish confirmation, before the first POST. It is cleared on 201/200, on a terminal code, on error-phase Discard, and on the pending banner's Discard. Corrupt or wrong-shape JSON or a storage error is read as "none". It never contains coordinates.

#### Build / checks
- `npm run typecheck`: pass (3 tsconfigs). `npm test`: **54/54** (2 files), unchanged.
- `npm run build:client`: pass. **Entry chunk `index-*.js` = 571.17 kB (gzip 148.57 kB)**, vs 566.66 kB before this pass (+4.5 kB) and 560.70 kB pre-Sprint-4 (+10.5 kB, within the AC-9.20 ≤ 15 kB budget). Lazy chunks: `LiveRunContainer` 64.97 kB, `LiveRunMap` 164.39 kB + `LiveRunMap.css` 15.04 kB (leaflet), `@capacitor/geolocation` + core + synapse 247.76 kB (`index-*.js`, loaded on the first geo call) + its `web` 2.45 kB, `StaffVoucherScanner` 32.97 kB (container + modal), `index.esm` 163.88 kB (react-qr-scanner + barcode-detector/zxing glue), `platform` 0.21 kB. Grep of the entry chunk: `leaflet`, `L.TileLayer`, `BarcodeDetector`, `zxing`, `webrtc`, `react-qr-scanner`, `Geolocation`, `OS-PLUG-GLOC`, `watchPosition`, `synapse`, `registerPlugin` → **0 hits each**. The entry CSS has no leaflet rules.
- `npm run test:integration`: **128/128 (10 files)**, one run, against a throwaway `postgres:16` container (PostgreSQL 16.15, `--rm`, `127.0.0.1:55434/rr_test`, via `TEST_DATABASE_URL`), which was removed afterwards. `rr-dev-pg`/`rr-qa-pg` were not touched. No server code changed in this pass, so this run is a regression check only. The E10/E11 suites (`11-seed-images`, `12-staff-vouchers`) and the client suites (`liveRunTrack`, `LiveRun`, `StaffVoucherScanner`) are still QA's to write.

#### Deviations from the UX notes / spec (and why)
1. **RESOLVED (user approved `@capacitor/app` on 2026-12-07).** At first the Android hardware back button was not intercepted in the Capacitor shell, because Capacitor 9 core has no back handling. It now goes through the same leave-guard as browser back. See [Hardware back button](#s4-hardware-back).
2. **Scanner `paused`** is always `false` (UX suggested `phase !== 'scanning'`): in 2.6.0, `paused` stops the stream, so pausing in `starting` would never start the camera. The slot unmounts as soon as a code is handled, which stops the camera.
3. **Torch/zoom:** in 2.6.0 the library renders torch/zoom only inside its `Finder`, so `components={{ finder: false, torch: true, zoom: true }}` would show nothing. With the finder off (the UX decision), Dev added a small "Torch on/off" button (Scanner children, bottom-right, 44 px) shown only when the track reports `torch` capability. **No zoom control.** UX may restyle it.
4. **No Dashboard pending-run banner** (R9.15 says "the LiveRunScreen opens, **or the Dashboard mounts**"): UX delivered no Dashboard component for it. The banner shows whenever the live screen opens. A pending run is therefore offered on the next "Start GPS run", not on the Dashboard.
5. **Web permission flow:** when the Permissions API reports `prompt` (or is missing), the web also shows the explainer first; "Allow location" then starts the watch and the browser shows its own prompt. If the browser already reports `granted`, the screen goes straight to `acquiring`.
6. **GPS errors during a run** don't change the phase (the spec only defines the error phases pre-run); the run continues and the watch is retried.
7. **Gap notice** is driven by `visibilitychange` (hidden → visible after > 30 s while running), not by fix timestamps.
8. **Platform detection** uses `window.Capacitor.getPlatform()` (no `@capacitor/core` import in the entry chunk); anything other than `android` → `web`.
9. `LogRunContainer`'s retry loop moved to `runSubmit.ts` (D9.5). It behaves the same; the 43 `RunLogForm` tests don't exercise the container, so QA should re-check the Sprint 2 manual-log retry/replay flow once.

#### For QA (jsdom tests)
- `setGeoSource(fake)` before mounting `LiveRunContainer` (and `setGeoSource(null)` in `afterEach`). A fake needs `platform`, `supported`, `check`, `request`, `watch` (return an async stop function; count its calls for AC-9.12).
- `LiveRunMap` is imported lazily from `../components/LiveRun/LiveRunMap`: `vi.mock` that path to a stub for AC-9.9–9.19.
- For E11, `vi.mock('@yudiel/react-qr-scanner', …)` with a `Scanner` double (forwardRef; expose `onScan`/`onError`; give the ref a `getStream()` returning `{ getVideoTracks: () => [{ readyState: 'live', getCapabilities: () => ({}) }] }` if you want `scanning` rather than `starting`). `WalletView` renders the container lazily, so use `findBy…`.
- `window.isSecureContext` and `navigator.mediaDevices.getUserMedia` must be stubbed truthy in jsdom, or the modal goes straight to `insecure-context` (AC-11.8 uses exactly that).

#### On-device QA checklist (Android, `npm run cap:run` build; plus Chrome on the Render HTTPS URL)
1. **Location permission flow:** first "Start GPS run" → explainer → "Allow location" → OS dialog. Choose **Approximate** → `approximate-only`; Try again → Android offers the upgrade to precise → precise → `acquiring` → `ready`. "Don't allow" → `permission-denied`; tapping Try again may show the dialog once more; after "don't ask again", follow the Settings copy, return, Try again → works.
2. **Precise vs approximate** mid-life: revoke precise in Settings while the app is closed, reopen → `approximate-only`.
3. **Location off** (quick settings) → `location-off` (record which code appeared: expected `OS-PLUG-GLOC-0007`); turn it on → Try again works.
4. **Real outdoor run ≥ 1 km** on a known route: distance within ±5 %, points = floor(m/50), the server row matches, and the AppShell balance and Dashboard ledger update without a reload. Confirm fixes arrive about every second (interval 1000).
5. **Screen lock** for 2 min mid-run, then unlock: the gap banner shows the minutes, the timer includes the locked time, there is no crash, and the GPS chip recovers within ~10 s. Also record whether the screen stays on while the app is in front (Wake Lock in the Android WebView).
6. **Hardware back** (and the Android 13+ back gesture) at each step: during a run → "Discard this run?" (the app does not close); back again → the dialog stays; Keep running → tracking continues (distance still grows); Discard → the screen closes with nothing saved. While saving → nothing happens. On the success, error, permission and ready screens → the GPS screen closes. With LogRunModal, the staff scanner or another dialog open → it closes (while submitting → nothing). On the Dashboard/Catalog/Wallet with nothing open → the app minimises; reopen it and you are still signed in, on the same screen. Press back twice quickly during a run → still only the dialog. Also browser back in Chrome on Render → the same discard dialog.
7. **Airplane mode at Finish** → retries ("attempt n of 3") → error "saved on this phone". Force-close, reopen, Start GPS run → pending banner → Save now online → exactly one run and one `run_credit` (`SELECT count(*) FROM runs WHERE user_id=…`).
8. **Tiles/attribution:** OSM tiles load over https, the attribution is visible, the map follows, and dragging shows Re-center.
9. **Camera permission** (staff account: `UPDATE users SET is_admin = true …`, then log in again): Wallet → Validate voucher → the OS camera prompt. Deny → `camera-denied` with the Settings copy; allow in Settings → Retry camera works. A non-admin account sees **no** button.
10. **Real voucher QR:** scan an Active voucher on another phone → `success`; scan it again → `already-used` "by {staff}"; a voucher used in-app → "by the customer in the app"; an expired one → `expired`; a URL QR → `invalid-code` and nothing opens. The camera indicator turns off on close and when switching apps. Try the torch toggle on a phone with a flash.
11. **Two staff devices racing the same code:** two admin phones scan the same Active voucher at the same moment → exactly one `success` and one `already-used` (DB: one `used_by_user_id`).
12. **Rate limit:** type 11 unknown codes → the 11th shows `rate-limited` with a countdown; Scan next is enabled at 0.
13. **Desktop Chrome on Windows:** `zxing_reader.wasm` loads once from jsDelivr; offline before the first scan → `camera-error` copy; manual entry still works. `http://<LAN-IP>` → `unsupported` (GPS) and `insecure-context` (camera).
Record the device model, Android version, WebView version and plugin version.

<a id="s4-hardware-back"></a>
#### Hardware back button (`@capacitor/app`, added 2026-12-07 after user approval)
- **Install:** `npm install @capacitor/app@^9` → **9.0.2** (peer `@capacitor/core >=9.0.0`; `npm ls` shows `@capacitor/core@9.1.0` deduped; no force flags). `npm run cap:sync` → "Found 2 Capacitor plugins for android: @capacitor/app@9.0.2, @capacitor/geolocation@9.0.0". `capacitor.settings.gradle` / `app/capacitor.build.gradle` now include `:capacitor-app`. No Gradle build (no SDK here).
- **API verified** (`node_modules/@capacitor/app/dist/esm/definitions.d.ts`): `App.addListener('backButton', (e: BackButtonListenerEvent { canGoBack: boolean }) => void): Promise<PluginListenerHandle>` (`handle.remove()`), `App.minimizeApp(): Promise<void>` (Android only), `App.exitApp(): Promise<void>`, `App.toggleBackButtonHandler({ enabled })` (not used). Web: `minimizeApp`/`exitApp` throw "Not implemented on web."
- **Why a listener is mandatory:** `AppPlugin.java` registers an always-enabled `OnBackPressedCallback`. With **no** JS listener, it only calls `webView.goBack()` when the WebView can go back and otherwise does **nothing**, so back could never leave the app. With a listener the native side does nothing, so `backButton.ts` handles every case explicitly.
- **Policy (`handleBackButton()`, in order):** (1) the top handler on the stack (`pushBackHandler`); the live run registers one for as long as it is mounted, and it always consumes the press; (2) otherwise the topmost `[role="dialog"][aria-modal="true"]` gets a synthetic `Escape` keydown, which is exactly the `shared/Modal` Escape/X path (a locked dialog, `dismissible=false`, ignores it, so back does nothing while submitting); (3) otherwise `App.minimizeApp()`. **Why minimise, not exit:** this matches Android 12+ behaviour for back on a root activity. The process and in-memory state (session, an unsaved-run banner, the current section) survive, whereas `exitApp()` kills the WebView state.
- **Live run:** the hardware back does **not** round-trip through `history.back()`. It calls the same `onBackRequest()` that the `popstate` handler uses, so it cannot double-fire or leave an extra history entry (the smoke test asserts `history.length` is unchanged).

| Screen / phase | Hardware back result |
|---|---|
| Live run: `running`, `confirm-finish` | → `confirm-discard` ("Discard this run?"); the watch keeps running |
| Live run: `confirm-discard` | stays (Keep running / Discard buttons decide) |
| Live run: `submitting`, `retrying` | ignored (consumed, nothing happens) |
| Live run: any other phase (`checking`, `explain-permission`, permission/location/unsupported states, `acquiring`, `ready`, `too-short`, `success`, `error`) | the screen closes (same as X outside a run; the watch is cleared; a kept pending run stays stored) |
| Any open dismissible dialog (LogRunModal, StaffVoucherScannerModal, ItemDetail/Confirm/Edit modals, …) | closes it through its Escape handler (same as X) |
| A locked dialog (submitting/retrying) | nothing |
| No live run and no dialog (Dashboard, Catalog, Wallet list/detail) | `App.minimizeApp()` |
| Web / browser (any) | no listener installed; browser back = the existing `popstate` guard |

- **StrictMode / duplicates:** `installBackButton()` returns a cleanup that also works before the async `addListener` resolves (the late handle is removed at once), so mount → unmount → mount leaves exactly **one** listener. `pushBackHandler` returns an idempotent unregister function, which the hook calls in its effect cleanup.
- **Bundle:** `@capacitor/app` is dynamically imported and only when `isNative()`, so the web never fetches it. Its code is in lazy chunks (`esm-*.js` 0.34 kB + `web-*.js` 0.93 kB; `@capacitor/core` moved to a shared lazy chunk `index-*.js`, 8.29 kB). **Entry chunk 572.45 kB (gzip 149.11 kB), +1.28 kB vs 571.17 kB** (it now holds `backButton.ts`; the entry chunk's only hits for `minimizeApp`/`backButton` are our own call site and event name; `registerPlugin`, `exitApp` and `toggleBackButtonHandler` are absent). It is +11.75 kB vs the pre-Sprint-4 560.70 kB (AC-9.20 budget 15 kB).
- **Test seam for QA (jsdom):** `setBackButtonSource({ isNative: () => true, addListener: async (cb) => { captured = cb; return async () => {} }, minimize: vi.fn() })` **before** calling `installBackButton()` (or rendering `App`); fire `captured({ canGoBack: false })` inside `act()`. Or call `handleBackButton()` directly: it returns `'handler' | 'dialog' | 'minimize'`. Restore with `setBackButtonSource(null)`. Combine it with `setGeoSource(fake)` and a `vi.mock` of `components/LiveRun/LiveRunMap` for the live-run cases.
- **Dev smoke (temporary jsdom test in `tests/components/`, run once and then deleted; 4/4):** (a) StrictMode double-mount → 2 adds, 1 remove, 1 active listener; (b) live run: `ready` → Start → back → `confirm-discard`; back again → still `confirm-discard`; `history.length` unchanged; minimise not called; Keep running → `running` and the watch is not stopped; a fresh screen in `acquiring` → back → the screen closes; back again with nothing open → `minimize` called once; (c) an open `Modal` → `'dialog'` and `onClose` called; `dismissible=false` → `onClose` not called and no minimise; (d) web (`isNative` false) → no listener added.
- **Checks after this change:** `npm run typecheck` pass; `npm test` **54/54**; `npm run build:client` pass (sizes above). Integration tests were not re-run (no server change since the 128/128 run).

<a id="s4-qa-results"></a>
### S4 QA results (2026-12-07)

**Status: QA PASSED** (no blocking defects; 3 low-severity observations below) → **next: PO sign-off + the on-device checks** (manual; QA could not run a device). The PO signs off; QA does not. Several client ACs are still **not automated** (see "Not covered"); the PO decides whether they block sign-off or carry over, as in Sprint 2.

Environment: a throwaway `postgres:16` container `rr-qa-s4` (PostgreSQL 16.15, `--rm`, `127.0.0.1:55434/rr_test`) via `TEST_DATABASE_URL`, stopped afterwards. `rr-dev-pg` / `rr-qa-pg` were not touched. No DB mocks. Node **v26.14.0** on this host (see O-3). Application code was **not** changed; nothing committed.

#### Files added (tests only)
| File | Tests | What |
|---|---|---|
| `tests/components/liveRunTrack.test.ts` (node env) | 34 | E9 pure module, AC-9.1 – AC-9.8 + every R9.4 – R9.12 threshold at and just past its boundary. The oracle is the spec's literal numbers, not the module's constants. |
| `tests/integration/12-staff-vouchers.test.ts` | 33 | E11 server, AC-11.15 – AC-11.26 and every row of the API contract. Concurrency loops ×5 (×10 for the E5 race) on a fresh schema; per-test timeout 300 s for the race block (each schema reset takes 3–7 s on this host). |
| `tests/components/LogRunContainer.test.tsx` (jsdom) | 16 | The manual Log Run container after the `runSubmit.ts` extraction (D9.5). `fetch` is stubbed, so the real `api()` + `submitRun()` run. |
| `tests/components/BackButton.test.tsx` (jsdom) | 15 | `#s4-hardware-back` behaviour table through `setBackButtonSource` + `setGeoSource` + a `vi.mock` of `LiveRunMap`, with the real `LiveRunContainer`, `installBackButton()` (as `App.tsx`) and `shared/Modal`. |
| `tests/components/StaffVoucherScannerModal.test.tsx` (jsdom) | 12 | E11 UX: success / already-used / expired look and copy (`STAFF_SCAN_COPY`), plain-text scanned value, manual entry, camera-denied copy per platform; `WalletList` "Validate voucher" only with `onValidateVoucher`. |

#### Commands (actual results)
| Command | Before (baseline) | After |
|---|---|---|
| `npm run typecheck` | pass | **pass** (3 tsconfigs). The new test files were also type-checked ad hoc with `tsc --strict`: clean. `tests/` is still in no tsconfig (predates S4). |
| `npm test` | 2 files, 54/54 | **6 files, 131/131** (RunLogForm 43, ItemImage 11, liveRunTrack 34, LogRunContainer 16, BackButton 15, StaffVoucherScannerModal 12). Green on **3 consecutive runs**. |
| `npm run test:integration` | 10 files, 128/128 (re-run here: 128/128, 1207 s) | **11 files, 161/161** (run 2, 1478 s). Run 1: 160/161, the one failure was the existing `08-runs` "Performance < 500 ms" test (max 637.8 ms under host load; see Flakiness). |
| `npm run build:client` | entry 572.45 kB | **pass, entry chunk `index-*.js` 572.45 kB (gzip 149.11 kB)**, unchanged; +11.75 kB vs pre-S4 560.70 kB (AC-9.20 budget 15 kB). Entry-chunk grep: `leaflet`, `L.TileLayer`, `BarcodeDetector`, `zxing`, `webrtc`, `react-qr-scanner`, `OS-PLUG-GLOC`, `watchPosition`, `registerPlugin`, `exitApp` → 0 hits each; entry CSS has no leaflet rules (AC-9.20, AC-11.14). |

Per file (integration, run 2): 01-happy-path 2, 02-insufficient-points 5, 03-idempotency 12, 04-concurrency 9, 05-expiry 14, 06-lockout 8, 07-immutability 4, 08-runs 28, 09-reward-images 27, 10-etl 19, **12-staff-vouchers 33** → 161 pass, 0 fail.

#### Results per area
- **LiveRun tracking math (liveRunTrack, 34/34).** Haversine (0,0)→(1,0) and (0,0)→(0,1) = π·R/180 = 111 195.08 m (±1 m), identical points = 0 (incl. poles/antimeridian), symmetry, quarter meridian, antipodes, London→Paris; 400 m fixture within 0.5 %. Accuracy 25 accepted / 25.0001 and 25.1 dropped; stale 15 000 ms passes / 15 001 ms dropped (also for the first fix); order: equal or older timestamp dropped, +1 ms passes; invalid: NaN/±Infinity, |lat| > 90, |lng| > 180, NaN timestamp, NaN/negative accuracy (range edges valid); check order invalid → accuracy → stale. Jitter 4.99 m rejected / 5.01 m counted; threshold = max(5, accuracy) (accuracy 20: 19.9 rejected / 20.1 counted); 60 random fixes within 4 m → 0 m; 3 m × 10 → 30 m ± 5. Jump 11.9 and 11.999 m/s accepted, 12.01 and 13 m/s rejected; dt = 30 s still uses 12 m/s, dt = 30.001 s uses 25 km/h; gap 800 m/120 s → `gap-accepted` +800 m, 900 m → jump; boundary 833.3 m passes / 833.4 m jump; a 200 m side-offset fix → `jump`, total = the track without it (± 1 m) and never above the clean track. Re-anchor: 1 km-off first anchor → 5 × jump → `reanchor` with 0 m, then normal accumulation; 4 jumps + a normal segment resets the counter; dropped fixes never trigger the re-anchor. Flooring: 5049.9 → 5.049, 99.999 → 0.099, 1001.9999 → 1.001, negatives → 0; a 5 000-value sweep 0–50 km: ≤ 3 decimals and never above the true metres. Duration: 0/499/1 499 ms → 1, 1 500 → 2, 86 400 000 (+499, +60 s, 1e12) → 86 400; `toPayload` clamps 0 / 0.4 / 1e9 s; `started_at` floored to the second with offset, no coordinates in the payload. `MIN_RUN_M` = 100 = `RUN_LIMITS.distance_m.min`. Pace null under 100 m and at 0 s. Quality: 10 good, 10.01 fair, 25 fair, 25.01 weak, no fix → none, exactly 10 s still a fix, 10 001 ms → none. `addFix` is pure; `track` is a new array only on append.
- **Staff voucher endpoint (12-staff-vouchers, 33/33 on every post-fix run).** Every contract row: 200 (exact key set, `owner = { display_name }` only, `validated_by = { id, display_name }`, DB `used_by_user_id`/`used_idempotency_key`, owner's wallet shows `Used` with the same `used_at` and no `used_by_user_id`); key via header or body; lower-case + whitespace normalised; 200 replay ×3 with `Idempotent-Replayed: true` and identical `used_at`/`validated_by`; 400 `VALIDATION_ERROR` `fields.voucher_code` for missing/123/null/true/array/RUN-SO-4821/RUN-SOC-482/RDM-12345/""/13-digit/underscores/URL/65 chars/64-char padded + space; 400 `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID` (bad chars, 129 chars, non-string body key, header ≠ body), 128 chars accepted; 400 `MALFORMED_JSON`; 401 no cookie / unknown cookie / **expired session** (the case missing from Dev's smoke test) and 401 before body validation; 403 exact body `{ code: 'FORBIDDEN', error: 'Only staff can validate vouchers.' }` before validation, image route still "Only admins can change reward images.", admin revoked mid-session → 403; 404 `VOUCHER_NOT_FOUND`; 409 `ALREADY_USED` with the original `used_at` + `validated_by` (staff) and with `validated_by: null` (owner via E5); 409 `VOUCHER_EXPIRED` (`status Expired`, `used_at` NULL); key not consumed by 409s; 422 mismatch (2nd voucher stays Active; A2 may reuse the key); own voucher allowed. **Rate limit** (`staffRateLimit.now` driven by the test): 10 × 404 → 11th (an Active code) 429 `RATE_LIMITED`, `Retry-After: 60`, `retry_after_seconds: 60`, row untouched; A2 not limited; A1 replay still 200; +59.5 s → still 429 with `Retry-After: 1`; +60 s → 200; rolling window frees failures one by one (10 s, then 5 s); 20 × 400 + 10 × 409 not counted; 500s not counted; successes don't reset it; 422 answered on the fast path while limited. **Concurrency** (each ×5 on a fresh schema): A1 vs A2 different keys → one 200 + one 409 carrying the winner's `used_at`/`validated_by`; 10 parallel distinct keys → 1×200 + 9×409; 10 parallel same key → 1 fresh + 9 replays (no 409/500); same key + two codes → 200 + 422, one voucher used; **staff vs owner E5** ×10 → always exactly one 200 + one 409 `ALREADY_USED`, DB attribution matches the winner. **Invariants:** `point_ledger` COUNT/SUM identical around 200/replay/409/409/404/400/403/401 and around every race; stock unchanged; static grep of `staff.ts` clean. **Schema/trigger (AC-11.15, AC-11.24):** exact column types, FK `ON DELETE RESTRICT` (deleting the validating admin fails on `redemptions_used_by_user_id_fkey`), both CHECKs, the partial unique index definition; upgrade from a pre-S4 shape leaves the new columns NULL and every other column (incl. `used_at`) identical; direct SQL: pair without `used_at` → `REDEMPTION_USED_AT_ONCE`; re-attribute / change key / re-set / clear on a validated row → `REDEMPTION_USED_AT_ONCE`; `used_at + used_by` without key and `used_at + key` without `used_by` → `redemptions_used_by_chk`; bad key → `redemptions_used_idem_fmt`; `cost`, `cost + used_at`, `voucher_code` → `REDEMPTION_IMMUTABLE`; duplicate (staff, key) → `idx_redemptions_used_by_idempotency`; legal E5 and staff-triple transitions succeed. `07-immutability` unchanged and green. **Rollback (AC-11.25):** throwing `staffHooks.afterUpdate` → 500 `INTERNAL_ERROR` with no stack/message leak, nothing persisted, then the same key → 200 `replayed: false`. **No PII** in any 200/replay/409 body: no `email`, `user_id`, `date_of_birth`, `address*`, `cost`, `is_admin`, key columns at any depth, and none of the owner's email, DOB or (physical voucher) shipping address values.
- **Manual Log Run flow (LogRunContainer, 16/16).** Success: one POST with exactly `distance_km, duration_seconds, started_at, idempotency_key`, header key = body key; `onLogged` gets the server result and "New balance" shows `result.balance`; 200 replay identical. 2 × NETWORK_ERROR then 201 → 3 POSTs, same key, identical bodies, "Attempt 2 of 3"; 3 failures → "We couldn't confirm your run" + Try again → same key/body. Per the **Sprint 2 spec** (S2 Dev tasks §4/§5) only NETWORK_ERROR is retried automatically; 500 `ROLLED_BACK`/`INTERNAL_ERROR` go straight to the error banner and Try again reuses the key (verified: 1 POST each, same key across all). Any field change (even changed back) → new key and the banner clears; "Log another run" → new key; 422 `SPEED_LIMIT_EXCEEDED` (speed shown as "31.50 km/h", "No points were awarded.", no Try again); 409 `RUN_ALREADY_LOGGED` (banner + inline start-time error, no Try again); 409 `ONBOARDING_INCOMPLETE` → Complete setup (closes, then calls it); 422 `IDEMPOTENCY_KEY_MISMATCH` drops the key; double submit while in flight → 1 request. "Track with GPS instead": absent without the prop; present with it (click → `onClose` then `onSwitchToLiveRun`, once each); hidden while submitting/retrying, back in the error state. The Sprint 2 behaviour is unchanged by the extraction.
- **Back-button guard (BackButton, 15/15, stable 3/3 runs).** running → "Discard this run?", the watch is not stopped and fixes keep counting while the confirm is open; back again (×2) keeps a single confirm; `history.length` unchanged; minimise not called; Keep running → running. confirm-finish → back → discard confirm; Discard → closes, watch cleared, nothing stored. submitting and retrying → back does nothing (screen stays, no exit, no minimise; the pending entry was written before the first POST). error (ROLLED_BACK), ready-with-pending-banner, acquiring, too-short → the screen closes; the pending run stays in `rr.liveRun.pending.v1.<userId>` unchanged and without coordinates (too-short: nothing sent or stored). Open dismissible `Modal` → its `onClose` once, no minimise; `dismissible=false` → nothing; nothing open → `minimize` once. Web (`isNative` false) → no listener. StrictMode double-mount → exactly one active listener; unmount removes it; a late native event after unmount does nothing; the live run under StrictMode registers one handler (one press → one confirm).
- **UX components (12/12).** Success ("Voucher validated" / "Marked as used", reward, code, customer, "StrideRewards member" fallback, Scan next), already-used ("Already used", "Do not hand over the reward.", "by Counter Staff" / "by the customer in the app"), expired ("Expired", "Expired on"): pairwise different heading, icon path, tone (`data-result`) and second line; assertive live region; a result phase with `voucher = null` never shows the success look; scanner slot unmounted in result phases. Invalid code: plain text, no `<a>`, 64 chars + "…", `window.open` not called. Manual entry "abc" → format error, no submit; " run-abc-1234 " → `onSubmitManualCode('RUN-ABC-1234')`. `WalletList`: no "Validate voucher" without the prop in loading/error/ready; with it, shown and clickable in all three (incl. empty ready).
- **Static (manual greps):** AC-9.21 / AC-11.12 manifest has COARSE + FINE location, `android.hardware.location.gps` required=false, CAMERA, `android.hardware.camera` required=false, and no `FOREGROUND_SERVICE`; `ACCESS_BACKGROUND_LOCATION` appears only inside an XML comment (O-2). AC-9.20 / AC-11.14 entry-chunk greps clean (above).

#### Bugs / observations
No blocking or medium defects found. Observations (all **low**):
- **O-1 (low, client) live-run reopen race.** `src/client/views/useLiveRun.ts:490-493` defers `history.back()` by one task on unmount; `:456-461` cancels it only if the timer has not fired yet and skips `pushState` when the top entry is already `{ liveRun: true }`. If a new LiveRun mounts after the deferred `history.back()` has run but before the browser delivers the resulting `popstate`, the new screen receives that `popstate` and closes itself. Repro: unmount a LiveRunContainer that was closed via Discard and mount a new one in the next task (seen in jsdom between tests; `BackButton.test.tsx` drains it in `afterEach`). Expected: the new screen stays open. Actual: it exits in `checking`/`acquiring`. Not reachable by a human tap in practice; noted for Dev. **FIXED (2026-12-07, Dev):** every guard entry is tagged with a per-instance `liveRunId`; the cleanup `history.back()` registers a one-shot popstate listener that marks its event as stale, a newer instance ignores exactly that event and only then pushes its own entry (or adopts the entry via `replaceState` when it cancels a not-yet-fired cleanup, e.g. StrictMode), and popstate is ignored while the instance's own entry is still current. Regression test: `tests/components/BackButton.test.tsx` → "history guard race (QA finding O-1, fixed 2026-12-07) > O-1 regression: unmount, then remount before the cleanup popstate is delivered → the new screen stays open" (fails on the old code with the screen closing itself, passes on the fix).
- **O-2 (low, static gate) manifest comment.** `android/app/src/main/AndroidManifest.xml:41` is a comment containing the literal `ACCESS_BACKGROUND_LOCATION`. AC-9.21 says the manifest must "not contain" it; there is no such permission, but a literal grep gate would fail. Suggest rewording the comment. **FIXED (2026-12-07, Dev):** the comment now reads "No background-location or foreground-service permission: tracking is foreground-only (see E9)."; `grep -c "ACCESS_BACKGROUND_LOCATION\|FOREGROUND_SERVICE" android/app/src/main/AndroidManifest.xml` = 0; `npm run cap:sync` run (2 plugins: @capacitor/app@9.0.2, @capacitor/geolocation@9.0.0).
- **O-3 (test environment) Node 26 `localStorage`.** This host runs Node v26.14.0 (`engines` says ≥ 22). Node ≥ 25 defines its own `localStorage` global, which is `undefined` without `--localstorage-file` and shadows jsdom's Storage in the vitest jsdom environment. `BackButton.test.tsx` installs an in-memory Storage; any future jsdom test that touches `pendingRun.ts` needs the same. No app impact (browsers/WebView have real storage).
- **Spec notes (no change requested):** (a) R9.7(b) says "last *accepted* fix"; `liveRunTrack.ts:136` compares with the last fix that *passed R9.7* (incl. jitter-rejected ones), which is stricter and never adds distance. (b) A jitter rejection between jumps does not reset the consecutive-jump counter (documented by Dev). (c) The QA brief mentioned automatic retries on 5xx for the manual flow; the Sprint 2 spec retries NETWORK_ERROR only, and the code matches the spec.

#### Flakiness
- `08-runs` "Performance: POST /api/runs responds in < 500 ms" failed once in full run 1 (max 637.8 ms) while the host was saturated (each schema reset 3–7 s on Docker Desktop; full runs ~1 480 s vs ~77 s in S3). Re-run alone 3×: pass (median ~100 ms, max 101–128 ms); full run 2: pass (max 100.8 ms). Environmental, not a regression (`runs.ts` unchanged in S4).
- `12-staff-vouchers`: the first standalone run had one **timeout** (the 10-iteration E5 race needed ~68 s > the 60 s default; all assertions passed in every iteration that ran). After adding a 300 s timeout to the race block: 33/33 in full run 1, full run 2 and a standalone run 3 (33/33, 356 s).
- Component suites: 131/131 on 3 consecutive `npm test` runs; `BackButton` 15/15 ×3 standalone.

#### Acceptance criteria: covered by automation
- E9: AC-9.1 – AC-9.8 (unit). AC-9.12 partly (payload/key only via the back-button flows), AC-9.15 partly (too-short: no POST, nothing stored), AC-9.17 partly (pending entry kept on ROLLED_BACK and on close; no coordinates), AC-9.18 (leave guard via hardware back; Keep running keeps the watch; Discard clears it and stores nothing). AC-9.20, AC-9.21 by manual grep.
- E11: AC-11.15 – AC-11.26 (integration). Client: AC-11.1 partly (server `normaliseVoucherCode` via the 400 cases; client `parseVoucherCode` via the modal's manual entry), AC-11.2 at `WalletList` level, AC-11.4/AC-11.7 look and copy at modal level, AC-11.6 at modal level, AC-11.9 at modal level, AC-11.12 and AC-11.14 by manual grep.
- Sprint 2 regression: the manual Log Run container (key lifecycle, retries, Try again, error mappings), which had no automated test before.

#### Not covered by automation (carry over or schedule)
- **E9 container tests (`tests/components/LiveRun.test.tsx`)**: AC-9.9 (permission flows), AC-9.10 (start gating incl. the 30 s weak-signal path), AC-9.11 (foreground copy), AC-9.12 full happy path (1.2 km/420 s, exactly one POST, `onBalance` with the response balance, stop called once), AC-9.13 (retry same key in the live run), AC-9.14 (one key per run, Start another), AC-9.16 (terminal errors clear the pending entry), AC-9.17 restart/remount + Save now + other user id + corrupt JSON, AC-9.19 across all flows, AC-9.22 (rendered `LiveRunMap` attribution; needs react-leaflet in jsdom).
- **E11 container tests (`tests/components/StaffVoucherScanner.test.tsx`)**: AC-11.2 at `WalletView` level (`isStaff`), AC-11.3 (one POST, header key, paused while submitting), AC-11.4 new key per code, AC-11.5 retry same key, AC-11.8 camera error mapping (`cameraPhaseFor`) and insecure context, AC-11.10 2 s debounce, AC-11.11 camera released on close/hidden, AC-11.13 404/429 countdown/403 through the container.
- **E10 seed suite (`tests/integration/11-seed-images.test.ts`, AC-10.1 – AC-10.7)**: not written in this pass (Dev smoke 11/11 only). AC-10.1 also needs the BA wording fix for the NULL energy-gel photo (Dev notes "For QA / BA / UX" item 1).

#### On-device checks that remain manual (from [S4 Dev wiring notes](#s4-dev-wiring-notes) "On-device QA checklist"; QA cannot run a device)
1. Location permission flow (explainer → OS dialog; Approximate → `approximate-only`; upgrade to precise; Don't allow → `permission-denied`; Settings path).
2. Precise revoked in Settings while closed → `approximate-only`.
3. Location off in quick settings → `location-off` (record the code; expected `OS-PLUG-GLOC-0007`); Try again works.
4. Real outdoor run ≥ 1 km on a known route: ±5 %, points = floor(m/50), server row matches, balances update without reload, fixes ~1 s apart.
5. Screen lock 2 min mid-run: gap banner, timer includes locked time, no crash, GPS chip recovers; wake lock behaviour recorded.
6. Hardware back / Android 13+ back gesture at each step (the table above), double press during a run, minimise then reopen still signed in on the same screen; browser back in Chrome on Render.
7. Airplane mode at Finish → retries → "saved on this phone"; force-close, reopen → pending banner → Save now → exactly one run and one `run_credit`.
8. OSM tiles over https, attribution visible, follow + Re-center.
9. Camera permission (staff account): prompt, deny → `camera-denied` copy, Retry camera after enabling; non-admin sees no button.
10. Real voucher QR: Active → success; again → already-used "by {staff}"; used in-app → "by the customer in the app"; expired → expired; URL QR → invalid-code and nothing opens; camera indicator off on close / app switch; torch toggle.
11. Two staff devices racing the same code → one success, one already-used (DB: one `used_by_user_id`).
12. 11 unknown typed codes → the 11th `rate-limited` with countdown; Scan next enabled at 0.
13. Desktop Chrome on Windows: `zxing_reader.wasm` loads once; offline before first scan → `camera-error` copy, manual entry works; `http://<LAN-IP>` → `unsupported` (GPS) and `insecure-context` (camera).
Record the device model, Android version, WebView version and plugin versions.


- **2026-12-07:** QA PASSED (161/161 integration, 131/131 component), signed off by the PO. Dev fixed QA's low findings O-1 and O-2 the same day. After the fix: `npm run typecheck` passed; `npm test` gave **132/132** (6 files) three runs in a row; `npm run build:client` passed (entry 572.45 kB); and the manifest grep returned 0. Integration tests were not re-run because no server code changed. Status set to SPRINT 4 COMPLETE (on-device checks outstanding).

---

<a id="sprint-5"></a>
# Sprint 5 — Historical Maps: view the route of a past run (E12)

| Field | Value |
|---|---|
| Ticket | **S5** (Sprint 5, one epic: **E12 Historical Maps**, "open a past run and see the route I ran on a map") |
| Status | **SPRINT 5 COMPLETE (2026-12-10): QA passed, PO signed off; on-device checks 1–5 outstanding.** Earlier: QA PASSED (2026-12-09; no defects, 4 informational observations; on-device checks 1–5 still manual; see [S5 QA results](#s5-qa-results)). Dev D12.1 – D12.10 done, UX done, 2026-12-09; not committed. Spec by BA, 2026-12-09. Open questions S5-Q-2 … S5-Q-7 still run on BA defaults. **S5-Q-1 (privacy reversal) APPROVED by the PO, 2026-12-09.** |
| Owner (current) | BA (done) → UX (done) → Dev (done: backend, pure modules, UI wiring) → QA (done) → PO (signed off 2026-12-10) |
| Next role | Run on-device checks 1–5 (including O5-1 screen-lock timing). See [S5 QA results](#s5-qa-results). |
| Date | 2026-12-09 |
| Stack | Unchanged: React 18 + Vite, Express 5 + Node 22 (TypeScript), PostgreSQL 16, `pg`, no ORM, parameterised SQL only. Android shell: Capacitor 9.1.0. **No new dependency** (react-leaflet 4.2.1 / leaflet 1.9.4 from Sprint 4 are reused). |
| Sources | **User scope for Sprint 5** (2026-12-09): `route_data` JSONB column on `runs` with a migration; the Sprint 4 live-GPS save path persists the route; one-run API endpoint scoped to the `rr_session` user; payload size control (point cap / simplification; `route_data` kept out of list endpoints); presentational `RunDetailModal` (props only) with start/end markers, run stats and loading / no-route / error states, reusing the Sprint 4 map package; QA coverage for round-trip, ownership, legacy runs and large routes. As-built code read for this spec: `src/server/{runs,validation,profile,errors,app}.ts`, `schema.sql`, `src/client/liveRunTrack.ts`, `views/{pendingRun,runSubmit,useLiveRun}.ts`, `components/{LiveRun/LiveRunMap,Dashboard/LedgerList,types,constants,shared/format}`, `docker/nginx.conf`. Sprint 2 E6 (R6.1–R6.13), Sprint 4 E9 (R9.2, R9.13, R9.15, R9.21, UX note 3, AC-9.19, AC-9.20) and S4-Q-6. |
| Precedence | User scope > Sprint 1–4 conventions (as built) > Docs/Deck. BA assumptions are **[S5-A-n]**; open questions **[S5-Q-n]**. |

## S5 Supersessions (read first)
The Sprint 5 user scope deliberately changes these Sprint 4 decisions. Everything else in E9 stays binding.

| Sprint 4 item | Was | Sprint 5 |
|---|---|---|
| **S4-Q-6 / S4-A-6** | "Send only distance and time. No GPS route goes to the server." | **Superseded.** A live GPS run sends a simplified route (`route_data`) with the run (R12.4). Privacy change approved by the PO, 2026-12-09 (S5-Q-1). |
| **R9.2** | `POST /api/runs` body is exactly the four S2 fields; "no track, no coordinates, no new fields". | One **optional** field `route_data` is added (R12.3). Manual runs (`LogRunContainer`) still send exactly the four S2 fields. Responses are unchanged. |
| **AC-9.19** | No request body and no `localStorage` value contains coordinates. | **Request body:** the live-run POST now contains `route_data`. **`localStorage`:** unchanged; still no coordinates (R12.10). |
| **E9 UX note 3** (explainer copy) | "your route stays on your phone; we only save distance, time and start time" | Copy must change (R12.13); the old sentence is now false. |
| **D9.8 / S4.0** | No server change for E9. | Server changes listed in S5.0. |
| **E9 UX note 9** | Run history and route replay out of scope. | A read-only route view of one past run is in scope. Replay/animation is still out of scope. |
| **S4 Privacy notes** | "GPS coordinates stay on the device." | Replaced by [S5 Privacy notes](#s5-privacy). |

## S5 Open questions / assumptions (BA defaults apply until the PO answers)
| # | Question | BA default (used in this spec) |
|---|---|---|
| **S5-Q-1** | Storing GPS routes on the server reverses the PO decision S4-Q-6 and is personal location data (it can reveal home/work). Does the PO confirm? Is an opt-out ("Don't save my route") or an explicit consent step required? | **ANSWERED: APPROVED by the PO, 2026-12-09.** Routes are stored on the server. **[S5-A-1]** No opt-out toggle in Sprint 5 (BA default, not changed by the PO); the pre-permission explainer and the Finish screen say that the route is saved to the account (R12.13). |
| **S5-Q-2** | Should the route be written to `localStorage` with the pending run (R9.15), so a run saved after an app restart still has its map? | **[S5-A-2]** **No.** The pending entry stays coordinate-free (AC-9.19 for storage still holds). A run saved via "Save now" after a restart has no route and shows the no-route state. In-session retries keep the route in memory and do send it. |
| **S5-Q-3** | Deletion/retention: `runs` is immutable (R6.12, trigger), so a user cannot delete a route. Is a right-to-erasure path needed? | **[S5-A-3]** Out of scope for Sprint 5. Note: any future deletion needs an explicit, audited exception to `runs_immutable()` (e.g. a route-only redaction), decided by the PO. |
| **S5-Q-4** | Entry point: tap a "Run credit" row in the existing Points history, or build a dedicated run-history screen (with a new `GET /api/runs` list)? | **[S5-A-4]** **Points-history rows** (R12.11). No new list screen and no `GET /api/runs` list endpoint in Sprint 5. The only list endpoint touched is `GET /api/profile`, and it never returns `route_data` (R12.8). |
| **S5-Q-5** | Should the server cross-check the route against `distance_km` (anti-cheat)? | **[S5-A-5]** No. The route is display data only. It never changes points, the speed gate or idempotency (R12.6). |
| **S5-Q-6** | Another user's run: 403 or 404? | **[S5-A-6]** **404 `RUN_NOT_FOUND`**, byte-identical to a non-existent id, so run ids cannot be probed (same pattern as `VOUCHER_NOT_FOUND`). |
| **S5-Q-7** | Point cap and precision. | **[S5-A-7]** Max **2 000** points per route after client simplification; coordinates rounded to **6 decimals** (~0.11 m); `ts` integer epoch ms. Rationale in R12.5. |

---

<a id="s5-conventions"></a>
## S5.0 Conventions inherited (still binding)
- Everything in **S2.0**, **S3.0** and **S4.0** applies: `/api` base, JSON error envelope, identity only from `rr_session` via `requireSession` (sliding 24 h), never a `user_id` from body/query, idempotency key format and transport, ledger append-only, balance = `SUM(delta)` (server-authoritative).
- `schema.sql` stays idempotent and is applied by `ensureSchema()`; "migration" in this project means an idempotent block appended to `src/server/schema.sql` (the Sprint 3/4 `ALTER TABLE … ADD COLUMN IF NOT EXISTS` pattern). No migration tool is added.
- **Server changes in Sprint 5 are limited to:** `schema.sql` (one column + one CHECK), `validation.ts` (route validation), `runs.ts` (persist route; new `GET /:id`), `profile.ts` (ledger items gain `run`), `app.ts` (per-route JSON body limit for `/api/runs`). `point_ledger`, `redemptions`, `reward_items`, `users`, the ETL and `dw` are not touched. If Dev finds another server change necessary, stop and ask the BA/PO.
- UX components are presentational React 18 + TS + Tailwind, props and callbacks only, exported from `components/index.ts`. Leaflet code is never imported by `RunDetailModal`; it lives in a separately lazy-loaded `RunRouteMap` injected through a `mapSlot` (the S4 `LiveRunMap` pattern).
- **Bundle budget:** Leaflet/react-leaflet must not enter the entry chunk (AC-9.20 greps still apply). Entry chunk may grow by **≤ 8 kB** over the S4 figure (572.45 kB).

---

## Epic E12 — Historical Maps

### User stories (BA)
- **E12-S1**: As a runner, I want to open one of my past GPS runs and see the route I ran on a map, with where I started and finished.
- **E12-S2**: As a runner, I want to see that run's stats (date, distance, time, pace, points) next to the map.
- **E12-S3**: As a runner with older or manually logged runs, I want a clear message that no map exists for that run, instead of a blank or broken map.
- **E12-S4**: As a runner, I need to be sure no one else can see my routes.
- **E12-S5**: As a runner on a weak connection, I want saving a GPS run to stay reliable even though it now carries a route; a route problem must never cost me my points.

### Business rules (BA)
| ID | Rule | Source |
|---|---|---|
| R12.1 | **Column:** `runs.route_data JSONB NULL`, no default. `NULL` means "no route" (every pre-Sprint-5 run, every manual run, every GPS run saved without a route). There is **no backfill**: existing rows stay NULL, and the `runs_immutable()` trigger forbids setting it later. The route can only be written by the `INSERT` in `logRunInTransaction`. | User scope; R6.12 |
| R12.2 | **JSON shape (stored and returned):** an ordered JSON array, oldest first, of 2 … 2 000 objects with **exactly** the keys `lat`, `lng`, `ts`: `[{"lat":51.507351,"lng":-0.127758,"ts":1765263000123}, …]`. `lat` number in [-90, 90]; `lng` number in [-180, 180]; both rounded to 6 decimals; `ts` integer, epoch **milliseconds** UTC (the GPS fix timestamp, `GeoFix.timestamp`), **strictly increasing**. | User scope; **[S5-A-7]** |
| R12.3 | **Request field:** `POST /api/runs` accepts an optional body field `route_data` with the R12.2 shape. Absent or JSON `null` → stored as NULL. Any other value must pass R12.5 or the request is 400. The `Idempotency-Key` handling, all S2 fields and all S2 responses are unchanged. The POST **response does not echo** `route_data` (the `run` object keeps the exact S2 key set). | R9.2 (amended) |
| R12.4 | **Who sends it:** only the live GPS flow (`useLiveRun` / `LiveRunContainer`) sends `route_data`, built from the accepted track points (the same points drawn on the live map, R9.8/R9.9) and simplified by R12.5 before sending. If the simplified route has fewer than 2 points, the field is **omitted**. The manual `LogRunContainer` never sends it. | User scope |
| R12.5 | **Size control.** (a) **Client simplification** (`simplifyRoute`): Ramer–Douglas–Peucker on a local equirectangular projection (metres, relative to the first point) with tolerance **3 m**; if the result has > 2 000 points, double the tolerance and repeat (at most 8 times, i.e. up to 384 m); if still > 2 000, uniform decimation to 2 000. First and last points are always kept; order and `ts` are preserved; the algorithm is iterative (no recursion; tracks can reach 86 400 points). Then round `lat`/`lng` to 6 decimals. (b) **Server validation** (`validateRouteData` in `validation.ts`, constants `ROUTE_LIMITS = { min_points: 2, max_points: 2000, ts_tolerance_ms: 120000, coord_decimals: 6 }`): array; 2 … 2 000 elements; each a plain object with exactly `lat`, `lng`, `ts`; `lat`/`lng` finite JSON numbers in range (numbers as strings → 400); `ts` a JSON integer, strictly greater than the previous `ts`, and within `[started_at_ms − 120 000, started_at_ms + duration_seconds × 1000 + 120 000]`. Failures → 400 `VALIDATION_ERROR` with `fields.route_data` (one message, e.g. "Route can have at most 2000 points."), collected together with the S2 field errors. The server stores the validated array with `lat`/`lng` re-rounded to 6 decimals and nothing else. (c) **Body limit:** `POST /api/runs` gets its own JSON parser with limit **256 kb**, mounted before the global `express.json({ limit: '32kb' })` (body-parser skips an already-parsed body); every other route keeps 32 kb. Worst case 2 000 points ≈ 110 kB. Over 256 kb → existing 413 `PAYLOAD_TOO_LARGE`. nginx `client_max_body_size 3m` already covers it. | User scope; `app.ts`; **[S5-A-7]** |
| R12.6 | **Route never affects credit or idempotency.** Points, the 25 km/h gate (R6.3), the time window and the duplicate guard ignore the route. For R6.8, "same payload" stays **distance_m + duration_seconds + started_at only**: a same-key replay with a different or missing `route_data` returns the **original** run (200, `replayed: true`) and does not change the stored route. A request rejected for its route persists nothing and does not consume the key (R6.4). | R6.4, R6.8; **[S5-A-5]** |
| R12.7 | **Route fallback (no lost runs):** if a live-run POST that carried `route_data` gets **413 `PAYLOAD_TOO_LARGE`**, or **400 `VALIDATION_ERROR` whose `fields` has only the key `route_data`**, the client immediately re-sends **once** with the **same idempotency key** and the same S2 fields, with `route_data` omitted. (Legal because the rejected request consumed nothing.) The result of that request is handled exactly as today. Any other 400 stays terminal as in R9.15. | R6.4; R9.13 |
| R12.8 | **List endpoints never carry routes.** No list response (today: `GET /api/profile`) may include `route_data` or any coordinate. The only response that contains `route_data` is `GET /api/runs/:id`. SQL for lists must not select the column (use `route_data IS NOT NULL` for a flag). | User scope |
| R12.9 | **Ownership:** `GET /api/runs/:id` returns a run only if `runs.user_id` = the session user, in **one** query (`WHERE id = $1 AND user_id = $2`). Not found, not owned, and malformed ids all return the same **404 `RUN_NOT_FOUND`** body. No admin override. | CLAUDE.md sessions; **[S5-A-6]** |
| R12.10 | **Pending runs stay coordinate-free:** `pendingRun.ts` is unchanged (it already rebuilds entries from the three S2 fields only). The frozen route is held **in memory** for the in-session retries and "Try again" (same key, same body, R9.13). "Save now" of a stored pending run sends no `route_data`. | **[S5-A-2]** |
| R12.11 | **Entry point:** in the Dashboard's Points history, a `run_credit` row whose ledger item has `run != null` opens that run's detail. Other rows are unchanged and not interactive. | **[S5-A-4]** |
| R12.12 | **Map:** reuses react-leaflet/leaflet and `MAP_TILES` (https OSM, attribution always visible, S4-Q-3). The view fits the route bounds (padding 24 px, max zoom 17). Start and finish markers are `CircleMarker`s (no PNG icons) with permanent text tooltips "Start" and "Finish". Tile requests reveal the area of the route to the OSM tile servers (already accepted in S4-Q-3). | S4 dependency notes; R9.21 |
| R12.13 | **Copy changes (privacy honesty):** E9 explainer: replace "your route stays on your phone; we only save distance, time and start time" with **"When you finish, we save your distance, time and a simplified map of your route to your account, so you can view it later."** The LiveRun success state adds one line: "Route saved. View it from Points history." (only when the POST carried a route and returned 201/200). | **[S5-A-1]** |

### API contract (BA)

**POST `/api/runs`** (cookie `rr_session`): S2 contract plus the optional field:
```json
{ "distance_km": 5.25, "duration_seconds": 1800, "started_at": "2026-12-05T07:30:00+01:00",
  "idempotency_key": "3b0e6f0c-6c1e-4f0a-9a52-8f9d3c1b2e77",
  "route_data": [ {"lat":51.507351,"lng":-0.127758,"ts":1764916200412},
                  {"lat":51.507402,"lng":-0.127690,"ts":1764916203398} ] }
```
Responses: exactly the S2 table (201, 200 replay, 400, 401, 409, 422, 500), plus 413 `PAYLOAD_TOO_LARGE` above 256 kb. `400 VALIDATION_ERROR` may now contain `fields.route_data`. Response bodies unchanged (no `route_data`).

**GET `/api/runs/:id`** (cookie `rr_session`; new)
```json
200 OK   Cache-Control: private, no-store
{ "run": {
    "id": 7, "distance_km": 5.25, "duration_seconds": 1800,
    "started_at": "2026-12-05T06:30:00.000Z", "points_awarded": 105,
    "ledger_id": 58, "created_at": "2026-12-06T10:00:00.000Z",
    "has_route": true,
    "route_data": [ {"lat":51.507351,"lng":-0.127758,"ts":1764916200412}, … ] } }
```
- `has_route` = `route_data IS NOT NULL`. For a legacy/manual run: `"has_route": false, "route_data": null` (200, not 404).
- `:id` must match `^[1-9][0-9]{0,9}$` and be ≤ 2 147 483 647; otherwise 404 (never a 500 from an int overflow).
- No onboarding check (read-only).

| Status | code | When |
|---|---|---|
| 200 | – | Run exists and belongs to the session user |
| 401 | `UNAUTHENTICATED` | No/invalid/expired `rr_session` (checked before the id) |
| 404 | `RUN_NOT_FOUND` ("Run not found.") | Unknown id, another user's run, or malformed id. Identical body in all three cases. |
| 500 | `INTERNAL_ERROR` | Unexpected (global handler; no stack) |

**GET `/api/profile`** (existing; additive change): each `ledger.items[]` gains `"run": { "id": 7, "has_route": true } | null`. It is non-null only for `run_credit` rows that have a `runs` row (`LEFT JOIN runs ru ON ru.ledger_id = pl.id`; select `ru.id`, `ru.route_data IS NOT NULL`, never `ru.route_data`). Seed/demo `run_credit` rows with no `runs` row → `null`.

### DB changes (append to `src/server/schema.sql`, after the `runs` block; idempotent; names are exact, QA checks them)
- `ALTER TABLE runs ADD COLUMN IF NOT EXISTS route_data JSONB NULL CONSTRAINT runs_route_data_chk CHECK (…)`, where the CHECK is: `route_data IS NULL OR CASE WHEN jsonb_typeof(route_data) = 'array' THEN jsonb_array_length(route_data) BETWEEN 2 AND 2000 ELSE false END`. **The `CASE` is required:** PostgreSQL does not guarantee short-circuit `AND`, and `jsonb_array_length` raises on a scalar instead of failing the CHECK.
- Header comment: "E12 (Sprint 5): R12.1. Nullable, no default, no backfill (runs are immutable)."
- `ALTER TABLE … ADD COLUMN` fires no row triggers, so it works despite `runs_no_update_delete`. No index on `route_data` (it is only read by primary key).
- No other table changes.

---

### UX deliverables and acceptance criteria (UX)
Location: `src/client/components/Runs/` (the existing runs area inside `src/client/components/`), exported from `components/index.ts` (props types only for `RunRouteMap`).

1. **`RunDetailModal`** (`Runs/RunDetailModal.tsx`): presentational, built on `shared/Modal` (so the Sprint 4 hardware-back handling closes it). Proposed props (UX may refine; keep names stable once published):
   ```ts
   export type RunDetailStatus = 'loading' | 'ready' | 'error';
   export interface RunRoutePoint { lat: number; lng: number; ts: number }
   export interface RunDetail {           // GET /api/runs/:id → run
     id: number; distance_km: number; duration_seconds: number;
     started_at: string; points_awarded: number; created_at: string;
     has_route: boolean; route_data: RunRoutePoint[] | null;
   }
   export interface RunDetailModalProps {
     open: boolean;
     status: RunDetailStatus;
     run: RunDetail | null;                 // set when status = 'ready'
     errorKind: 'not-found' | 'generic' | null;   // set when status = 'error'
     mapSlot: ReactNode;                    // the lazy RunRouteMap (only when run.has_route); null otherwise
     onClose(): void;
     onRetry(): void;                       // only offered for errorKind 'generic'
   }
   ```
2. **States and copy** (each has a visible heading):
   - `loading`: skeleton for the map area and stats, `aria-busy="true"`, "Loading run…". No map slot rendered.
   - `ready` + route: map area (min height 240 px mobile, ~55% of the modal) showing `mapSlot`; stats panel below.
   - `ready` + no route (`has_route` false / `route_data` null): stats panel plus an `EmptyState`: title **"No route map for this run"**, description **"Routes are saved only for runs tracked with GPS in the latest version of the app. Manually logged and older runs don't have a map."** No map, no tile request.
   - `error` `not-found`: "This run isn't available." + Close only.
   - `error` `generic`: "We couldn't load this run." + **Try again** (→ `onRetry`) + Close.
3. **Stats panel** (all states with a run): start date and time in local time (`formatDateTime`), distance (`formatDistanceKm`), duration (`formatDuration`), average pace m:ss /km (`formatPace`; hidden if distance < 0.1 km), points "+N PTS". Reuse `shared/format.ts`; no new formatters unless missing.
4. **`RunRouteMap`** (`Runs/RunRouteMap.tsx`, imports react-leaflet, **only ever loaded lazily**, default export): props `route: RunRoutePoint[]`, `tileUrl?`, `attribution?` (defaults `MAP_TILES`), `className?`. Renders `TileLayer`, one `Polyline` of all points, a **Start** `CircleMarker` (green) at `route[0]` and a **Finish** `CircleMarker` (checkered/dark) at `route[last]`, each with a permanent `Tooltip` text label (colour is not the only signal), fits bounds on mount (R12.12). Pan/zoom allowed; `scrollWheelZoom` off; attribution visible. It imports `leaflet/dist/leaflet.css` (as `LiveRunMap` does).
5. **`LedgerList`**: new optional prop `onOpenRun?: (runId: number) => void`. When given, rows with `item.run` render as a button (whole row, ≥ 48 px touch target) with a trailing "View run" affordance and a small map icon if `run.has_route`; accessible name e.g. "Run credit, +105 PTS, view run". Without the prop, rendering is identical to today (existing tests stay green).
6. **Accessibility:** the map is `aria-hidden`; the stats panel is the accessible content; focus moves into the modal on open and returns to the ledger row on close; Escape and the X close it.
7. **Not in UX scope:** route replay/animation, elevation, splits, sharing/export, a run-history screen.

**UX acceptance criteria**
- **AC-12.U1** `RunDetailModal` renders each state above with the given copy; it makes no API call and imports nothing from `views/`, `api.ts` or react-leaflet (grep-checked).
- **AC-12.U2** In `ready` + route it renders `mapSlot`; in `loading`, `error` and no-route states it does not.
- **AC-12.U3** `onRetry` is reachable only for `generic` errors; `onClose` is called by X, Escape and backdrop.
- **AC-12.U4** `RunRouteMap` shows the polyline, "Start" and "Finish" labels and the OSM attribution.
- **AC-12.U5** `LedgerList` without `onOpenRun` renders exactly as before; with it, only rows with `run != null` are interactive.
- UX records props and design decisions in an "S5 UX notes" section of this file.

---

### Dev tasks and acceptance criteria (Dev)
**Start order:** (1) server: D12.1–D12.5; (2) client pure modules: D12.6–D12.7; (3) UI wiring after UX delivers: D12.8–D12.10.

| # | Task | Files |
|---|---|---|
| D12.1 | **Schema:** the DB block above, verbatim names. | `src/server/schema.sql` |
| D12.2 | **Validation:** `ROUTE_LIMITS`, `validateRouteData(raw, startedAtMs, durationSeconds) → { value: RoutePoint[] \| null } \| { error: string }` per R12.5(b); call it from `validateRunInput` so route errors are collected with the other fields (`RunInput` gains `route_data: RoutePoint[] \| null`). Time-window checks run only when `started_at` and `duration_seconds` are valid. | `src/server/validation.ts` |
| D12.3 | **Persist:** add `route_data` to the `INSERT` in `logRunInTransaction` (`$8::jsonb`, passing `JSON.stringify(value)` or NULL). Do **not** add it to `RUN_COLUMNS`, `toRun()`, `findRunByKey()` or `samePayload()` (R12.3, R12.6). | `src/server/runs.ts` |
| D12.4 | **Read endpoint:** `runsRouter.get('/:id', …)` per the contract (one ownership-scoped query, `Cache-Control: private, no-store`, 404 `RUN_NOT_FOUND` for every miss). Selects `RUN_COLUMNS, route_data`. | `src/server/runs.ts` |
| D12.5 | **Body limit + profile:** in `app.ts`, `app.use('/api/runs', express.json({ limit: '256kb' }))` **before** the global 32 kb parser (R12.5c). In `profile.ts`, add the `LEFT JOIN runs` and the `run` field (R12.8). | `src/server/app.ts`, `src/server/profile.ts` |
| D12.6 | **Track timestamps:** `TrackState` gains `route: RoutePoint[]`, appended with `{ lat, lng, ts: fix.timestamp }` in exactly the branches that append to `track` (invariant `route.length === track.length`). `toPayload` is **unchanged** (its key-set test stays green). | `src/client/liveRunTrack.ts` |
| D12.7 | **Simplification:** new pure module `src/client/routeSimplify.ts`: `simplifyRoute(points, maxPoints = 2000) → RoutePoint[]` (R12.5a) and `toRouteData(state) → RoutePoint[] \| null` (null if < 2 points). Constants `ROUTE_SIMPLIFY_TOLERANCE_M = 3`, `ROUTE_MAX_POINTS = 2000`, `ROUTE_COORD_DECIMALS = 6`. | new |
| D12.8 | **Send:** at Finish confirmation, freeze `route_data = toRouteData(track)` in memory next to the frozen payload and key (R9.13). `submitRun` gains an optional `routeData` argument and implements the R12.7 fallback (same key, one re-send without the route). `pendingRun.ts` unchanged; "Save now" passes no route (R12.10). `LogRunContainer` unchanged. Explainer and success copy per R12.13. | `views/useLiveRun.ts`, `views/runSubmit.ts`, `components/LiveRun/LiveRunScreen.tsx` (copy only) |
| D12.9 | **Detail container:** `src/client/views/RunDetailContainer.tsx` (props `runId: number \| null`, `onClose`). Fetches `GET /api/runs/:id` with `api()`; 401 → the existing session-expired handler; 404 → `errorKind 'not-found'`; network/5xx → `'generic'` (Try again refetches). Ignores stale responses when `runId` changes. `const RunRouteMap = lazy(() => import('../components/Runs/RunRouteMap'))`, rendered into `mapSlot` inside `<Suspense>` **only** when `run.has_route`. | new |
| D12.10 | **Wiring:** `LedgerItem` type gains `run: { id: number; has_route: boolean } \| null`; `DashboardView` passes `onOpenRun` to `LedgerList` and mounts `RunDetailContainer`. | `components/types.ts`, `views/DashboardView.tsx` |

**Dev acceptance criteria**
- **AC-12.D1** Only the server files listed in S5.0 changed; `runs.ts` still writes `point_ledger` only in the S2 INSERT (grep gate green); 08-runs passes unchanged.
- **AC-12.D2** `npm run typecheck`, `npm test`, `npm run build:client` and `npm run test:integration` pass; entry chunk ≤ 572.45 kB + 8 kB and contains no `leaflet` / `L.TileLayer`; `RunRouteMap` is in its own chunk.
- **AC-12.D3** Dev notes record: one example stored route (row count + byte size via `pg_column_size`), the measured body size of a 2 000-point POST, and the `simplifyRoute` output size for a 1-hour and a 3-hour synthetic track.

---

### QA acceptance criteria and test cases (QA)
New files: `tests/integration/13-run-routes.test.ts` (Sprint 1 harness, real PostgreSQL 16, no DB mocks); `tests/components/routeSimplify.test.ts` (node env); `tests/components/RunDetailModal.test.tsx` (jsdom; react-leaflet stubbed except in AC-12.21); additions to `liveRunTrack.test.ts`, `LogRunContainer.test.tsx` and a live-run container test. Remember O-3: tests touching `localStorage` under Node ≥ 25 need the in-memory Storage shim.

**Schema**
- **AC-12.1** `runs.route_data` is `jsonb`, nullable, no default; constraint `runs_route_data_chk` exists. Upgrade from a pre-S5 schema with existing runs: rows keep `route_data` NULL and every other column identical; `ensureSchema()` twice is a no-op.
- **AC-12.2** Direct SQL INSERTs: a JSON scalar, an object, `[]`, 1 element and 2 001 elements each fail with **`runs_route_data_chk`** (not "cannot get array length"); 2 and 2 000 elements succeed. `UPDATE runs SET route_data = …` → `RUN_IMMUTABLE`.

**Route saves and comes back intact**
- **AC-12.3** POST with a valid 50-point route → 201; response `run` has exactly the S2 key set (no `route_data`). `GET /api/runs/:id` → 200, `has_route: true`, `route_data` deep-equals the sent array (same order, same `ts`, `lat`/`lng` equal after 6-decimal rounding; sending 7-decimal values returns them rounded).
- **AC-12.4** POST without `route_data`, and with `route_data: null` → 201; GET → `has_route: false`, `route_data: null`.
- **AC-12.5** Validation (each → 400 `VALIDATION_ERROR` with `fields.route_data`, nothing persisted in `runs` or `point_ledger`, key not consumed: the same key then succeeds without a route): not an array; 1 point; 2 001 points; a missing key; an extra key (`alt`); `lat` 90.000001; `lng` -180.000001; `lat` as a string; `NaN`-like values; `ts` 1.5; equal consecutive `ts`; decreasing `ts`; first `ts` 121 s before `started_at`; last `ts` 121 s after the run end. Boundaries pass: exactly 2 and 2 000 points, `ts` exactly ±120 000 ms. A body with both a bad `distance_km` and a bad route returns both field errors.
- **AC-12.6** Idempotency: same key + same S2 fields + same route ×3 → one 201 then 200 replays, one `runs` row, one `run_credit`. Same key + same S2 fields + **different** route or **no** route → 200 replay and the stored route is unchanged. Same key + different distance → 422 `IDEMPOTENCY_KEY_MISMATCH` (S2 behaviour).
- **AC-12.7** Credit is unaffected: a run with a route gets exactly `floor(distance_m/50)` points; a route-carrying run above 25 km/h → 422 `SPEED_LIMIT_EXCEEDED`, nothing stored.

**Ownership**
- **AC-12.8** User B requesting user A's run id → **404 `RUN_NOT_FOUND`**; the response body is byte-identical to the one for a non-existent id and contains no route, distance or user data. B's own run → 200.
- **AC-12.9** No cookie, unknown cookie, expired session → 401 `UNAUTHENTICATED` (even for a valid id). Ids `abc`, `0`, `-1`, `1.5`, `01`, `2147483648`, `99999999999` → 404 (never 500).
- **AC-12.10** `GET /api/runs/:id` response has `Cache-Control` containing `no-store`. No query/body `user_id` changes the result.

**Legacy runs and lists**
- **AC-12.11** A run inserted before the migration (and a manual run) → GET 200 with `has_route: false`, `route_data: null`.
- **AC-12.12** `GET /api/profile`: `run_credit` items with a run have `run: { id, has_route }` with correct values; welcome-bonus, redemption, expiry and seed run_credit rows have `run: null`. The serialized response contains neither `"route_data"` nor `"lat"`/`"lng"`. (R12.8)

**Large routes**
- **AC-12.13** A 2 000-point route with max-length numbers (body > 32 kB, ≈ 110 kB) → 201, proving the per-route limit; GET returns all 2 000 points intact. A body > 256 kb → 413 `PAYLOAD_TOO_LARGE`, nothing persisted. `PATCH /api/profile` with a 40 kB body still → 413 (other routes keep 32 kb).
- **AC-12.14** GET of a 2 000-point route responds in < 500 ms (median of 5; note host load as in the S4 flakiness notes).
- **AC-12.15** `simplifyRoute` (unit): a 10 000-point straight line → 2 points (first and last); a noisy 86 400-point (24 h, 1 Hz) track → ≤ 2 000 points, first and last kept, `ts` strictly increasing, every coordinate has ≤ 6 decimals; every dropped point lies within the final tolerance of the simplified polyline; deterministic for the same input; < 2 points → `toRouteData` returns null; finishes in < 1 s for 86 400 points.
- **AC-12.16** `liveRunTrack`: `route.length === track.length` after every `addFix` in the existing fixtures; `route[i].ts` equals the accepted fix timestamp; `toPayload` key set unchanged.

**Client flows**
- **AC-12.17** Live run happy path: exactly one POST whose body keys are the four S2 keys **plus** `route_data` (≤ 2 000 points); header key = body key. A run whose track has < 2 points → no `route_data` key.
- **AC-12.18** Retries (`NETWORK_ERROR` ×2 then 201; and Try again) send identical bodies including the identical `route_data`. After any flow, no `localStorage` value contains `lat`, `lng` or a coordinate array; "Save now" of a pending run sends exactly the four S2 keys.
- **AC-12.19** Fallback (R12.7): first response 400 with `fields = { route_data }` → second POST with the same key and no `route_data` → success state. Same for 413. A 400 with `fields.distance_km` → terminal as before, no second POST.
- **AC-12.20** Manual `LogRunContainer` body keys are still exactly the four S2 keys (existing test).
- **AC-12.21** `RunDetailModal` / `RunDetailContainer`: loading → ready with route (map slot rendered; `RunRouteMap` loaded once); ready with null route → the no-route empty state copy and **no** map chunk loaded / no tile request; 404 → not-found copy without Try again; 500/network → generic copy, Try again refetches; 401 → session-expired handler called; `RunDetailModal` alone makes no fetch (spy on `fetch` = 0 calls). In a test that loads react-leaflet: Start and Finish labels and the "OpenStreetMap" attribution are present, and the polyline has `route.length` points.
- **AC-12.22** `LedgerList`: rows with `run` open the modal for that run id; rows without are not buttons; keyboard (Enter/Space) works; focus returns to the row on close; Android back closes the modal (S4 back-button behaviour).
- **AC-12.23** Explainer and success copy match R12.13; the old "your route stays on your phone" sentence appears nowhere in `src/client`.

**On-device (Android, manual; record device/OS/WebView):**
1. Real GPS run ≥ 1 km → Finish → Points history → open the run: the route matches the path run, Start/Finish markers in the right places, stats match the summary.
2. A 60+ minute run: saves first time; record the request size and point count (Dev logs or proxy).
3. Airplane mode at Finish → retries → force-close → reopen → Save now → the run is credited once and opens with the **no-route** state (S5-A-2).
4. Open an older (pre-Sprint-5) run and a manual run → no-route state, no map tiles requested.
5. Hardware back closes the modal, not the app.

### Edge cases (E12)
- Out-and-back or loop route: Start and Finish markers overlap; Finish is drawn on top; both labels stay readable (tooltip offset).
- Re-anchor jumps (R9.9) and screen-lock gaps appear as straight segments in the stored route; this is expected and matches the distance accounting.
- A run spanning the antimeridian: Leaflet draws a long line across the map; accepted (rare), no special handling.
- `ts` from a device whose GPS clock differs from the system clock by > 120 s → route rejected → R12.7 fallback saves the run without a route.
- A run credit whose `runs` row is missing (seed/demo) → `run: null`, row not clickable.
- The user's session expires while the modal is open → the next fetch gets 401 → normal logout flow.
- Very old app builds (Sprint 4) keep posting without `route_data` → stored NULL; no breakage.

<a id="s5-privacy"></a>
### S5 Privacy notes
- Simplified GPS routes (≤ 2 000 points, ~0.11 m precision, with timestamps) are now stored on the server per run and readable only by the owner (R12.9). They can reveal home/work locations. Server-side storage approved by the PO, 2026-12-09 (S5-Q-1); deletion is not possible while `runs` is immutable (S5-Q-3).
- Routes never appear in list responses, logs or `localStorage`. Dev must not log request bodies of `POST /api/runs`.
- Map tiles still reveal the viewed area and IP to the OSM tile servers (S4-Q-3).

### Out of scope for Sprint 5
- A run-history screen and a `GET /api/runs` list endpoint (S5-Q-4); route replay/animation, splits, elevation, heatmaps; GPX/route export or sharing; route editing or deletion (S5-Q-3); an opt-out setting (S5-Q-1); server-side route anti-cheat (S5-Q-5); storing routes in `localStorage` (S5-Q-2); backfilling routes for existing runs (impossible: immutable rows, no data); offline tile caching; a "View route" button on the post-run summary.
- Any new dependency.

### S5 Definition of Done
- [ ] AC-12.1 – AC-12.23 pass; UX AC-12.U1 – U5 met; Dev AC-12.D1 – D3 recorded; on-device checks 1–5 recorded.
- [ ] Sprint 1–4 suites green (161 integration + 132 component baseline), stable over 3 runs.
- [ ] Server changes limited to S5.0; ledger/runs grep gates clean; entry-chunk budget met.
- [x] PO answers S5-Q-1 (approved, 2026-12-09).
- [ ] PO answers (or explicitly accepts the defaults for) S5-Q-2 … S5-Q-7.

Decisions and assumptions: **S5-A-1** server-side routes (PO approved 2026-12-09), no opt-out, copy updated; **S5-A-2** no route in `localStorage`; **S5-A-3** no deletion path; **S5-A-4** entry via Points-history rows, no list endpoint; **S5-A-5** route is display-only and excluded from payload equality; **S5-A-6** 404 for another user's run; **S5-A-7** 2 000-point cap, 6 decimals, epoch-ms `ts`, 3 m RDP tolerance, 256 kb body limit on `/api/runs`.

---
*Sprint 5 spec by BA, 2026-12-09. Status now: **READY FOR QA** (see the header table). Original status: READY FOR UX + DEV (backend). Dev: server D12.1–D12.5 first, then D12.6–D12.7; UI wiring D12.8–D12.10 after UX delivers `RunDetailModal`, `RunRouteMap` and the `LedgerList` prop. Then QA.*

---

<a id="s5-dev-notes"></a>
## S5 Dev notes: backend, client pure modules and UI wiring (D12.1 – D12.10)
**Dev, 2026-12-09. Status: D12.1 – D12.10 DONE (not committed). AC-12.D1 – D3 recorded. Next: QA.** PO decision used: S5-Q-1 approved; S5-Q-2 … Q-7 = BA defaults. No new dependency; no server change in the wiring pass.

| # | Status | Notes |
|---|---|---|
| D12.1 | Done | `src/server/schema.sql`: idempotent block "E12 (Sprint 5): run routes" right after the `runs` trigger block. `ALTER TABLE runs ADD COLUMN IF NOT EXISTS route_data JSONB NULL CONSTRAINT runs_route_data_chk CHECK (route_data IS NULL OR CASE WHEN jsonb_typeof(route_data) = 'array' THEN jsonb_array_length(route_data) BETWEEN 2 AND 2000 ELSE false END)`. No default, no backfill, no index. `runs_immutable()` and both triggers untouched. |
| D12.2 | Done | `src/server/validation.ts`: `ROUTE_LIMITS`, `RoutePoint`, `validateRouteData(raw, startedAtMs \| null, durationSeconds \| null)`. Called from `validateRunInput`; `RunInput.route_data: RoutePoint[] \| null`. One message per failure in `fields.route_data`, collected with the S2 field errors. The ts window is checked only when `started_at` and `duration_seconds` are valid. Output rebuilt from `lat`/`lng`/`ts` only, with lat/lng re-rounded to 6 decimals (`-0` → `0`). `ts` must be a safe integer. |
| D12.3 | Done | `src/server/runs.ts`: `route_data` is `$8::jsonb` in the runs INSERT only (`JSON.stringify(value)` or NULL). Not in `RUN_COLUMNS`, `toRun()`, `findRunByKey()` or `samePayload()`. The POST response key set and replays are unchanged. |
| D12.4 | Done | `runsRouter.get('/:id')`: `requireSession` (401 first) → id must match `^[1-9][0-9]{0,9}$` and be ≤ 2 147 483 647 → one query `SELECT RUN_COLUMNS, route_data FROM runs WHERE id = $1 AND user_id = $2`. Every miss throws the same `404 {"error":"Run not found.","code":"RUN_NOT_FOUND"}`. `Cache-Control: private, no-store` is set on 200 **and** 404. Response: `toRun()` + `has_route` + `route_data`. |
| D12.5 | Done | `app.ts`: `app.use('/api/runs', express.json({ limit: '256kb' }))` before the global 32 kb parser (body-parser 2.4.0 skips via `onFinished.isFinished(req)`). `profile.ts`: `LEFT JOIN runs ru ON ru.ledger_id = pl.id`, selects `ru.id` and `ru.route_data IS NOT NULL` only; each item gains `run: {id, has_route} \| null`. |
| D12.6 | Done | `src/client/liveRunTrack.ts`: `RoutePoint` type; `TrackState.route` is appended `{lat, lng, ts: fix.timestamp}` in the same three branches that append to `track` (first anchor, re-anchor, normal/gap segment). `toPayload` is unchanged. |
| D12.7 | Done | New `src/client/routeSimplify.ts`: `simplifyRoute(points, maxPoints = 2000)` (iterative RDP, point-to-segment distance on a local equirectangular projection; tolerances 3, 6 … 384 m = 8 passes; then uniform decimation; first/last kept; 6-decimal rounding) and `toRouteData(state)` (null if < 2 points). Constants `ROUTE_SIMPLIFY_TOLERANCE_M`, `ROUTE_MAX_POINTS`, `ROUTE_COORD_DECIMALS`, `ROUTE_SIMPLIFY_MAX_PASSES`. Imported only by `useLiveRun` (lazy `LiveRunContainer` chunk). |
| D12.8 | Done | `views/runSubmit.ts`: `submitRun(payload, key, opts, routeData = null)` (LogRunContainer still calls it with 3 args → exactly the four S2 keys) and `submitRunWithRoute(payload, key, routeData, opts) → { result, routeSaved } \| null`. `route_data` is added to the body only when `routeData` has ≥ 2 points. R12.7: `isRouteOnlyRejection(err)` = status 413 (any body, so an HTML 413 from a proxy counts too) or 400 `VALIDATION_ERROR` whose `fields` has exactly the one key `route_data`; then ONE re-send with the same key and the same S2 body, no `route_data` (network retries of that re-send use the normal 3-attempt loop, same key). Any other failure throws as before (a 400 with `fields.distance_km` + `route_data` is terminal). `views/useLiveRun.ts`: at Finish `frozenRef = { payload, key, routeData: toRouteData(track) }` (in memory only); retries and Try again resend the identical body. After a route rejection the frozen route is dropped (`onRouteRejected`), so a later Try again of the same run goes without it. `onSavePending` freezes `routeData: null` (S5-A-2). New state `routeSaved` (reset with the run) = `outcome.routeSaved`, returned in `screen` → `LiveRunScreen.routeSaved`: true only when the successful POST carried the route; false after the fallback and for Save now. `pendingRun.ts`, `toPayload`, `LogRunContainer` and `LiveRunScreen` unchanged by Dev (copy was done by UX). |
| D12.9 | Done | New `src/client/views/RunDetailContainer.tsx` (named + default export; props `runId: number \| null`, `onClose`). `api('/api/runs/:id')`: in flight → `loading`; 200 with `run.id === runId` → `ready`; `ApiFailure` 404 → error `not-found` (Close only); anything else (network, 5xx, malformed 200) → error `generic`, Try again refetches. 401 goes through `api()`'s session-expired handler (then `generic` until the app unmounts). A request counter drops stale responses (runId change, close, unmount); closing resets the state, so a re-open never flashes the previous run. `RunRouteMap = lazy(() => import('../components/Runs/RunRouteMap'))` inside `<Suspense fallback={<RunRouteMapFallback />}>`, rendered into `mapSlot` only for `ready` + `has_route` + non-empty `route_data`. |
| D12.10 | Done | `views/DashboardView.tsx`: `LedgerList onOpenRun={openRun}`; `RunDetailContainer` is itself **`React.lazy`** (see deviation 1), mounted on the first open and kept mounted. Focus returns to the row on close (`shared/Modal` restores the opener) and Android back closes the modal (`backButton.ts` → synthetic Escape on the top `aria-modal` dialog); both covered by tests. `LedgerItem.run` stays **optional** (UX deviation 1 kept); `ProfilePayload.ledger.items` is `LedgerItem[]`, so the server's `run` field flows through unchanged. |

**Logging / privacy:** no code logs `POST /api/runs` bodies (no request logger exists; `runs.ts` logs only the rollback error object on a 500, which never contains the body). `route_data` appears only in the `GET /api/runs/:id` response.

**AC-12.D1:** server changes are limited to the S5.0 list (`schema.sql`, `validation.ts`, `runs.ts`, `profile.ts`, `app.ts`). `runs.ts` writes `point_ledger` only in the S2 run_credit INSERT (grep: one `INSERT INTO point_ledger`). 08-runs passes unchanged.

**AC-12.D2 (backend pass, superseded below):** `npm run typecheck` clean; `npm test` 132/132; `npm run test:integration` 161/161; entry chunk 572.45 kB.

**AC-12.D2 — MET (UI wiring pass, 2026-12-09):**
- `npm run typecheck`: clean (client, server, scripts).
- `npm test`: **173/173**, 10 files, 3 runs, all green (150 before this pass + 10 `LiveRunRoute.test.tsx` + 13 `RunDetailContainer.test.tsx`).
- `npm run test:integration`: **161/161**, 11 files, 3 of 3 runs green (PG 16, `rr-qa-pg`; 100 s / 92 s / 96 s). The only stderr lines are the expected `[runs]` / `[redeem] rolled back` logs from the QA fault-injection tests. No S5 integration suite yet (`13-run-routes.test.ts` is QA's).
- `npm run build` (server + client): succeeds. **Entry chunk `index-*.js` 577.97 kB** (gzip 149.99 kB) = **+5.52 kB** over 572.45 kB (budget + 8 kB). Breakdown (sourcemap attribution): about +4.9 kB comes from the UX `LedgerList` run-row branch and `MapIcon`, about +0.6 kB from the Dashboard wiring and `runSubmit`. `RunDetailContainer-*.js` 9.86 kB (container + `RunDetailModal`) and `RunRouteMap-*.js` 3.61 kB are separate chunks; Leaflet is in the shared `TileLayer-*.js` chunk (154.15 kB, also used by `LiveRunMap`), referenced only from the two lazy map chunks. Grep of the entry chunk: `leaflet` 0, `L.TileLayer` 0, `_leaflet_` 0. `routeSimplify` is in `LiveRunContainer-*.js` (68.82 kB), not in the entry.
- Without deviation 1 the entry was **587.19 kB (+14.74 kB, over budget)**: Vite emits `RunDetailModal` as about 8 kB in the entry.

**Wiring tests (new):**
- `tests/components/LiveRunRoute.test.tsx` (real `useLiveRun` + `runSubmit` + `api()`, fake GeoSource and fetch, `LiveRunMap` stubbed): happy path body = S2 keys + `route_data` (ordered, 6 decimals, integer `ts`), header key = body key, "Route saved" line shown; the pending entry has only the S2 payload + key; NETWORK_ERROR ×2 → identical bodies incl. route; 2-point track; `< 2` points → no key; R12.7 fallback for a 400 `{route_data}` and for a 413 (2nd POST same key, no route, no "Route saved" line); 400 with `distance_km` + `route_data` → terminal, 1 POST; fallback re-send 500 → Try again goes without the route, same key; `isRouteOnlyRejection` table; Save now → exactly the four S2 keys + the stored key, `routeSaved` false; no `localStorage` value contains `lat`/`lng`/`route_data`.
- `tests/components/RunDetailContainer.test.tsx` (real `api()`, fetch stubbed, `RunRouteMap` module mocked with a load counter): no-route → empty state and the map chunk **not loaded**; with route → map slot gets all points, chunk loaded once (also after switching runs); 404 → not-found, no Try again; 500 / network / malformed 200 → generic, Try again refetches; 401 → session-expired handler; stale response ignored; `runId null` → no request. DashboardView: only rows with `run` are buttons; click/Enter opens `GET /api/runs/7`; Escape and Android back (`handleBackButton()` → `'dialog'`) close it and focus returns to the row. Source guard: `RunRouteMap` and `RunDetailContainer` are only `lazy()`-imported; no `leaflet` import in DashboardView, `components/index.ts` or `RunDetailModal`.

**AC-12.D3 measurements** (temporary Dev smoke test against `rr_test`, deleted after the run; QA still owns `13-run-routes.test.ts`):
- Stored route, 2 000 points with max-length coordinates (`-89.123456`, `-179.123456`): `jsonb_array_length` = 2 000, `octet_length(route_data::text)` = 123 556 B, `pg_column_size(route_data)` = **26 820 B** (TOAST-compressed; the synthetic data is very regular, so real tracks will compress less).
- Body size of that 2 000-point POST: **111 712 B** (≈ 109 kB; above 32 kb, below 256 kb) → 201. GET of it took 10 ms. A body > 256 kb → 413 `PAYLOAD_TOO_LARGE`. `PATCH /api/profile` with a 40 kB body → 413.
- `simplifyRoute` on synthetic 1 Hz noisy tracks (≈ 3 m/s, ±2 m noise): 1 h 3 600 → **424 points / 22 395 B**; 3 h 10 800 → **1 358 points / 71 695 B**; 24 h 86 400 → 1 215 points / 64 109 B (tolerance doubled) in 47 ms.
- The smoke test also confirmed: CHECK rejections by `runs_route_data_chk` for scalar/object/`[]`/1/2 001 elements; `UPDATE` → `RUN_IMMUTABLE`; a 7-decimal round trip comes back rounded; null or absent route → `has_route:false`; the AC-12.5 validation list → 400 with only `fields.route_data` and the key not consumed; ±120 000 ms boundaries pass; a same-key replay with a different or missing route → 200 and the stored route is unchanged; a route plus > 25 km/h → 422; another user's id, malformed ids and an unknown id return byte-identical 404s; 401 without or with a bad cookie; profile has no `route_data`/`lat`/`lng`, and `run` is correct for run credits and null for the welcome bonus.

**Spec notes / deviations:**
- None in the server contract. One clarification: `Cache-Control: private, no-store` is also sent on the 404 (the spec only requires it on 200; it does no harm and keeps the miss responses identical).
- `simplifyRoute` clamps `maxPoints` to ≥ 2. For input of ≤ 2 points it only rounds.
- The R12.7 fallback resend and the frozen `route_data` are done in D12.8 (wiring pass, above).

**Deviations in the wiring pass (D12.8 – D12.10):**
1. **`RunDetailContainer` is lazy-loaded by `DashboardView`** (not only `RunRouteMap`). Reason: the entry-chunk budget (AC-12.D2). With a static import the entry was 587.19 kB (+14.74 kB); lazy it is 577.97 kB (+5.52 kB). Effect: the first "View run" tap downloads a 9.86 kB chunk (2.5 kB gzip) before the modal opens. While that chunk loads nothing is shown (`Suspense fallback={null}`), and Android back during that short window falls through to minimise. Leaflet is one more lazy level down, as specified.
2. **Try again after a route rejection goes without the route.** R12.7 says one re-send without the route. If that re-send then fails (network / 5xx), the frozen route is already dropped, so a later Try again of the same run sends only the S2 fields. Resending a route the server already rejected would only fail again.
3. **Any 413 triggers the fallback**, whatever the body code: an HTML 413 from a proxy parses as `INTERNAL_ERROR`. The spec names `413 PAYLOAD_TOO_LARGE`; checking the status is the robust reading.
4. `submitRun` keeps its S2 signature, with `routeData` as an optional 4th argument; the route-aware path and its `routeSaved` flag live in the new `submitRunWithRoute`. No other spec deviation; `toPayload`'s key set and `pendingRun.ts` are untouched.
5. A malformed 200 (no `run`, or another id) is shown as the generic error.
6. Server: **no change in the wiring pass**; no server bug found.
- Environment: Docker Desktop and the existing `rr-qa-pg` container were started to run the integration suite.

---

<a id="s5-ux-notes"></a>
## S5 UX notes: RunDetailModal, RunRouteMap, LedgerList.onOpenRun, R12.13 copy
**UX, 2026-12-09. Status: DONE (not committed). Dev can start D12.8 – D12.10.** No new dependency. UX had no shell in this session, so **`npm run typecheck` / `npm test` were NOT run by UX**: Dev please run both before wiring and report.

| AC | Status | Where |
|---|---|---|
| AC-12.U1 | Met (tests pass 2026-12-09) | `Runs/RunDetailModal.tsx`; copy in exported `RUN_DETAIL_COPY`. Imports only `shared/*`, `types`, React. A source-grep test asserts no `views/`, `api`, `leaflet` import. |
| AC-12.U2 | Met (tests pass 2026-12-09) | `mapSlot` is rendered only for `status 'ready'` + `run.has_route && run.route_data != null`. |
| AC-12.U3 | Met (tests pass 2026-12-09) | Try again (→ `onRetry`) only for `errorKind 'generic'`; X / Escape / backdrop / footer Close → `onClose` (Android back = synthetic Escape via `backButton.ts`). |
| AC-12.U4 | Met (tests pass 2026-12-09; react-leaflet stubbed) | `Runs/RunRouteMap.tsx`. The real-Leaflet render check stays with QA (AC-12.21). |
| AC-12.U5 | Met (tests pass 2026-12-09) | `Dashboard/LedgerList.tsx`: without `onOpenRun` the non-run branch is byte-identical; a test compares `innerHTML` with a pre-S5 item list. |

**Files**
- New: `src/client/components/Runs/RunDetailModal.tsx` (`RunDetailModal`, `RunStatsPanel`, `RunRouteMapFallback`, `RUN_DETAIL_COPY`), `src/client/components/Runs/RunRouteMap.tsx` (Leaflet; default export, lazy only), `src/client/components/shared/MapIcon.tsx`.
- Changed: `components/types.ts` (`RunRoutePoint`, `RunDetail`, `RunDetailStatus`, `RunDetailErrorKind`, `LedgerRunRef`, `LedgerItem.run?`), `components/constants.ts` (`RUN_ROUTE_MAP`), `components/Dashboard/LedgerList.tsx` (`onOpenRun?`), `components/LiveRun/LiveRunScreen.tsx` (R12.13 copy + `routeSaved?` prop), `components/index.ts` (exports; **only the props type** of `RunRouteMap`), `components/README.md`.
- Tests: `tests/components/RunDetailModal.test.tsx` (modal states, close paths, no fetch, import grep, LedgerList U5 + focus return, R12.13 copy incl. a scan of `src/client` for "route stays on your phone"), `tests/components/RunRouteMap.test.tsx` (react-leaflet stubbed).

**Props (stable from now on)**
```ts
// types.ts
interface RunRoutePoint { lat: number; lng: number; ts: number }
interface RunDetail extends LoggedRun { has_route: boolean; route_data: RunRoutePoint[] | null }   // = GET /api/runs/:id → run
type RunDetailStatus = 'loading' | 'ready' | 'error';
type RunDetailErrorKind = 'not-found' | 'generic';
interface LedgerRunRef { id: number; has_route: boolean }
interface LedgerItem { …; run?: LedgerRunRef | null }

// Runs/RunDetailModal.tsx
interface RunDetailModalProps {
  open: boolean; status: RunDetailStatus; run: RunDetail | null; errorKind: RunDetailErrorKind | null;
  mapSlot: ReactNode; onClose: () => void; onRetry: () => void;
}
// Runs/RunRouteMap.tsx (default export)
interface RunRouteMapProps { route: RunRoutePoint[]; tileUrl?: string; attribution?: string; className?: string }
// Dashboard/LedgerList.tsx
interface LedgerListProps { …; onOpenRun?: (runId: number) => void }
// LiveRun/LiveRunScreen.tsx
interface LiveRunScreenProps { …; routeSaved?: boolean }
```

**Wiring sketch for Dev (D12.9 / D12.10 / D12.8)**
```tsx
const RunRouteMap = lazy(() => import('../components/Runs/RunRouteMap'));
<RunDetailModal open={runId != null} status={status} run={run} errorKind={errorKind} onClose={onClose} onRetry={refetch}
  mapSlot={run?.has_route && run.route_data ? <Suspense fallback={<RunRouteMapFallback />}><RunRouteMap route={run.route_data} /></Suspense> : null} />
<LedgerList items={p.ledger.items} status="ready" onOpenRun={setOpenRunId} />
<LiveRunScreen … routeSaved={postCarriedRoute && succeeded} />   // false after the R12.7 fallback and for "Save now"
```

**Design decisions**
- Modal: `shared/Modal` size `lg` (bottom sheet on mobile). Each state's heading is the dialog title: "Loading run…", "Run on {Dec 5, 2026}", "This run isn't available.", "We couldn't load this run.". Footer: Close in every state; generic error adds Try again (primary).
- Map area: `h-[45dvh] min-h-[240px] max-h-[28rem]`, rounded, `relative isolate` (keeps Leaflet's pane z-indexes below the modal's X), wrapped in `aria-hidden="true"`. `RunRouteMap` sets `keyboard={false}`, `zoomControl={false}` (pinch/double-tap/drag still work), `scrollWheelZoom={false}` and puts `tabindex="-1"` on the attribution links, so nothing focusable sits inside the aria-hidden area. The attribution stays visible and clickable.
- Fit: `MapContainer bounds` + `boundsOptions { padding: [24, 24], maxZoom: 17 }` (constants `RUN_ROUTE_MAP`); bounds computed in JS (no `leaflet` value import is needed besides react-leaflet).
- Markers: Start = green `#059669` filled circle with a white ring; Finish = dark `#0f172a` circle with a dashed white ring (a "checkered" hint; no PNG). Both have permanent text tooltips; Start points left and Finish right, so a loop / out-and-back keeps both labels readable; Finish is drawn after Start (on top).
- Stats (`RunStatsPanel`, reusable): Started (`formatDateTime`, local), Distance, Duration, Avg pace (`formatPace(round(duration/distance))`, hidden < 0.1 km), Points "+N PTS".
- No-route: stats first, then a dashed-border `EmptyState` with the map icon and the exact spec copy.
- LedgerList: a run row is one `<button type="button">` covering the whole row (`min-h-12`, ≥ 48 px), with the points and a trailing "View run ›" (map icon only when `run.has_route`). Accessible name `"{label}, {+N} PTS, view run"`. Focus returns to the row on close (Modal restores the previously focused element).

**Deviations / notes**
1. `LedgerItem.run` is **optional** (`run?: … | null`) instead of D12.10's required field, so existing fixtures and tests keep compiling. Dev may keep it optional; the server always sends it.
2. `RunDetail` **extends `LoggedRun`**, so it also has `ledger_id` (the endpoint returns it). That is one field more than the BA's sketch.
3. `status 'ready'` with `run === null`, or `status 'error'` with `errorKind === null`, renders the **generic** error (defensive).
4. Extra exports: `RunStatsPanel`, `RunRouteMapFallback`, `RUN_DETAIL_COPY`, `MapIcon`.
5. R12.13: the explainer bullet and the success line are in `LIVE_RUN_COPY.routeExplainer` / `.routeSaved`. The success line is driven by the new `routeSaved?: boolean` prop. Dev decides its value in D12.8. Neither the confirm-finish dialog nor `pendingRun` copy changed, since the spec asks for neither. The old S4 copy table rows (E9 UX note 3, "S4 UX notes" explainer row) are left as history; S5 Supersessions already overrides them.
6. AC-12.U4 test stubs react-leaflet (jsdom has no layout/canvas, and Leaflet clips a 0×0 map). `RunRouteMap` exposes `data-route-points` on its wrapper so QA can assert the point count in the real-Leaflet test.

---

<a id="s5-qa-results"></a>
### S5 QA results (2026-12-09)

**Status: QA PASSED.** There are no defects and 4 informational observations below. **Next: PO sign-off and the on-device checks 1–5.** These checks are manual because QA could not run a device. The PO signs off; QA does not.

Environment: the existing `rr-qa-pg` container (PostgreSQL 16, `127.0.0.1:55432/rr_test`, the default in `vitest.integration.config.ts`). No DB mocks. Node v26.14.0 on this host (see S4 O-3). **Application code was not changed. Nothing was committed.** The new test files were type-checked ad hoc with `tsc --strict`: clean. `tests/` is still outside every tsconfig.

#### Files added / changed (tests only)
| File | Tests | What |
|---|---|---|
| `tests/integration/13-run-routes.test.ts` (new) | 37 | E12 server, AC-12.1 – AC-12.14. Also the server half of AC-12.19: the **real** client `submitRunWithRoute` (`views/runSubmit.ts`) runs against the real server. `fetch` is wrapped only to point `API_BASE` at the test server and add the cookie. |
| `tests/components/LiveRunRoute.test.tsx` (extended) | 10 Dev + **13 QA** | Adds a "QA: R12.7 fallback edge cases and routeSaved" block (below). |
| `tests/components/RunRouteMapLeaflet.test.tsx` (new, jsdom) | 7 | AC-12.21 / AC-12.U4 with **real** react-leaflet 4.2.1 + leaflet 1.9.4. Two test-only shims are installed before Leaflet loads: `SVGSVGElement.createSVGRect`, so Leaflet uses its SVG renderer, and a 400×300 `clientWidth`/`clientHeight`. No network is used; jsdom does not fetch `<img>` tiles. |
| `tests/components/routeSimplify.test.ts` (new, node) | 11 | AC-12.15 `simplifyRoute` / `toRouteData` and AC-12.16 the `route` mirror in `liveRunTrack.addFix`. The spec files list had no test file for these yet. |

#### Commands (actual results)
| Command | Before (Dev baseline) | After (QA) |
|---|---|---|
| `npm run typecheck` | pass | **pass** (3 tsconfigs) |
| `npm test` | 10 files, 173/173 | **12 files, 204/204**, green on **3 consecutive runs** (173 + 13 LiveRunRoute QA + 7 RunRouteMapLeaflet + 11 routeSimplify) |
| `npm run test:integration` | 11 files, 161/161 | **12 files, 198/198**, green on **3 of 3 runs** (119 s / 106 s / 106 s). Per file: 01 2, 02 5, 03 12, 04 9, 05 14, 06 8, 07 4, 08 28, 09 27, 10 19, 12 33, **13 37**. No flaky test. `08-runs` perf: median 20 ms, max 21 ms. |
| `npm run build` (server + client) | entry 577.97 kB | **pass. The entry chunk `index-CmGMeWxA.js` is 577.97 kB (gzip 149.99 kB)**, which is +5.52 kB over S4's 572.45 kB, within the 8 kB budget. Separate chunks: `RunDetailContainer-*.js` 9.86 kB, `RunRouteMap-*.js` 3.61 kB, `TileLayer-*.js` 154.15 kB (Leaflet), `LiveRunContainer-*.js` 68.82 kB. A grep of the entry for `leaflet`, `L.TileLayer`, `_leaflet_`, `simplifyRoute`, `routeSimplify` and `No route map for this run` gives 0 hits each. The entry CSS has 0 `leaflet` rules. The only reference to `TileLayer-*.js` from `RunDetailContainer-*.js` is the `__vite__mapDeps` preload list of `import("./RunRouteMap-*.js")`; its one static import is the entry. So Leaflet downloads only when a run with a route is opened. (The entry contains the `MAP_TILES` strings, `tile.openstreetmap` and `OpenStreetMap`, from `constants.ts`. That is data, not Leaflet code.) |

#### Results per area
- **Schema (AC-12.1, AC-12.2).** `route_data` is `jsonb`, `is_nullable YES`, no default. `runs_route_data_chk` is a `c` constraint whose definition has `route_data IS NULL`, the `CASE WHEN jsonb_typeof(route_data) = 'array'`, `>= 2`, `<= 2000` and `ELSE false`. There is no index on `route_data`, and the triggers are still `runs_no_truncate` and `runs_no_update_delete`. **`ensureSchema()` ×2 is a no-op.** Column info, every `runs` constraint definition, attribute order, indexes, triggers and an md5 of all rows are identical. **Upgrade:** I dropped the column on a DB holding runs and re-ran `ensureSchema()`. The md5 of every other column is identical, all `point_ledger` rows are identical, `route_data` is NULL everywhere, and GET returns `has_route:false`. **Direct SQL:** number, string, boolean, JSON `null`, object, `[]`, 1 element and 2 001 elements each fail with `runs_route_data_chk`, never "cannot get array length". 2 and 2 000 elements and SQL NULL succeed. **`runs_immutable()`:** `UPDATE … SET route_data` NULL→value, value→value, value→NULL, `SET route_data = route_data` and `DELETE` all raise `RUN_IMMUTABLE`, and the rows are unchanged.
- **Round trip (AC-12.3, AC-12.4).** A 50-point route returns 201. The body keys are exactly `balance, replayed, run`, `run` has exactly the 7 S2 keys, and the body has no `route_data`, `"lat"` or `"lng"`. GET returns 200 with `Cache-Control: private, no-store` and body `{run}` with S2 keys + `has_route` + `route_data`. The S2 part deep-equals the POST `run`, `route_data` deep-equals the sent array, and the DB has exactly `lat, lng, ts` per point. **Precision rule:** 7- and 8-decimal input comes back rounded to 6 (`51.5073519` → `51.507352`). `-0.0000001` → `0`, never `-0`. `89.9999999 / -179.9999999` → `90 / -180`. `ts` is unchanged, and the stored text has no 7th decimal and no `-0`. A missing key and `route_data: null` both give 201, then GET returns 200 with `has_route:false, route_data:null`.
- **Validation (AC-12.5).** I tested 33 invalid shapes. Each returns 400 `VALIDATION_ERROR` with **only** `fields.route_data` (a string), writes nothing to `runs` or `point_ledger`, and **does not consume the key**: each of the 33 keys then gets 201 `replayed:false` without a route. The shapes:
  - not an array: object, string, number, boolean, `[]`
  - point count: 1 point, 2 001 points
  - bad elements: an element that is `null` or an array; missing `ts` or `lat`; extra `alt`; `accuracy` on every point; `latitude` instead of `lat`
  - coordinates out of range: `lat` ±90.000001, `lng` ±180.000001
  - wrong types: `lat`/`lng` as strings, `lat: null` (what `JSON.stringify` makes of NaN/Infinity), `"NaN"`, boolean `lng`
  - bad `ts`: `ts` +0.5, as a string, as an ISO date; equal and decreasing `ts`; `ts` in seconds instead of milliseconds
  - time window: first `ts` −121 s and −120 001 ms; last `ts` +121 s and +120 001 ms past the end

  More checks:
  - `1e400` in the raw body (Infinity after `JSON.parse`) → `fields.route_data`. A literal `NaN` → 400 `MALFORMED_JSON`.
  - The > 2 000-point message is exactly "Route can have at most 2000 points.", and `ROUTE_LIMITS` equals the spec.
  - **Boundaries pass:** 2 and 2 000 points, `ts` exactly −120 000 / +120 000 ms, `lat` ±90 and `lng` ±180.
  - Bad `distance_km` + bad route → both fields. Bad duration + bad `started_at` + bad route → all three. With an invalid `started_at`, the ts window is skipped and only `started_at` is reported (D12.2).
- **Idempotency and credit (AC-12.6, AC-12.7).** Same key + same route ×3 → 201, 200, 200 (`Idempotent-Replayed: true`) with an identical `run`, one run, one `run_credit` and SUM 355. Same key + a different route, no route, `null`, or a 2 000-point route → 200 replay each time, and the stored route is unchanged. A run first saved **without** a route stays route-less after a same-key replay **with** a route. Same key + a different distance → 422 `IDEMPOTENCY_KEY_MISMATCH` and nothing changes. Points are `floor(m/50)` whatever the geometry: 5.25 km → 105, 0.149 → 2, 1.0 → 20, 10.049 → 200, with 2 points 10 km apart or a 2 000-point route, and the ledger deltas match. A route + 10 km in 1 439 s → 422 `SPEED_LIMIT_EXCEEDED`, nothing stored, key not consumed. At 1 440 s (exactly 25 km/h) → 201.
- **Ownership, ids, auth (AC-12.8 – AC-12.10).** These requests all return **byte-identical** bodies, `{"error":"Run not found.","code":"RUN_NOT_FOUND"}`, with the same `Content-Type`, `Content-Length` and `Cache-Control: private, no-store`:
  - user B asking for A's run
  - an unknown id and `2147483647`
  - `abc`, `0`, `-1`, `1.5`, `01`, `2147483648`, `99999999999`, `1e3`, `0x10`, `null`, `<id>abc` (never a 500)

  The 404 body contains no route, distance or user data. B's own run → 200, and A's own run → 200. `?user_id=A` or a body `user_id` does not let B read A's run, and A with `?user_id=B` still gets A's run. No cookie, an unknown cookie or an expired session → 401 `UNAUTHENTICATED` for a valid id and for a malformed id (401 is checked first).
- **Lists (AC-12.11, AC-12.12, R12.8).** The test user had a welcome bonus, a route run (2 000 points), a manual run, a legacy run (direct SQL, NULL), a seed `run_credit` with no runs row, an expired credit with its `expiry_adjustment`, and a redemption. `GET /api/profile` items all have `run`: `{id, has_route:true}` for the route run and `{id, has_route:false}` for the manual and legacy runs. Seed credit, expired credit, welcome bonus, redemption and expiry adjustment have `null`. `run` keys are exactly `id, has_route`. The serialized response has no `route_data`, `"lat"`, `"lng"` or `-89.1`, and `balance` = SUM(delta). The legacy run's GET → 200 `has_route:false`. **Static gate:** every `route_data` in `profile.ts` is `route_data IS NOT NULL`. `runs.ts` has exactly one SELECT with `route_data`, and it has `WHERE id = $1 AND user_id = $2`. `RUN_COLUMNS` is unchanged. `auth`, `rewards`, `admin`, `staff`, `ledger`, `etl` and `onboarding` never mention `route_data`.
- **Large routes and body limits (AC-12.13, AC-12.14).**
  - A 2 000-point route with max-length coordinates is **112 156 B** → 201, and GET returns all 2 000 points intact. `pg_column_size` is 24 383 B.
  - The `/api/runs` limit is exact: **262 144 B → 201, 262 145 B → 413** `{"error":"Request body is too large.","code":"PAYLOAD_TOO_LARGE"}`. A 5 000-point route also gets 413. Nothing is persisted, the ledger rows are identical, and the same key then gets 201.
  - Every other route stays at 32 kb: `PATCH /api/profile`, `POST /api/rewards/redeem`, `POST /api/auth/login` and `POST /api/onboarding` each return 413 at 32 769 B and at 40 kB. `PATCH /api/profile` at exactly 32 768 B is parsed, and `/api/runs` at 40 kB → 201.
  - GET of a 2 000-point route: median 9–12 ms, max 12–15 ms (limit 500 ms).
- **Concurrency (×5 each, fresh schema per iteration).**
  - 10 parallel POSTs, same key + same route → exactly one 201 and nine 200, one run id, one run, one `run_credit`, SUM 355, every response's balance 355, and the route stored once and intact.
  - 10 parallel POSTs, same key + **10 different routes** → one 201 and nine 200 replays. The stored route is the one sent by the request that got the 201.
  - 5 parallel different runs, each with its own route → five 201s, no route mixed up between rows, and SUM = 250 + 5 × 105 = max balance.
- **Ledger invariants.** I took a snapshot of every `point_ledger` row around route saves, replays (same or other route), 400 / 413 / 422 rejections and GETs. Existing rows never change, and exactly one row is appended per credited run and none otherwise. The last POST balance = `/api/auth/me` balance = SUM(delta) = 460. Every `run_credit` links 1:1 to a run. `runs.ts` has one `INSERT INTO point_ledger`. The `08-runs` static gate (no UPDATE/DELETE/TRUNCATE of `runs`/`point_ledger` in `src/`) is green.
- **R12.7 fallback against the real server (AC-12.19, real `submitRunWithRoute`).**
  - A valid route → 1 POST, 201, `routeSaved:true`, route stored.
  - **GPS clock off by > 120 s** (the spec edge case) → the real 400 with only `fields.route_data`, then **one** re-send: same header key and body key, exactly the four S2 keys. That gives 201 `replayed:false`, `routeSaved:false`, `onRouteRejected` ×1, one run, one `run_credit`, and stored route NULL. A later same-key send → 200 replay, still one credit, SUM 355.
  - A 5 000-point route → the real **413** → one re-send without the route → 201, credited once.
  - 400 with `distance_km` + `route_data` → terminal: 1 POST, `ApiFailure` with both fields, nothing persisted.
  - A route-only 400 followed by a terminal re-send (409 `RUN_ALREADY_LOGGED`, 422 `SPEED_LIMIT_EXCEEDED`) → exactly 2 POSTs, no loop.
  - A route with < 2 points → no `route_data` key, 1 POST.
- **Client fallback and `routeSaved` (LiveRunRoute QA block, 13 tests, real `useLiveRun` + `runSubmit` + `api()`).**
  - Route-only 400 → re-send gets NETWORK_ERROR once → retried with the same key, still no route → success, no "Route saved".
  - Route-only 400 → re-send NETWORK_ERROR ×3 → error with Try again and the pending entry kept. Try again sends the same key with **no route** (Dev deviation 2 for network failures) → success, no "Route saved", pending cleared, storage coordinate-free.
  - NETWORK_ERROR, then a route-only 400 on the retry → `[route, route, no route]`, the fallback happens once.
  - 413 → re-send 500 → Try again without the route, same key (deviation 2 for 413).
  - Route-only 400 → re-send 409 → terminal: exactly 2 POSTs, no Try again, pending cleared.
  - Each of these gives **exactly 1 POST** with no route-less re-send: 400 with only `started_at`, 400 `VALIDATION_ERROR` without `fields`, 400 `MALFORMED_JSON`, 422 `SPEED_LIMIT_EXCEEDED`, 422 `IDEMPOTENCY_KEY_MISMATCH`.
  - NETWORK_ERROR ×3 with the route kept in memory → Try again sends the identical body **with** the route → "Route saved" shown.
  - A 200 replay of a route-carrying POST → "Route saved".
  - After a fallback run, "Start another run" gets a new key and sends its own route → "Route saved" for the new run.
  - Dev's existing 10 tests cover: happy path, pending entry without route, NETWORK ×2, < 2 points, 400/413 fallback, the terminal mixed 400, re-send 500 → Try again, `isRouteOnlyRejection`, and Save now.
- **Real map (AC-12.21 / AC-12.U4, RunRouteMapLeaflet, 7 tests).**
  - The SVG renderer is active (`L.Browser.svg`).
  - **Polyline:** one `L.Polyline` holding every point in order with `line_color`. Its rendered SVG `<path d>` has exactly `route.length` vertices for a 25-point zig-zag, for example `M189 242L212 234L189 226…`.
  - `data-route-points` = 25 and = 2000. The 2 000-point layer holds 2 000 latlngs (Leaflet simplifies sub-pixel vertices only when drawing).
  - **Markers:** two `L.CircleMarker`s at `route[0]` and `route[last]`, fill `#059669` and `#0f172a`, Finish `dashArray '3 3'`. Two `.leaflet-tooltip` elements in the DOM read "Start" and "Finish", permanent, directions left and right. Finish's path comes after Start's, so it is drawn on top. On a loop route both labels still render.
  - **Tiles and attribution:** one `L.TileLayer` with `MAP_TILES.url` (https). Tile `<img>` src matches `https://tile.openstreetmap.org/{z}/{x}/{y}.png`. `.leaflet-control-attribution` contains "OpenStreetMap" with a link to `openstreetmap.org/copyright`, and every attribution link has `tabindex="-1"`.
  - **Controls and view:** no zoom control; `scrollWheelZoom` and `keyboard` are disabled. Map bounds contain every point, zoom ≤ 17, and a 10 m 2-point route is capped at 17.
  - **Real browser render (manual, not a committed test):** I built a throwaway Vite page in the session scratchpad that mounts only `RunRouteMap` (layout CSS for `h-full`/`w-full` added, since Tailwind was not in that harness). I screenshotted it with the **installed** headless Chrome, with all DNS blocked (`--host-resolver-rules="MAP * ~NOTFOUND"`), so no tile request left the machine. Result: indigo polyline, green Start dot labelled "Start" on its left, dark dashed Finish dot labelled "Finish" on its right, and "Leaflet | © OpenStreetMap contributors" visible at the bottom right. The DOM dump showed `data-route-points="40"`, 2 tooltips and real path geometry. Nothing was added to the project or `package.json`.
  - **Not verifiable here:** the real tile images and the look inside the app's modal (Tailwind + `leaflet.css` in the real bundle, the `aria-hidden` wrapper and modal stacking). See on-device check 1.
- **Simplification and track (AC-12.15, AC-12.16, routeSimplify, 11 tests).**
  - The constants are 3 / 2 000 / 6.
  - A 10 000-point straight line, both north-south and diagonal, simplifies to exactly 2 points (first and last).
  - 1 h noisy track (3 600 points): every dropped point is within 3 m (+0.2 m slack for rounding) of the simplified segment.
  - 24 h noisy track (86 400 points): 1 984 points in **143 ms**, max deviation 12.0 m (≤ 384 m). The output is deterministic and the input is not mutated.
  - Every output point is an input point (rounded): `ts` strictly increasing, ≤ 6 decimals, no `-0`, first and last kept.
  - A 5 000-corner zig-zag with 1 km amplitude survives 384 m and is uniformly decimated to exactly 2 000.
  - `maxPoints` 10 → ≤ 10; 1 is clamped to 2; ≤ 2 inputs are only rounded; `[]` → `[]`. An out-and-back route keeps its turn-around point.
  - `toRouteData`: 0 or 1 points → null, 2 → 2, 10 000 → ≤ 2 000.
  - **`addFix`:** `route.length === track.length` after every one of 16 fixes covering normal, jitter, accuracy, stale, order, jump ×5, re-anchor, normal, gap-accepted and normal. `route[i]` = the accepted fix's `{lat, lng, timestamp}` = `track[i]`, and `ts` is strictly increasing. A rejected fix keeps the same `route` array. The `toPayload` key set is unchanged.

#### Per-AC results
| AC | Result | Where |
|---|---|---|
| AC-12.1 | **PASS** | 13-run-routes "AC-12.1 / AC-12.2 schema" (first two tests) |
| AC-12.2 | **PASS** | 13 "direct SQL …", "runs_immutable() …" |
| AC-12.3 | **PASS** | 13 "50-point route …", "precision rule …" |
| AC-12.4 | **PASS** | 13 "AC-12.4: no route_data key, and route_data: null …" |
| AC-12.5 | **PASS** | 13 "AC-12.5 route validation" (5 tests) |
| AC-12.6 | **PASS** | 13 "AC-12.6 / AC-12.7" (first 4 tests) + concurrency block |
| AC-12.7 | **PASS** | 13 "points = floor(…)", "above 25 km/h …" |
| AC-12.8 | **PASS** | 13 "B asking for A's run …" |
| AC-12.9 | **PASS** | 13 "no cookie, unknown cookie, expired session …" + malformed ids in AC-12.8 |
| AC-12.10 | **PASS** | 13 "user_id in query or body …" + `Cache-Control` asserted on 200 and 404 |
| AC-12.11 | **PASS** | 13 upgrade test + profile test (legacy run GET) |
| AC-12.12 | **PASS** | 13 "ledger items carry run …" + R12.8 static gate |
| AC-12.13 | **PASS** | 13 "AC-12.13 large routes and body limits" (3 tests) |
| AC-12.14 | **PASS** | 13 "GET of a 2 000-point route < 500 ms" (median 9–12 ms) |
| AC-12.15 | **PASS** | routeSimplify.test.ts (8 tests) |
| AC-12.16 | **PASS** | routeSimplify.test.ts "AC-12.16" (3 tests) |
| AC-12.17 | **PASS** | LiveRunRoute (Dev): happy path, 2-point / < 2-point |
| AC-12.18 | **PASS** | LiveRunRoute (Dev): NETWORK ×2, pending entry, storage scan, Save now; QA: NETWORK ×3 → Try again identical body with route, storage scan after the fallback |
| AC-12.19 | **PASS** | LiveRunRoute (Dev + QA, 400/413/terminal/re-send failures) and 13 "R12.7 fallback: real submitRunWithRoute against the real server" (6 tests) |
| AC-12.20 | **PASS** | LogRunContainer.test.tsx:83 (exact four S2 keys), unchanged |
| AC-12.21 | **PASS** (container states by Dev; the real-Leaflet part by QA) | RunDetailContainer.test.tsx (Dev: loading/ready/no-route without the chunk/404/500/network/401/stale), RunDetailModal.test.tsx (no fetch), **RunRouteMapLeaflet.test.tsx** (real Leaflet) + the headless-Chrome screenshot (manual) |
| AC-12.22 | **PASS** with one gap | RunDetailContainer.test.tsx (Dev): only `run` rows are buttons, click/Enter open `GET /api/runs/7`, Escape and Android back close it, focus returns. **Space** is not simulated (jsdom `fireEvent` does not activate a native `<button>` on Space). The row is a native `<button type="button">`, so the browser provides it. |
| AC-12.23 | **PASS** | RunDetailModal.test.tsx (Dev scan of `src/client`); QA grep: "route stays on your phone" 0 hits in `src/client`; `LiveRunScreen.tsx:109` / `:111` have the R12.13 copy |
| AC-12.U1 – U5 | **PASS** | UX tests (RunDetailModal, RunRouteMap stubbed) + U4 with real Leaflet above |
| AC-12.D1 | **PASS** | `git status src/server`: only `app.ts`, `profile.ts`, `runs.ts`, `schema.sql`, `validation.ts`; one `INSERT INTO point_ledger` in `runs.ts`; 08-runs 28/28 |
| AC-12.D2 | **PASS** | commands table above |
| AC-12.D3 | Recorded by Dev; QA re-measured: 2 000-point body 112 156 B, `pg_column_size` 24 383 B, 24 h simplify 143 ms / 1 984 points |

#### Defects
**None.** Production code was not changed.

#### Observations (informational, no change requested; for PO/Dev)
- **O5-1 (device risk, check on device; not reproduced).** The route `ts` window is `[started_at − 120 s, started_at + duration_seconds·1000 + 120 s]`. `duration_seconds` comes from `performance.now()` (S4 design), and the route `ts` values are GPS wall-clock times. If the Android WebView's monotonic clock does not advance while the phone is suspended during a screen lock, the duration will be shorter than the real elapsed time. Fixes after the lock would then fall past `end + 120 s`. The server would reject the route, and the R12.7 fallback would save the run **without** its map: points are safe, the map is lost. This ties to the S4 on-device check 5 ("timer includes locked time"). Please record during on-device check 2 or 3 whether a screen-locked run still shows "Route saved".
- **O5-2.** A same-key replay that carries an **invalid** route gets 400 `fields.route_data`, not the 200 replay, because validation runs before the replay lookup. This matches S2 for invalid S2 fields. The client's R12.7 fallback turns it into a 200 replay, so no run is lost.
- **O5-3.** `routeSaved` reflects the request, not the stored row. A 200 replay of a route-carrying POST shows "Route saved" even if the original was stored differently. In the app a replay always carries the same frozen route, or none after a rejection, so this is accurate in practice.
- **O5-4.** On a route-carrying POST, 400 `MALFORMED_JSON` is not in `TERMINAL_RUN_CODES`, so the live run shows Try again and keeps the pending entry (unchanged S4 behaviour). There is no route fallback for it, which is correct because the fallback is only for `fields.route_data`/413. The client can't produce it anyway: `JSON.stringify` turns NaN into `null`, which the server rejects as a route-only 400.

#### Not covered by automation
- A real browser render **inside the app**: modal + Tailwind + `leaflet.css`, real OSM tiles, pinch and zoom. Only an isolated headless-Chrome render with tiles blocked was done (above).
- AC-12.22 Space-key activation (native button behaviour, not simulated in jsdom).
- `RunDetailContainer` after a 401: it then shows `generic` until the app unmounts (Dev note D12.9). Only the handler call is asserted.
- Deviation 1 window: Android back during the first lazy load of `RunDetailContainer` (≈ 2.5 kB gzip) falls through to minimise. Not testable in jsdom with real chunk timing. Check on device (check 5).
- nginx `client_max_body_size 3m` in front of the 256 kb limit (no nginx in the test env).

#### On-device checks that remain manual (from the spec; QA cannot run a device; record the device model, Android version, WebView version and plugin versions)
1. Real GPS run ≥ 1 km → Finish → Points history → open the run. The route should match the path run, the Start and Finish markers should be in the right places, and the stats should match the summary. Also check the look inside the modal (tiles, attribution, labels readable on a loop).
2. A 60+ minute run should save the first time. Record the request size and point count. Also record whether the screen was locked during the run and whether "Route saved" appeared (O5-1).
3. Airplane mode at Finish → retries → force-close → reopen → Save now. The run should be credited once and open with the **no-route** state (S5-A-2).
4. Open an older (pre-Sprint-5) run and a manual run. Both should show the no-route state, with no map tiles requested (check in the WebView devtools Network tab).
5. Hardware back closes the modal, not the app. Include a back press during the very first "View run" tap (deviation 1 lazy-load window).

*QA, 2026-12-09. Not committed.*

- **2026-12-10:** QA PASSED (198/198 integration, 204/204 component), signed off by the PO. Status set to SPRINT 5 COMPLETE (on-device checks 1–5 outstanding).
