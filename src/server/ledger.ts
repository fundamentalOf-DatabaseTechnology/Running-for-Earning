/**
 * Points ledger (E3). point_ledger is append-only: this module only ever INSERTs into it.
 * Balance is always SUM(delta) (R3.2), never cached.
 *
 * Global invariant (handoff §0): any transaction that INSERTs into point_ledger first locks the
 * user's row with `SELECT ... FROM users WHERE id = $1 FOR UPDATE` (lock order users -> reward_items).
 */
import { withTransaction, type DbClient, type Queryable } from './db.js';

/** Locks the user's row for the rest of the transaction. Returns false if the user doesn't exist. */
export async function lockUser(client: DbClient, userId: number): Promise<boolean> {
  const r = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
  return r.rowCount === 1;
}

export async function getBalance(db: Queryable, userId: number): Promise<number> {
  const r = await db.query<{ balance: number }>(
    'SELECT COALESCE(SUM(delta), 0) AS balance FROM point_ledger WHERE user_id = $1',
    [userId],
  );
  return r.rows[0].balance;
}

interface EarningRow {
  id: number;
  delta: number;
  expires_at: Date;
  cum: number;
  expired: boolean;
  expiring_soon: boolean;
  adjusted: boolean;
}

/** Earning rows in FIFO order (expires_at, id) with the running total `cum` (R3.4 step 2). */
async function loadEarnings(client: DbClient, userId: number): Promise<EarningRow[]> {
  const r = await client.query<EarningRow>(
    `SELECT e.id, e.delta, e.expires_at,
            SUM(e.delta) OVER (ORDER BY e.expires_at, e.id) AS cum,
            (e.expires_at <= now()) AS expired,
            (e.expires_at > now() AND e.expires_at <= now() + interval '30 days') AS expiring_soon,
            EXISTS (SELECT 1 FROM point_ledger a WHERE a.source_ledger_id = e.id) AS adjusted
       FROM point_ledger e
      WHERE e.user_id = $1 AND e.delta > 0
      ORDER BY e.expires_at, e.id`,
    [userId],
  );
  return r.rows;
}

/** D = total debits so far (redemptions + previous expiry adjustments), as a positive number (R3.4 step 1). */
async function totalDebits(client: DbClient, userId: number): Promise<number> {
  const r = await client.query<{ d: number }>(
    'SELECT COALESCE(-SUM(delta), 0) AS d FROM point_ledger WHERE user_id = $1 AND delta < 0',
    [userId],
  );
  return r.rows[0].d;
}

/**
 * FIFO expiry pass (R3.4, PO decision Q-9). MUST run inside a transaction that already holds the
 * users row lock (call lockUser first). For each expired earning without an adjustment, deducts only
 * its unspent part: unspent = LEAST(delta, GREATEST(0, cum - D)). Never makes the balance negative.
 * Returns the number of adjustment rows inserted.
 */
export async function applyExpiryAdjustments(client: DbClient, userId: number): Promise<number> {
  const earnings = await loadEarnings(client, userId);
  if (!earnings.some((e) => e.expired && !e.adjusted)) return 0;
  let debits = await totalDebits(client, userId);
  let inserted = 0;
  for (const e of earnings) {
    if (!e.expired || e.adjusted) continue;
    const unspent = Math.min(e.delta, Math.max(0, e.cum - debits));
    if (unspent <= 0) continue; // fully spent under FIFO; re-evaluating later always yields 0 again
    const r = await client.query(
      `INSERT INTO point_ledger (user_id, delta, reason, source_ledger_id)
       VALUES ($1, $2, 'expiry_adjustment', $3)
       ON CONFLICT DO NOTHING`,
      [userId, -unspent, e.id],
    );
    if (r.rowCount === 1) inserted += 1;
    debits += unspent;
  }
  return inserted;
}

export interface ExpiringSoon {
  total: number;
  earliest_expires_at: Date;
}

/**
 * R3.5: unspent (FIFO) points expiring within 30 days. Run after applyExpiryAdjustments in the same
 * transaction. Returns null when nothing unspent is expiring soon.
 */
export async function getExpiringSoon(client: DbClient, userId: number): Promise<ExpiringSoon | null> {
  const earnings = await loadEarnings(client, userId);
  if (!earnings.some((e) => e.expiring_soon)) return null;
  const debits = await totalDebits(client, userId);
  let total = 0;
  let earliest: Date | null = null;
  for (const e of earnings) {
    if (!e.expiring_soon) continue;
    const unspent = Math.min(e.delta, Math.max(0, e.cum - debits));
    if (unspent > 0) {
      total += unspent;
      if (!earliest || e.expires_at < earliest) earliest = e.expires_at;
    }
  }
  return total > 0 && earliest ? { total, earliest_expires_at: earliest } : null;
}

/** Locks the user, runs the expiry pass and returns the balance (used by /auth/me, catalog, replays). */
export async function settledBalance(userId: number): Promise<number> {
  return withTransaction(async (client) => {
    await lockUser(client, userId);
    await applyExpiryAdjustments(client, userId);
    return getBalance(client, userId);
  });
}
