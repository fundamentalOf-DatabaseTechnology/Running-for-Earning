/**
 * E8 (Sprint 3): nightly points ETL, OLTP -> star schema "dw" in the same database (R8.1).
 *
 *   pg_try_advisory_lock(727002) on one dedicated connection (busy -> 'skipped', CLI exit 3)
 *   -> ensureDwSchema (idempotent DDL, under the ETL lock, outside the data transaction)
 *   -> BEGIN ISOLATION LEVEL REPEATABLE READ (one consistent snapshot for every read and write)
 *      watermark on point_ledger.id + gap sweep of the last ETL_GAP_SWEEP_IDS ids (R8.5)
 *      dim_date / dim_user / fact_points loaded with ON CONFLICT (R8.7, idempotent re-runs)
 *      in-transaction reconciliation against SUM(point_ledger.delta) (R8.9)
 *   -> COMMIT, or ROLLBACK + best-effort 'failed' etl_runs row (R8.10)
 *
 * Read-only towards public: the only statements here that reference public tables are plain SELECTs
 * (steps 6-8 and 11). Row locks on public tables are never taken. The ledger stays append-only.
 */
import { readFile } from 'node:fs/promises';
import type pg from 'pg';
import { getPool, type DbClient, type Queryable } from './db.js';

export const ETL_LOCK_KEY = 727_002; // next to the schema lock 727_001 in db.ts
export const DEFAULT_GAP_SWEEP_IDS = 10_000;
const MAX_INT4 = 2_147_483_647;
const MAX_ERROR_CHARS = 1000;

export type EtlResult =
  | {
      status: 'succeeded';
      run_id: number;
      watermark_from: number;
      watermark_to: number;
      rows_read: number;
      facts_inserted: number;
      users_upserted: number;
      dates_inserted: number;
      duration_ms: number;
    }
  | { status: 'skipped' }
  | { status: 'failed'; error: string };

/** Fault-injection seam for QA (AC-7/AC-8.7, AC-8.8). Runs on the run's own client, inside the transaction. */
export const etlHooks: {
  afterFactsInsert?: (client: DbClient) => Promise<void>;
} = {};

/** Configuration problems (CLI exit code 2). */
export class EtlConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EtlConfigError';
  }
}

/** ETL_GAP_SWEEP_IDS: integer >= 0 (default 10000). Throws EtlConfigError when malformed. */
export function readGapSweepIds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ETL_GAP_SWEEP_IDS?.trim();
  if (raw === undefined || raw === '') return DEFAULT_GAP_SWEEP_IDS;
  if (!/^[0-9]{1,10}$/.test(raw) || Number(raw) > MAX_INT4) {
    throw new EtlConfigError(`ETL_GAP_SWEEP_IDS must be an integer between 0 and ${MAX_INT4}`);
  }
  return Number(raw);
}

class ReconciliationError extends Error {
  constructor(detail: string) {
    super(`RECONCILIATION_FAILED: ${detail}`);
    this.name = 'ReconciliationError';
  }
}

/** Applies src/server/dw-schema.sql (idempotent). */
export async function ensureDwSchema(db: Queryable = getPool()): Promise<void> {
  const sql = await readFile(new URL('./dw-schema.sql', import.meta.url), 'utf8');
  await db.query(sql);
}

function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return (msg || 'unknown error').replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_CHARS);
}

/* ------------------------------------------------------------------ SQL (all parameterized) */

const SQL_FROM_ID = `
  SELECT COALESCE(MAX(watermark_to), 0)::int AS from_id
    FROM dw.etl_runs WHERE job = 'points' AND status = 'succeeded'`;

const SQL_INSERT_RUN = `
  INSERT INTO dw.etl_runs (job, status, started_at, watermark_from, watermark_to)
  VALUES ('points', 'succeeded', $1, $2, $2)
  RETURNING id`;

// Step 6: the batch = new ids above the watermark plus any id in the sweep window not loaded yet.
const SQL_BATCH = `
  CREATE TEMP TABLE etl_batch ON COMMIT DROP AS
  SELECT pl.id, pl.user_id, pl.delta, pl.reason, pl.source_ledger_id, pl.expires_at, pl.created_at
    FROM public.point_ledger pl
   WHERE pl.id > GREATEST($1::bigint - $2::bigint, 0)
     AND NOT EXISTS (SELECT 1 FROM dw.fact_points f WHERE f.ledger_id = pl.id)`;

const SQL_BATCH_STATS = `SELECT COUNT(*)::int AS n, COALESCE(MAX(id), 0)::int AS max_id FROM etl_batch`;

// Step 7: every UTC date between the earliest and latest batch / signup date (LEAST/GREATEST skip NULLs).
const SQL_DIM_DATE = `
  WITH bounds AS (
    SELECT LEAST((SELECT MIN((created_at AT TIME ZONE 'UTC')::date) FROM etl_batch),
                 (SELECT MIN((created_at AT TIME ZONE 'UTC')::date) FROM public.users)) AS lo,
           GREATEST((SELECT MAX((created_at AT TIME ZONE 'UTC')::date) FROM etl_batch),
                    (SELECT MAX((created_at AT TIME ZONE 'UTC')::date) FROM public.users)) AS hi
  ), days AS (
    SELECT g::date AS d
      FROM bounds, generate_series(bounds.lo::timestamp, bounds.hi::timestamp, interval '1 day') AS g
     WHERE bounds.lo IS NOT NULL AND bounds.hi IS NOT NULL
  )
  INSERT INTO dw.dim_date (date_key, full_date, year, quarter, month, day_of_month, iso_year, iso_week, iso_dow, is_weekend)
  SELECT to_char(d, 'YYYYMMDD')::int, d,
         EXTRACT(YEAR FROM d)::smallint, EXTRACT(QUARTER FROM d)::smallint, EXTRACT(MONTH FROM d)::smallint,
         EXTRACT(DAY FROM d)::smallint, EXTRACT(ISOYEAR FROM d)::smallint, EXTRACT(WEEK FROM d)::smallint,
         EXTRACT(ISODOW FROM d)::smallint, EXTRACT(ISODOW FROM d) IN (6, 7)
    FROM days
  ON CONFLICT (date_key) DO NOTHING`;

// Step 8: SCD type 1; the WHERE makes an unchanged source a no-op (etl_updated_at does not move).
const SQL_DIM_USER = `
  INSERT INTO dw.dim_user (user_id, signup_date_key, gender, birth_year, weekly_goal_km, is_onboarded)
  SELECT u.id, to_char((u.created_at AT TIME ZONE 'UTC')::date, 'YYYYMMDD')::int, u.gender,
         EXTRACT(YEAR FROM u.date_of_birth)::smallint, u.weekly_goal_km, u.is_onboarded
    FROM public.users u
  ON CONFLICT (user_id) DO UPDATE SET
    gender = EXCLUDED.gender, birth_year = EXCLUDED.birth_year, weekly_goal_km = EXCLUDED.weekly_goal_km,
    is_onboarded = EXCLUDED.is_onboarded, signup_date_key = EXCLUDED.signup_date_key, etl_updated_at = now()
  WHERE (dw.dim_user.gender, dw.dim_user.birth_year, dw.dim_user.weekly_goal_km, dw.dim_user.is_onboarded,
         dw.dim_user.signup_date_key)
        IS DISTINCT FROM
        (EXCLUDED.gender, EXCLUDED.birth_year, EXCLUDED.weekly_goal_km, EXCLUDED.is_onboarded, EXCLUDED.signup_date_key)`;

// Step 9: one fact per ledger row; ledger_id PK = idempotency key of the load.
const SQL_FACTS = `
  INSERT INTO dw.fact_points (ledger_id, user_id, date_key, points, reason, source_ledger_id, expires_at,
                              ledger_created_at, etl_run_id)
  SELECT id, user_id, to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYYMMDD')::int, delta, reason,
         source_ledger_id, expires_at, created_at, $1
    FROM etl_batch
  ON CONFLICT (ledger_id) DO NOTHING`;

// Step 11 (R8.9): both sides read the same snapshot, so the comparison is exact.
const SQL_RECONCILE_TOTALS = `
  SELECT l.n AS ledger_rows, l.s AS ledger_sum, f.n AS fact_rows, f.s AS fact_sum,
         (l.n = f.n AND l.s = f.s) AS ok
    FROM (SELECT COUNT(*)::bigint AS n, COALESCE(SUM(delta), 0)::bigint AS s
            FROM public.point_ledger WHERE id <= $1) l,
         (SELECT COUNT(*)::bigint AS n, COALESCE(SUM(points), 0)::bigint AS s
            FROM dw.fact_points WHERE ledger_id <= $1) f`;

const SQL_RECONCILE_USERS = `
  SELECT COUNT(*)::int AS mismatched
    FROM (SELECT user_id, SUM(delta) AS s FROM public.point_ledger WHERE id <= $1 GROUP BY 1) l
    FULL JOIN (SELECT user_id, SUM(points) AS s FROM dw.fact_points WHERE ledger_id <= $1 GROUP BY 1) f
      USING (user_id)
   WHERE l.s IS DISTINCT FROM f.s`;

const SQL_FINISH_RUN = `
  UPDATE dw.etl_runs
     SET watermark_to = $2, rows_read = $3, facts_inserted = $4, users_upserted = $5, dates_inserted = $6,
         finished_at = clock_timestamp()
   WHERE id = $1`;

// R8.10: after ROLLBACK, autocommit. watermark_from = watermark_to = the current succeeded watermark,
// which still equals this run's from_id because the ETL lock is held.
const SQL_FAILED_RUN = `
  INSERT INTO dw.etl_runs (job, status, started_at, watermark_from, watermark_to, error)
  SELECT 'points', 'failed', $1, w.wm, w.wm, $2
    FROM (SELECT COALESCE(MAX(watermark_to), 0)::int AS wm
            FROM dw.etl_runs WHERE job = 'points' AND status = 'succeeded') w`;

/* ------------------------------------------------------------------ runEtl */

export async function runEtl(opts: { pool?: pg.Pool; gapSweepIds?: number } = {}): Promise<EtlResult> {
  const sweep = opts.gapSweepIds ?? readGapSweepIds();
  if (!Number.isInteger(sweep) || sweep < 0 || sweep > MAX_INT4) {
    throw new EtlConfigError(`gapSweepIds must be an integer between 0 and ${MAX_INT4}`);
  }
  const pool = opts.pool ?? getPool();
  const t0 = Date.now();

  let client: DbClient;
  try {
    client = await pool.connect();
  } catch (err) {
    return { status: 'failed', error: errorMessage(err) };
  }

  let locked = false;
  let broken: Error | undefined;
  let startedAt = new Date();
  try {
    // 1. Concurrent-run protection (session lock, taken before the snapshot).
    const lock = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [ETL_LOCK_KEY]);
    locked = lock.rows[0]?.ok === true;
    if (!locked) {
      console.warn('[etl] another run holds the lock; skipping');
      return { status: 'skipped' };
    }

    try {
      // 2. Warehouse DDL (idempotent), outside the data transaction.
      await ensureDwSchema(client);

      // 3. One consistent snapshot for the whole run.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const st = await client.query<{ t: Date }>('SELECT clock_timestamp() AS t');
      startedAt = st.rows[0].t;

      // 4-5. Watermark and run row (counters set at the end).
      const fromId = (await client.query<{ from_id: number }>(SQL_FROM_ID)).rows[0].from_id;
      const runId = Number((await client.query<{ id: string | number }>(SQL_INSERT_RUN, [startedAt, fromId])).rows[0].id);

      // 6. Batch.
      await client.query(SQL_BATCH, [fromId, sweep]);
      const stats = (await client.query<{ n: number; max_id: number }>(SQL_BATCH_STATS)).rows[0];
      const rowsRead = stats.n;
      const toId = Math.max(fromId, stats.max_id);

      // 7-9. Dimensions, then facts.
      const datesInserted = (await client.query(SQL_DIM_DATE)).rowCount ?? 0;
      const usersUpserted = (await client.query(SQL_DIM_USER)).rowCount ?? 0;
      const factsInserted = (await client.query(SQL_FACTS, [runId])).rowCount ?? 0;

      // 10.
      await etlHooks.afterFactsInsert?.(client);

      // 11. Reconciliation (R8.9).
      const tot = (
        await client.query<{ ledger_rows: number; ledger_sum: number; fact_rows: number; fact_sum: number; ok: boolean }>(
          SQL_RECONCILE_TOTALS,
          [toId],
        )
      ).rows[0];
      if (!tot.ok) {
        throw new ReconciliationError(
          `ledger rows/sum ${tot.ledger_rows}/${tot.ledger_sum} != warehouse ${tot.fact_rows}/${tot.fact_sum} up to id ${toId}`,
        );
      }
      const users = (await client.query<{ mismatched: number }>(SQL_RECONCILE_USERS, [toId])).rows[0];
      if (users.mismatched !== 0) {
        throw new ReconciliationError(`${users.mismatched} user(s) differ between ledger and warehouse up to id ${toId}`);
      }

      // 12-13.
      await client.query(SQL_FINISH_RUN, [runId, toId, rowsRead, factsInserted, usersUpserted, datesInserted]);
      await client.query('COMMIT');

      return {
        status: 'succeeded',
        run_id: runId,
        watermark_from: fromId,
        watermark_to: toId,
        rows_read: rowsRead,
        facts_inserted: factsInserted,
        users_upserted: usersUpserted,
        dates_inserted: datesInserted,
        duration_ms: Date.now() - t0,
      };
    } catch (err) {
      // 14. Roll back everything from this run, then record the failure (best effort).
      const error = errorMessage(err);
      try {
        await client.query('ROLLBACK');
      } catch (rbErr) {
        broken = rbErr as Error;
      }
      if (!broken) {
        try {
          await client.query(SQL_FAILED_RUN, [startedAt, error]);
        } catch {
          /* dw schema may be missing (DDL failed) or the connection is gone: nothing more to record */
        }
      }
      return { status: 'failed', error };
    }
  } catch (err) {
    // Lock query itself failed (connection lost).
    broken = err as Error;
    return { status: 'failed', error: errorMessage(err) };
  } finally {
    // 15.
    if (locked && !broken) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [ETL_LOCK_KEY]);
      } catch (err) {
        broken = err as Error;
      }
    }
    // A broken connection is destroyed (which also releases a session lock still held on it).
    client.release(broken);
  }
}
