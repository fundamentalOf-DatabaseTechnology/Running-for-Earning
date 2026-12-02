import { getPool } from './db';
import { applyExpiryAdjustments } from './ledger';

/**
 * KAN-7 (US-04) — reward catalog, atomic redemption and wallet domain.
 *
 * Design (BRD §4.4 + handoff spec):
 * - `reward_items` is the catalog (D3: seeded, no admin UI in MVP).
 * - `redemptions` stores the voucher audit trail (Redemption ID, Voucher
 *   Code, cost, address inputs, used_at). Per D1 there is NO persisted
 *   status column: the wallet computes Active/Used/Expired on read from
 *   `used_at` and `created_at + item.voucher_valid_days` (strict `<`).
 * - `redeem` runs in ONE DB transaction (AC-11): lock the item row
 *   (SELECT ... FOR UPDATE), re-validate balance & stock server-side,
 *   insert one immutable point_ledger deduction row, decrement stock,
 *   and insert the redemption record — committed together or not at all
 *   (AC-12 rollback). The client idempotency key makes retries of the
 *   same attempt replay the original result instead of double-charging
 *   (AC-21, EC-H).
 * - point_ledger stays append-only: KAN-7 only ever INSERTs deduction
 *   rows (delta = -cost, expires_at NULL) and never UPDATEs/DELETEs (AC-23).
 */

export type Fulfillment = 'digital' | 'physical';

export interface RewardItem {
  id: number;
  slug: string;
  title: string;
  description: string;
  terms: string;
  cost: number;
  stock: number;
  fulfillment: Fulfillment;
  image: string;
  voucher_valid_days: number;
}

export type VoucherStatus = 'Active' | 'Used' | 'Expired';

export interface Voucher {
  id: number;
  redemption_code: string;
  voucher_code: string;
  item_id: number;
  item_title: string;
  item_image: string;
  item_slug: string;
  cost: number;
  fulfillment: Fulfillment;
  status: VoucherStatus;
  redeemed_at: string;
  voucher_expires_at: string;
  used_at: string | null;
  address: ShippingAddress | null;
}

export interface ShippingAddress {
  name: string;
  street: string;
  city: string;
  postal_code: string;
  country: string;
}

/** Machine-readable redemption failure reasons (client-displayable). */
export type RedeemErrorCode =
  | 'UNKNOWN_ITEM'
  | 'OUT_OF_STOCK'
  | 'INSUFFICIENT_POINTS'
  | 'INVALID_ADDRESS'
  | 'ROLLED_BACK';

export class RedeemError extends Error {
  code: RedeemErrorCode;
  /** Per-field address errors when code === 'INVALID_ADDRESS' (AC-9). */
  fieldErrors?: Record<string, string>;

  constructor(code: RedeemErrorCode, message: string, fieldErrors?: Record<string, string>) {
    super(message);
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

/** D1 (computed on read): Used wins, then the strict boundary (EC-J). */
export function computeVoucherStatus(
  usedAt: Date | string | null,
  redeemedAt: Date | string,
  voucherValidDays: number,
  now: Date = new Date(),
): VoucherStatus {
  if (usedAt !== null) return 'Used';
  const redeemed = redeemedAt instanceof Date ? redeemedAt : new Date(redeemedAt);
  const expiresAt = new Date(redeemed.getTime() + voucherValidDays * 24 * 60 * 60 * 1000);
  // At the boundary instant the voucher counts as Expired ("Active until
  // the boundary instant, Expired from it", EC-J).
  return expiresAt.getTime() <= now.getTime() ? 'Expired' : 'Active';
}

/** D2: all five address fields are mandatory for physical items (AC-9). */
export function validateShippingAddress(
  input: unknown,
): { address: ShippingAddress } | { errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const raw = (input ?? {}) as Record<string, unknown>;
  const fields: Array<[keyof ShippingAddress, string]> = [
    ['name', 'Recipient name is required.'],
    ['street', 'Street is required.'],
    ['city', 'City is required.'],
    ['postal_code', 'Postal code is required.'],
    ['country', 'Country is required.'],
  ];
  const address: ShippingAddress = { name: '', street: '', city: '', postal_code: '', country: '' };
  let ok = true;
  for (const [key, message] of fields) {
    const value = typeof raw[key] === 'string' ? (raw[key] as string).trim() : '';
    if (!value) {
      errors[key] = message;
      ok = false;
    } else if (value.length > 200) {
      errors[key] = 'Must be 200 characters or fewer.';
      ok = false;
    } else {
      address[key] = value;
    }
  }
  return ok ? { address } : { errors };
}

const RDM_CODE_ATTEMPTS = 6;

function randomRedemptionCode(): string {
  return `RDM-${Math.floor(Math.random() * 100000).toString().padStart(5, '0')}`;
}

function randomVoucherCode(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let suffix = '';
  for (let i = 0; i < 3; i += 1) {
    suffix += letters[Math.floor(Math.random() * letters.length)];
  }
  return `RUN-${suffix}-${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`;
}

/** True when the unique-index violation is on one of the generated codes. */
function isCodeCollision(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === '23505'
  );
}

/**
 * Read a redemption committed by a CONCURRENT request with the same
 * idempotency key (EC-H double-submit): returns its voucher so the
 * duplicate request replays the original result instead of erroring.
 */
async function findCommittedVoucherByAttempt(
  userId: number,
  idempotencyKey: string,
): Promise<Voucher | null> {
  const result = await getPool().query<{ id: number }>(
    'SELECT id FROM redemptions WHERE user_id = $1 AND idempotency_key = $2',
    [userId, idempotencyKey],
  );
  if (result.rows.length === 0) return null;
  const voucher = await getVoucher(userId, result.rows[0].id);
  return voucher ?? null;
}

export interface RedeemInput {
  userId: number;
  itemId: number;
  idempotencyKey: string;
  address?: ShippingAddress | null;
}

export interface RedeemResult {
  /** 'replayed' = same idempotency key as an already-committed attempt (AC-21). */
  outcome: 'created' | 'replayed';
  voucher: Voucher;
}

/**
 * AC-11: atomic redemption. Every failure rolls the whole transaction back
 * (no ledger row, no stock decrement, no voucher, no address — AC-12).
 */
export async function redeemReward(input: RedeemInput): Promise<RedeemResult> {
  const pool = getPool();

  // AC-21/EC-H idempotent replay: a committed attempt with the same key
  // returns the ORIGINAL result (same codes) without charging again.
  const existing = await pool.query(
    `SELECT r.id
       FROM redemptions r
      WHERE r.user_id = $1 AND r.idempotency_key = $2`,
    [input.userId, input.idempotencyKey],
  );
  if (existing.rows.length > 0) {
    const voucher = await getVoucher(input.userId, existing.rows[0].id as number);
    if (voucher !== null) {
      return { outcome: 'replayed', voucher };
    }
  }

  // D2/AC-9: validate the address BEFORE opening the transaction so an
  // invalid physical checkout can never touch the DB.
  let address: ShippingAddress | null = null;
  const item = await getRewardItem(input.itemId);
  if (item === null) {
    throw new RedeemError('UNKNOWN_ITEM', 'Reward item not found.');
  }
  if (item.fulfillment === 'physical') {
    if (!input.address) {
      throw new RedeemError(
        'INVALID_ADDRESS',
        'A shipping address is required for physical rewards.',
        {
          name: 'Recipient name is required.',
          street: 'Street is required.',
          city: 'City is required.',
          postal_code: 'Postal code is required.',
          country: 'Country is required.',
        },
      );
    }
    const validated = validateShippingAddress(input.address);
    if ('errors' in validated) {
      throw new RedeemError(
        'INVALID_ADDRESS',
        'A complete shipping address is required for physical rewards.',
        validated.errors,
      );
    }
    address = validated.address;
  }

  // D1/KAN-6: settle expired points first so the balance re-validation
  // below sees the true available balance (AC-13).
  await applyExpiryAdjustments(input.userId);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // (a) lock the item row — serializes concurrent redemptions (AC-20).
    const locked = await client.query<RewardItemRow>(
      `SELECT id, slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days
         FROM reward_items
        WHERE id = $1
        FOR UPDATE`,
      [input.itemId],
    );
    const item = locked.rows[0];
    if (!item) {
      throw new RedeemError('UNKNOWN_ITEM', 'Reward item not found.');
    }

    // (b) server-side stock re-validation (stale client guard, AC-7/AC-20).
    if (item.stock <= 0) {
      throw new RedeemError('OUT_OF_STOCK', 'Out of Stock.');
    }

    // (b) server-side balance re-validation inside the transaction (AC-13).
    const balanceResult = await client.query<{ balance: string | number }>(
      'SELECT COALESCE(SUM(delta), 0)::int AS balance FROM point_ledger WHERE user_id = $1',
      [input.userId],
    );
    const balance = Number(balanceResult.rows[0]?.balance ?? 0);
    if (balance < item.cost) {
      throw new RedeemError(
        'INSUFFICIENT_POINTS',
        `Insufficient point balance — need ${item.cost - balance} more points.`,
      );
    }

    // (c) exactly one immutable ledger deduction row (AC-11c/AC-23).
    const ledgerRow = await client.query<{ id: number }>(
      `INSERT INTO point_ledger (user_id, delta, reason, expires_at)
       VALUES ($1, $2, $3, NULL)
       RETURNING id`,
      [input.userId, -item.cost, `redemption — ${item.title}`],
    );

    // (d) decrement stock (belt-and-braces guard: only when still > 0).
    const decremented = await client.query<{ stock: number }>(
      `UPDATE reward_items
          SET stock = stock - 1
        WHERE id = $1 AND stock > 0
        RETURNING stock`,
      [input.itemId],
    );
    if (decremented.rows.length === 0) {
      throw new RedeemError('OUT_OF_STOCK', 'Out of Stock.');
    }

    // (e) redemption record with collision-safe generated codes (AC-14).
    let inserted: { id: number; redemption_code: string; voucher_code: string } | null = null;
    for (let attempt = 0; attempt < RDM_CODE_ATTEMPTS && inserted === null; attempt += 1) {
      const redemptionCode = randomRedemptionCode();
      const voucherCode = randomVoucherCode();
      try {
        const result = await client.query<{
          id: number;
          redemption_code: string;
          voucher_code: string;
        }>(
          `INSERT INTO redemptions (
             redemption_code, voucher_code, user_id, item_id, cost, ledger_id,
             fulfillment, idempotency_key,
             address_name, address_street, address_city, address_postal_code, address_country
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING id, redemption_code, voucher_code`,
          [
            redemptionCode,
            voucherCode,
            input.userId,
            item.id,
            item.cost,
            ledgerRow.rows[0].id,
            item.fulfillment,
            input.idempotencyKey,
            item.fulfillment === 'physical' ? address?.name ?? null : null,
            item.fulfillment === 'physical' ? address?.street ?? null : null,
            item.fulfillment === 'physical' ? address?.city ?? null : null,
            item.fulfillment === 'physical' ? address?.postal_code ?? null : null,
            item.fulfillment === 'physical' ? address?.country ?? null : null,
          ],
        );
        inserted = result.rows[0];
      } catch (error) {
        // AC-14: a generated-code collision retries generation inside the
        // same transaction instead of failing the redemption. A parallel
        // double-submit of the SAME idempotency key (EC-H) surfaces here as
        // a collision on the idempotency index — replay that attempt.
        if (isCodeCollision(error)) {
          const replayed = await findCommittedVoucherByAttempt(input.userId, input.idempotencyKey);
          if (replayed) {
            // A parallel request with the SAME key already committed (EC-H):
            // signal the outer handler to roll back OUR partial writes and
            // replay the committed result.
            throw new IdempotentReplay(replayed);
          }
          continue;
        }
        throw error;
      }
    }
    if (inserted === null) {
      throw new RedeemError('ROLLED_BACK', 'Transaction rolled back — no points lost.');
    }

    await client.query('COMMIT');

    const voucher = (await getVoucher(input.userId, inserted.id)) as Voucher;
    return { outcome: 'created', voucher };
  } catch (error) {
    // AC-12: any failure aborts the ENTIRE transaction.
    await client.query('ROLLBACK');
    if (error instanceof IdempotentReplay) {
      return { outcome: 'replayed', voucher: error.voucher };
    }
    if (error instanceof RedeemError) throw error;
    console.error('redeemReward failed (rolled back):', error);
    throw new RedeemError('ROLLED_BACK', 'Transaction rolled back — no points lost.');
  } finally {
    client.release();
  }
}

/** Internal: a parallel request committed the same idempotency attempt. */
class IdempotentReplay extends Error {
  voucher: Voucher;
  constructor(voucher: Voucher) {
    super('idempotent replay of a committed attempt');
    this.voucher = voucher;
  }
}

interface RewardItemRow extends RewardItem {}

/** Catalog listing, cheapest first (FR-4.1). */
export async function listRewardItems(): Promise<RewardItem[]> {
  const result = await getPool().query<RewardItemRow>(
    `SELECT id, slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days
       FROM reward_items
      ORDER BY cost ASC, id ASC`,
  );
  return result.rows;
}

export async function getRewardItem(itemId: number): Promise<RewardItem | null> {
  const result = await getPool().query<RewardItemRow>(
    `SELECT id, slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days
       FROM reward_items
      WHERE id = $1`,
    [itemId],
  );
  return result.rows[0] ?? null;
}

interface VoucherRow {
  id: number;
  redemption_code: string;
  voucher_code: string;
  item_id: number;
  title: string;
  slug: string;
  image: string;
  cost: number;
  fulfillment: Fulfillment;
  used_at: Date | string | null;
  created_at: Date | string;
  voucher_valid_days: number;
  address_name: string | null;
  address_street: string | null;
  address_city: string | null;
  address_postal_code: string | null;
  address_country: string | null;
}

function toVoucher(row: VoucherRow, now: Date): Voucher {
  const redeemedAt = row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
  const expiresAt = new Date(redeemedAt.getTime() + row.voucher_valid_days * 24 * 60 * 60 * 1000);
  const hasAddress = row.address_name !== null || row.address_street !== null;
  return {
    id: row.id,
    redemption_code: row.redemption_code,
    voucher_code: row.voucher_code,
    item_id: row.item_id,
    item_title: row.title,
    item_image: row.image,
    item_slug: row.slug,
    cost: row.cost,
    fulfillment: row.fulfillment,
    status: computeVoucherStatus(row.used_at, row.created_at, row.voucher_valid_days, now),
    redeemed_at: redeemedAt.toISOString(),
    voucher_expires_at: expiresAt.toISOString(),
    used_at:
      row.used_at === null
        ? null
        : row.used_at instanceof Date
          ? row.used_at.toISOString()
          : String(row.used_at),
    address: hasAddress
      ? {
          name: row.address_name ?? '',
          street: row.address_street ?? '',
          city: row.address_city ?? '',
          postal_code: row.address_postal_code ?? '',
          country: row.address_country ?? '',
        }
      : null,
  };
}

const VOUCHER_SELECT = `
  SELECT r.id, r.redemption_code, r.voucher_code, r.item_id, r.cost,
         r.fulfillment, r.used_at, r.created_at,
         i.title, i.slug, i.image, i.voucher_valid_days,
         r.address_name, r.address_street, r.address_city,
         r.address_postal_code, r.address_country
    FROM redemptions r
    JOIN reward_items i ON i.id = r.item_id`;

/**
 * FR-4.5/D1: the session user's vouchers with status COMPUTED ON READ
 * (no background job, no persisted status column).
 */
export async function listUserVouchers(
  userId: number,
  now: Date = new Date(),
): Promise<Voucher[]> {
  const result = await getPool().query<VoucherRow>(
    `${VOUCHER_SELECT}
      WHERE r.user_id = $1
      ORDER BY r.created_at DESC, r.id DESC`,
    [userId],
  );
  return result.rows.map((row) => toVoucher(row, now));
}

export async function getVoucher(
  userId: number,
  redemptionId: number,
  now: Date = new Date(),
): Promise<Voucher | null> {
  const result = await getPool().query<VoucherRow>(
    `${VOUCHER_SELECT}
      WHERE r.user_id = $1 AND r.id = $2`,
    [userId, redemptionId],
  );
  return result.rows[0] ? toVoucher(result.rows[0], now) : null;
}

/**
 * AC-18: mark an Active voucher Used (persisted via used_at). Idempotent
 * for an already-Used voucher; Expired vouchers can never be marked Used.
 */
export async function markVoucherUsed(
  userId: number,
  redemptionId: number,
  now: Date = new Date(),
): Promise<{ voucher: Voucher } | { error: 'NOT_FOUND' | 'EXPIRED' }> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query<VoucherRow>(
      `${VOUCHER_SELECT}
        WHERE r.user_id = $1 AND r.id = $2
        FOR UPDATE OF r`,
      [userId, redemptionId],
    );
    if (locked.rows.length === 0) {
      await client.query('ROLLBACK');
      return { error: 'NOT_FOUND' };
    }
    const row = locked.rows[0];
    const status = computeVoucherStatus(row.used_at, row.created_at, row.voucher_valid_days, now);
    if (status === 'Expired') {
      await client.query('ROLLBACK');
      return { error: 'EXPIRED' };
    }
    if (row.used_at === null) {
      await client.query(
        'UPDATE redemptions SET used_at = $3 WHERE id = $1 AND user_id = $2 AND used_at IS NULL',
        [redemptionId, userId, now],
      );
    }
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const voucher = await getVoucher(userId, redemptionId, now);
  return voucher === null ? { error: 'NOT_FOUND' } : { voucher };
}
