/**
 * E6 (Sprint 2): POST /api/runs - manual run logging, anti-cheat speed gate, +20 PTS/km run credit.
 *
 * One transaction: lock users FOR UPDATE -> idempotency re-check -> onboarding -> time window (DB clock) ->
 * duplicate start guard -> expiry pass -> run_credit ledger INSERT -> runs INSERT -> SUM(delta) -> COMMIT.
 * Rejected runs (validation, > 25 km/h, ...) persist nothing and never consume the idempotency key.
 *
 * point_ledger is append-only: the only statement here that writes it is the run_credit INSERT.
 * runs is immutable: rows are only INSERTed (trigger runs_immutable()).
 */
import { Router } from 'express';
import { getPool, isUniqueViolation, type DbClient, type Queryable } from './db.js';
import { HttpError, unauthenticated, validationError } from './errors.js';
import { requireSession, sessionUserId } from './auth.js';
import { applyExpiryAdjustments, getBalance, settledBalance } from './ledger.js';
import { readIdempotencyKey } from './rewards.js';
import { bodyOf, exceedsSpeedLimit, RUN_LIMITS, runPoints, validateRunInput, type RunInput } from './validation.js';

export const runsRouter = Router();
runsRouter.use(requireSession);

/** Fault-injection seam for QA (AC-6.20). No-op in production. */
export const runHooks: {
  afterLedgerInsert?: (client: DbClient) => Promise<void>;
} = {};

const RUN_COLUMNS = 'id, distance_km, duration_seconds, started_at, points_awarded, ledger_id, created_at';

interface RunRow {
  id: number;
  distance_km: number; // NUMERIC(6,3) -> JSON number (type parser 1700)
  duration_seconds: number;
  started_at: Date;
  points_awarded: number;
  ledger_id: number;
  created_at: Date;
}

function toRun(r: RunRow) {
  return {
    id: r.id,
    distance_km: r.distance_km,
    duration_seconds: r.duration_seconds,
    started_at: r.started_at,
    points_awarded: r.points_awarded,
    ledger_id: r.ledger_id,
    created_at: r.created_at,
  };
}
export type Run = ReturnType<typeof toRun>;

async function findRunByKey(db: Queryable, userId: number, key: string): Promise<RunRow | null> {
  const r = await db.query<RunRow>(`SELECT ${RUN_COLUMNS} FROM runs WHERE user_id = $1 AND idempotency_key = $2`, [
    userId,
    key,
  ]);
  return r.rows[0] ?? null;
}

/** R6.8: same payload = equal distance_m, equal duration_seconds, and started_at equal as an instant. */
function samePayload(row: RunRow, input: RunInput): boolean {
  return (
    Math.round(row.distance_km * 1000) === input.distance_m &&
    row.duration_seconds === input.duration_seconds &&
    row.started_at.getTime() === input.started_at_ms
  );
}

const mismatch = () =>
  new HttpError(422, 'IDEMPOTENCY_KEY_MISMATCH', 'This idempotency key was already used for a different run.');
const alreadyLogged = () =>
  new HttpError(409, 'RUN_ALREADY_LOGGED', "You've already logged a run that started at this time.");

/** Thrown inside the transaction to roll back and answer with a replay of an existing run. */
class ReplaySignal {
  constructor(public readonly row: RunRow) {}
}

runsRouter.post('/', async (req, res) => {
  // 1. Identity from the rr_session cookie only (requireSession above).
  const userId = sessionUserId(req);
  const body = bodyOf(req.body); // points, points_awarded, user_id, ledger_id, ... are never read (R6.13)

  // 2. Validate fields (all errors at once), then the idempotency key. No transaction yet.
  const { input, fields } = validateRunInput(body);
  if (!input) throw validationError(fields);
  const key = readIdempotencyKey(req, body);

  // 3. Anti-cheat speed gate (R6.3), exact integer arithmetic; no DB access, key not consumed.
  if (exceedsSpeedLimit(input.distance_m, input.duration_seconds)) {
    throw new HttpError(
      422,
      'SPEED_LIMIT_EXCEEDED',
      "This run is faster than 25 km/h and can't be credited. No points were awarded.",
      {
        speed_kmh: Math.round(((input.distance_m * 3.6) / input.duration_seconds) * 100) / 100,
        max_speed_kmh: RUN_LIMITS.max_speed_kmh,
      },
    );
  }

  const replay = async (row: RunRow) => {
    if (!samePayload(row, input)) throw mismatch();
    const balance = await settledBalance(userId);
    res.set('Idempotent-Replayed', 'true');
    res.status(200).json({ run: toRun(row), balance, replayed: true });
  };

  // 4. Fast-path replay outside a transaction.
  const existing = await findRunByKey(getPool(), userId, key);
  if (existing) {
    await replay(existing);
    return;
  }

  const client = await getPool().connect();
  let outcome: { run: Run; balance: number } | ReplaySignal;
  try {
    await client.query('BEGIN'); // 5. READ COMMITTED
    try {
      outcome = await logRunInTransaction(client, userId, input, key);
      await client.query('COMMIT'); // 16.
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (err instanceof HttpError || err instanceof ReplaySignal) throw err;
      console.error('[runs] rolled back:', err);
      throw new HttpError(500, 'ROLLED_BACK', 'The run could not be saved. No points were awarded.');
    }
  } catch (err) {
    if (err instanceof ReplaySignal) outcome = err;
    else throw err;
  } finally {
    client.release(); // 17. always released
  }

  if (outcome instanceof ReplaySignal) {
    await replay(outcome.row);
    return;
  }
  res.status(201).json({ run: outcome.run, balance: outcome.balance, replayed: false });
});

/** Steps 6-15 of the ticket algorithm (`logRun`). Must run inside BEGIN on `client`. */
export async function logRunInTransaction(
  client: DbClient,
  userId: number,
  input: RunInput,
  key: string,
): Promise<{ run: Run; balance: number }> {
  // 6. Ledger write rule: lock the user's row first (users lock only; no reward_items lock).
  const u = await client.query<{ is_onboarded: boolean }>('SELECT is_onboarded FROM users WHERE id = $1 FOR UPDATE', [
    userId,
  ]);
  if (u.rowCount !== 1) throw unauthenticated();

  // 7. Re-check idempotency inside the lock (a racing same-key request may have committed).
  const raced = await findRunByKey(client, userId, key);
  if (raced) throw new ReplaySignal(raced);

  // 8. Onboarding required (R6.11).
  if (!u.rows[0].is_onboarded) {
    throw new HttpError(409, 'ONBOARDING_INCOMPLETE', 'Please complete onboarding before logging a run.');
  }

  // 9. Time window against the DB clock (R6.10).
  const w = await client.query<{ not_too_old: boolean; finished: boolean }>(
    `SELECT ($1::timestamptz >= now() - interval '30 days')                                   AS not_too_old,
            ($1::timestamptz + make_interval(secs => $2::int) <= now() + interval '5 minutes') AS finished`,
    [input.started_at, input.duration_seconds],
  );
  if (!w.rows[0].not_too_old) throw validationError({ started_at: 'Run must have started within the last 30 days.' });
  if (!w.rows[0].finished) throw validationError({ started_at: "Run can't end in the future." });

  // 10. Duplicate-run guard (R6.9).
  const dup = await client.query('SELECT 1 FROM runs WHERE user_id = $1 AND started_at = $2::timestamptz', [
    userId,
    input.started_at,
  ]);
  if (dup.rowCount) throw alreadyLogged();

  // 11. FIFO expiry pass inside this transaction (R3.4).
  await applyExpiryAdjustments(client, userId);

  // 12. Credit: one positive run_credit row, expiring 12 months after the credit (R6.5, R6.6, R3.3).
  const points = runPoints(input.distance_m);
  const ledger = await client.query<{ id: number }>(
    `INSERT INTO point_ledger (user_id, delta, reason, expires_at)
     VALUES ($1, $2, 'run_credit', now() + interval '12 months')
     RETURNING id`,
    [userId, points],
  );
  const ledgerId = ledger.rows[0].id;

  // 13. Test seam (in-process fault injection).
  await runHooks.afterLedgerInsert?.(client);

  // 14. The run row, linked 1:1 to its credit. distance_km = distance_m / 1000 computed exactly in SQL.
  let row: RunRow;
  try {
    const ins = await client.query<RunRow>(
      `INSERT INTO runs (user_id, distance_km, duration_seconds, started_at, points_awarded, ledger_id, idempotency_key)
       VALUES ($1, $2::int::numeric / 1000, $3, $4::timestamptz, $5, $6, $7)
       RETURNING ${RUN_COLUMNS}`,
      [userId, input.distance_m, input.duration_seconds, input.started_at, points, ledgerId, key],
    );
    row = ins.rows[0];
  } catch (err) {
    // Defensive (the users lock makes these unreachable in practice). The caller rolls back; the replay
    // lookup uses the pool, so it sees the committed row of the other request.
    if (isUniqueViolation(err, 'idx_runs_user_idempotency')) {
      const other = await findRunByKey(getPool(), userId, key);
      if (other) throw new ReplaySignal(other);
    }
    if (isUniqueViolation(err, 'idx_runs_user_started_at')) throw alreadyLogged();
    throw err;
  }

  // 15. Settled balance inside the transaction.
  const balance = await getBalance(client, userId);
  return { run: toRun(row), balance };
}
