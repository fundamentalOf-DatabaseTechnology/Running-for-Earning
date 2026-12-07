/**
 * E11 (Sprint 4): staff voucher validation (S4-Q-1 = option B).
 *
 * POST /api/staff/vouchers/redeem   { voucher_code }   + Idempotency-Key (header and/or body idempotency_key)
 *   requireSession (401) -> requireAdminWith('Only staff can validate vouchers.') (403)
 *   -> normaliseVoucherCode (400) -> readIdempotencyKey (400)
 *   -> fast-path replay by (used_by_user_id, used_idempotency_key) (200 replay / 422)
 *   -> in-memory rate limit on 404s (429, before any voucher lookup)
 *   -> ONE transaction (READ COMMITTED): lock the redemptions row (FOR UPDATE OF r) -> key re-check
 *      -> voucher_status() -> UPDATE used_at + who validated + key -> COMMIT.
 *
 * Locks only the single redemptions row (never users or reward_items), so it cannot deadlock with
 * redeem (users -> reward_items) or with E5 mark-as-used (same single-row lock). Points are never
 * read or written here: marking a voucher as used never changes a balance.
 */
import { Router } from 'express';
import { requireSession, sessionUserId } from './auth.js';
import { requireAdminWith } from './admin.js';
import { getPool, isUniqueViolation, type DbClient, type Queryable } from './db.js';
import { HttpError, validationError } from './errors.js';
import { readIdempotencyKey } from './rewards.js';
import { bodyOf, normaliseVoucherCode, VOUCHER_CODE_FIELD_ERROR } from './validation.js';

/* ------------------------------------------------------------------ test seams */

/** Fault-injection seam for QA (AC-11.25): runs after the UPDATE, before COMMIT. No-op in production. */
export const staffHooks: {
  afterUpdate?: (client: DbClient) => Promise<void>;
} = {};

/**
 * R11.14: per staff user, at most `maxFailures` VOUCHER_NOT_FOUND results in any rolling `windowMs`.
 * In-memory on purpose (single Render instance; admin-only endpoint). Resets on restart.
 */
const failures = new Map<number, number[]>();
export const staffRateLimit = {
  maxFailures: 10,
  windowMs: 60_000,
  now: (): number => Date.now(),
  reset(): void {
    failures.clear();
  },
};

/** Drops timestamps outside the window; deletes empty entries. Returns the live list (oldest first). */
function prunedFailures(staffId: number, now: number): number[] {
  const list = failures.get(staffId);
  if (!list) return [];
  const live = list.filter((t) => t > now - staffRateLimit.windowMs);
  if (live.length === 0) failures.delete(staffId);
  else failures.set(staffId, live);
  return live;
}

/** Seconds until this staff user may try again, or null if not limited. */
function retryAfterSeconds(staffId: number): number | null {
  const now = staffRateLimit.now();
  const live = prunedFailures(staffId, now);
  if (live.length < staffRateLimit.maxFailures) return null;
  // The window frees up when the oldest failure that keeps us at the limit ages out.
  const blocking = live[live.length - staffRateLimit.maxFailures];
  const seconds = Math.ceil((blocking + staffRateLimit.windowMs - now) / 1000);
  return Math.min(Math.max(seconds, 1), Math.max(1, Math.ceil(staffRateLimit.windowMs / 1000)));
}

function recordFailure(staffId: number): void {
  const now = staffRateLimit.now();
  const live = prunedFailures(staffId, now);
  live.push(now);
  failures.set(staffId, live);
}

/* ------------------------------------------------------------------ staff voucher view (R11.15) */

const STAFF_VOUCHER_SELECT = `
  SELECT r.id, r.redemption_code, r.voucher_code, r.fulfillment, r.created_at, r.used_at,
         ri.id AS item_id, ri.title AS item_title, COALESCE(ri.image_url, ri.image) AS item_image,
         r.created_at + make_interval(days => ri.voucher_valid_days)                                   AS voucher_expires_at,
         voucher_status(r.used_at, r.created_at + make_interval(days => ri.voucher_valid_days), now()) AS status,
         o.display_name AS owner_display_name,
         v.id           AS validator_id,
         v.display_name AS validator_display_name
    FROM redemptions r
    JOIN reward_items ri ON ri.id = r.item_id
    JOIN users o         ON o.id = r.user_id
    LEFT JOIN users v    ON v.id = r.used_by_user_id`;

interface StaffVoucherRow {
  id: number;
  redemption_code: string;
  voucher_code: string;
  fulfillment: 'digital' | 'physical';
  created_at: Date;
  used_at: Date | null;
  item_id: number;
  item_title: string;
  item_image: string | null;
  voucher_expires_at: Date;
  status: 'Active' | 'Used' | 'Expired';
  owner_display_name: string | null;
  validator_id: number | null;
  validator_display_name: string | null;
}

/** R11.15: no owner email, user id, date of birth or shipping address. */
function toStaffVoucher(r: StaffVoucherRow) {
  return {
    id: r.id,
    redemption_code: r.redemption_code,
    voucher_code: r.voucher_code,
    item: { id: r.item_id, title: r.item_title, image: r.item_image, fulfillment: r.fulfillment },
    status: r.status,
    created_at: r.created_at,
    voucher_expires_at: r.voucher_expires_at,
    used_at: r.used_at,
    owner: { display_name: r.owner_display_name },
    validated_by: r.validator_id === null ? null : { id: r.validator_id, display_name: r.validator_display_name },
  };
}
export type StaffVoucher = ReturnType<typeof toStaffVoucher>;

async function loadStaffVoucher(db: Queryable, id: number): Promise<StaffVoucher> {
  const r = await db.query<StaffVoucherRow>(`${STAFF_VOUCHER_SELECT} WHERE r.id = $1`, [id]);
  if (!r.rows[0]) throw new Error('voucher row vanished'); // redemptions rows are never deleted by the app
  return toStaffVoucher(r.rows[0]);
}

/* ------------------------------------------------------------------ helpers */

async function findByStaffKey(db: Queryable, staffId: number, key: string) {
  const r = await db.query<{ id: number; voucher_code: string }>(
    'SELECT id, voucher_code FROM redemptions WHERE used_by_user_id = $1 AND used_idempotency_key = $2',
    [staffId, key],
  );
  return r.rows[0] ?? null;
}

const mismatch = () =>
  new HttpError(422, 'IDEMPOTENCY_KEY_MISMATCH', 'This idempotency key was already used for a different voucher.');
const notFound = () => new HttpError(404, 'VOUCHER_NOT_FOUND', 'No voucher with this code.');
const alreadyUsed = (voucher: StaffVoucher) =>
  new HttpError(409, 'ALREADY_USED', 'This voucher has already been used.', { voucher });
const expired = (voucher: StaffVoucher) =>
  new HttpError(409, 'VOUCHER_EXPIRED', "This voucher has expired and can't be used.", { voucher });

type Outcome =
  | { kind: 'validated'; id: number }
  | { kind: 'replay'; id: number }
  | { kind: 'mismatch' }
  | { kind: 'not_found' }
  | { kind: 'used'; id: number }
  | { kind: 'expired'; id: number }
  | { kind: 'key_race' };

/** Steps 6-11. Every non-'validated' outcome is returned after ROLLBACK by the caller. */
async function validateInTransaction(client: DbClient, staffId: number, code: string, key: string): Promise<Outcome> {
  // 6. Lock the voucher row only (no users / reward_items lock).
  const sel = await client.query<{ id: number; status: 'Active' | 'Used' | 'Expired' }>(
    `SELECT r.id,
            voucher_status(r.used_at, r.created_at + make_interval(days => ri.voucher_valid_days), now()) AS status
       FROM redemptions r
       JOIN reward_items ri ON ri.id = r.item_id
      WHERE r.voucher_code = $1
      FOR UPDATE OF r`,
    [code],
  );

  // 7. Re-check the key after the lock (a parallel same-key request may have committed first).
  const raced = await findByStaffKey(client, staffId, key);
  if (raced) return raced.voucher_code === code ? { kind: 'replay', id: raced.id } : { kind: 'mismatch' };

  // 8-9.
  const row = sel.rows[0];
  if (!row) return { kind: 'not_found' };
  if (row.status === 'Used') return { kind: 'used', id: row.id };
  if (row.status === 'Expired') return { kind: 'expired', id: row.id };

  // 10. Mark used, attributed to this staff user, with the key.
  try {
    const upd = await client.query(
      `UPDATE redemptions SET used_at = now(), used_by_user_id = $2, used_idempotency_key = $3
        WHERE id = $1 AND used_at IS NULL`,
      [row.id, staffId, key],
    );
    if (upd.rowCount !== 1) return { kind: 'used', id: row.id };
  } catch (err) {
    if (isUniqueViolation(err, 'idx_redemptions_used_by_idempotency')) return { kind: 'key_race' };
    throw err;
  }

  // 11.
  await staffHooks.afterUpdate?.(client);
  return { kind: 'validated', id: row.id };
}

/* ------------------------------------------------------------------ route */

export const staffRouter = Router();
staffRouter.use(requireSession, requireAdminWith('Only staff can validate vouchers.'));

staffRouter.post('/vouchers/redeem', async (req, res) => {
  const staffId = sessionUserId(req);
  const body = bodyOf(req.body);

  // 2. Validate (no DB yet). Format errors never count toward the rate limit.
  const code = normaliseVoucherCode(body.voucher_code);
  if (code === null) throw validationError({ voucher_code: VOUCHER_CODE_FIELD_ERROR }, VOUCHER_CODE_FIELD_ERROR);
  const key = readIdempotencyKey(req, body);

  const replay = async (id: number) => {
    const voucher = await loadStaffVoucher(getPool(), id);
    res.set('Idempotent-Replayed', 'true');
    res.status(200).json({ voucher, replayed: true });
  };
  /** Steps 3 / 7 / 10 (23505): replay for the same code, 422 for another code; null if the key is unused. */
  const replayOrMismatch = async (): Promise<boolean> => {
    const existing = await findByStaffKey(getPool(), staffId, key);
    if (!existing) return false;
    if (existing.voucher_code !== code) throw mismatch();
    await replay(existing.id);
    return true;
  };

  // 3. Fast-path replay (never rate limited).
  if (await replayOrMismatch()) return;

  // 4. Rate limit (R11.14): before any voucher lookup.
  const wait = retryAfterSeconds(staffId);
  if (wait !== null) {
    res.set('Retry-After', String(wait));
    throw new HttpError(429, 'RATE_LIMITED', `Too many unknown codes. Try again in ${wait} seconds.`, {
      retry_after_seconds: wait,
    });
  }

  // 5-11.
  const client = await getPool().connect();
  let outcome: Outcome;
  try {
    await client.query('BEGIN'); // READ COMMITTED
    try {
      outcome = await validateInTransaction(client, staffId, code, key);
      await client.query(outcome.kind === 'validated' ? 'COMMIT' : 'ROLLBACK');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      const e = err as { code?: string; message?: string };
      // 13. Log without the voucher owner's data (no row values, no pg "detail").
      console.error(`[staff-validate] rolled back: ${[e?.code, e?.message ?? 'unknown error'].filter(Boolean).join(' ')}`);
      throw new HttpError(500, 'INTERNAL_ERROR', 'Something went wrong. Please try again.');
    }
  } finally {
    client.release();
  }

  switch (outcome.kind) {
    case 'validated': {
      // 12.
      const voucher = await loadStaffVoucher(getPool(), outcome.id);
      res.status(200).json({ voucher, replayed: false });
      return;
    }
    case 'replay':
      await replay(outcome.id);
      return;
    case 'mismatch':
      throw mismatch();
    case 'key_race':
      // A parallel request from this staff user with the same key committed first.
      if (await replayOrMismatch()) return;
      throw new HttpError(500, 'INTERNAL_ERROR', 'Something went wrong. Please try again.');
    case 'not_found':
      recordFailure(staffId);
      throw notFound();
    case 'used':
      throw alreadyUsed(await loadStaffVoucher(getPool(), outcome.id));
    case 'expired':
      throw expired(await loadStaffVoucher(getPool(), outcome.id));
  }
});
