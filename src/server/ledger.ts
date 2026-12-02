import { getPool } from './db';

/**
 * KAN-6 (US-03) — point expiry per PO decision D1 (12-month validity).
 *
 * Design (audit-safe, append-only):
 * - Earning entries (delta > 0) carry `expires_at` = earned_at + 12 months
 *   (set at INSERT time); non-earning entries keep `expires_at` NULL.
 * - When an earning entry's `expires_at` has passed, a single immutable
 *   ADJUSTMENT ledger row (delta = -<expired amount>, reason
 *   'expiry_adjustment', `source_ledger_id` = the expired entry's id) is
 *   inserted. The original earning row is never mutated or deleted.
 * - The displayed balance stays COALESCE(SUM(delta), 0) over all ledger
 *   rows — adjustment rows naturally reduce it.
 * - Idempotency: `applyExpiryAdjustments` only inserts an adjustment row
 *   when none exists for that earning entry (NOT EXISTS + the partial
 *   unique index `idx_point_ledger_expiry_adjustment` make it race-safe),
 *   so running it on every read of balance/profile endpoints is cheap and
 *   can never create duplicates.
 */

export const EXPIRY_ADJUSTMENT_REASON = 'expiry_adjustment';
/** D5/EC-4: earning entries are valid for 12 months from the date earned. */
export const POINT_VALIDITY_MONTHS = 12;
/** FR-3.4 (D7): the expiring-soon window is 30 days, inclusive upper bound. */
export const EXPIRING_SOON_DAYS = 30;

export interface ExpiringSoon {
  /** Total unexpired points expiring within the next 30 days. */
  total: number;
  /** Earliest expiry date (ISO string) among those entries. */
  earliest_expires_at: string;
}

/**
 * Generate missing 'expiry_adjustment' rows for one user's expired earning
 * entries. Must run before any balance/ledger/expiring-soon read so the
 * displayed balance always reflects expired points (D1). Idempotent.
 */
export async function applyExpiryAdjustments(userId: number): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // Every expired earning entry that does not have an adjustment row yet.
    // NOTE: adjustment rows themselves have delta < 0 and are excluded by
    // `delta > 0`, so they are never "expired" in turn.
    const expired = await client.query<{ id: number; delta: number }>(
      `SELECT pl.id, pl.delta
         FROM point_ledger pl
        WHERE pl.user_id = $1
          AND pl.delta > 0
          AND pl.expires_at IS NOT NULL
          AND pl.expires_at <= now()
          AND NOT EXISTS (
                SELECT 1 FROM point_ledger adj
                 WHERE adj.source_ledger_id = pl.id
              )`,
      [userId],
    );
    for (const row of expired.rows) {
      await client.query(
        `INSERT INTO point_ledger (user_id, delta, reason, expires_at, source_ledger_id)
         VALUES ($1, $2, $3, NULL, $4)
         ON CONFLICT (source_ledger_id) WHERE source_ledger_id IS NOT NULL DO NOTHING`,
        [userId, -row.delta, EXPIRY_ADJUSTMENT_REASON, row.id],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * D7: total amount + earliest expiry date of the user's UNEXPIRED earning
 * entries whose `expires_at` falls within the next 30 days (inclusive of
 * day 30, EC-5). Returns null when nothing expires in the window (AC-10).
 * The endpoint runs `applyExpiryAdjustments` first, so already-expired
 * entries (adjusted) never appear here.
 */
export async function getExpiringSoon(userId: number): Promise<ExpiringSoon | null> {
  const result = await getPool().query<{ total: string | number; earliest: Date | string }>(
    `SELECT COALESCE(SUM(delta), 0)::int AS total, MIN(expires_at) AS earliest
       FROM point_ledger
      WHERE user_id = $1
        AND delta > 0
        AND expires_at IS NOT NULL
        AND expires_at > now()
        AND expires_at <= now() + make_interval(days => $2)`,
    [userId, EXPIRING_SOON_DAYS],
  );
  const row = result.rows[0];
  if (!row || Number(row.total) <= 0 || !row.earliest) {
    return null;
  }
  return {
    total: Number(row.total),
    earliest_expires_at: row.earliest instanceof Date ? row.earliest.toISOString() : String(row.earliest),
  };
}

/** Compute the displayed balance: SUM(delta) over ALL ledger rows (D1). */
export async function fetchLedgerBalance(userId: number): Promise<number> {
  const result = await getPool().query<{ balance: string | number }>(
    'SELECT COALESCE(SUM(delta), 0)::int AS balance FROM point_ledger WHERE user_id = $1',
    [userId],
  );
  return Number(result.rows[0]?.balance ?? 0);
}

export interface LedgerEntry {
  id: number;
  delta: number;
  reason: string;
  created_at: string;
  expires_at: string | null;
}

/**
 * Complete ledger history for one user, newest first (AC-7/AC-8, D6 — no
 * pagination in MVP). Includes 'expiry_adjustment' rows: every point
 * change is an audit record (BRD §6).
 */
export async function fetchLedgerHistory(userId: number): Promise<LedgerEntry[]> {
  const result = await getPool().query<{
    id: number;
    delta: number;
    reason: string;
    created_at: Date | string;
    expires_at: Date | string | null;
  }>(
    `SELECT id, delta, reason, created_at, expires_at
       FROM point_ledger
      WHERE user_id = $1
      ORDER BY created_at DESC, id DESC`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    delta: row.delta,
    reason: row.reason,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    expires_at:
      row.expires_at === null
        ? null
        : row.expires_at instanceof Date
          ? row.expires_at.toISOString()
          : String(row.expires_at),
  }));
}
