/**
 * E4 (catalog + atomic redemption) and E5 (My Rewards wallet).
 *
 * Redemption = ONE transaction: lock users FOR UPDATE -> idempotency re-check -> expiry pass ->
 * lock reward_items FOR UPDATE -> address -> stock -> balance -> ledger INSERT -> stock UPDATE ->
 * redemption INSERT (code-collision retry under a SAVEPOINT) -> COMMIT. Any failure rolls back everything.
 *
 * Mark-as-used never writes point_ledger and never touches stock (R5.5).
 */
import { randomInt } from 'node:crypto';
import { Router, type Request } from 'express';
import { getPool, isUniqueViolation, withTransaction, type DbClient, type Queryable } from './db.js';
import { HttpError } from './errors.js';
import { requireSession, sessionUserId } from './auth.js';
import { applyExpiryAdjustments, getBalance, lockUser, settledBalance } from './ledger.js';
import {
  bodyOf,
  IDEMPOTENCY_KEY_RE,
  isPositiveInt4,
  parseIdParam,
  validateAddress,
  type ShippingAddress,
} from './validation.js';

export const rewardsRouter = Router();
rewardsRouter.use(requireSession);

/* ------------------------------------------------------------------ voucher object (shared SELECT) */

const VOUCHER_SELECT = `
  SELECT r.id, r.redemption_code, r.voucher_code, r.cost, r.fulfillment, r.created_at, r.used_at,
         r.address_name, r.address_street, r.address_city, r.address_postal_code, r.address_country,
         ri.id AS item_id, ri.title AS item_title, COALESCE(ri.image_url, ri.image) AS item_image,
         r.created_at + make_interval(days => ri.voucher_valid_days)                                   AS voucher_expires_at,
         voucher_status(r.used_at, r.created_at + make_interval(days => ri.voucher_valid_days), now()) AS status
    FROM redemptions r
    JOIN reward_items ri ON ri.id = r.item_id`;

interface VoucherRow {
  id: number;
  redemption_code: string;
  voucher_code: string;
  cost: number;
  fulfillment: 'digital' | 'physical';
  created_at: Date;
  used_at: Date | null;
  address_name: string | null;
  address_street: string | null;
  address_city: string | null;
  address_postal_code: string | null;
  address_country: string | null;
  item_id: number;
  item_title: string;
  item_image: string | null;
  voucher_expires_at: Date;
  status: 'Active' | 'Used' | 'Expired';
}

function toVoucher(r: VoucherRow) {
  return {
    id: r.id,
    redemption_code: r.redemption_code,
    voucher_code: r.voucher_code,
    item: { id: r.item_id, title: r.item_title, image: r.item_image, fulfillment: r.fulfillment },
    cost: r.cost,
    status: r.status,
    created_at: r.created_at,
    voucher_expires_at: r.voucher_expires_at,
    used_at: r.used_at,
    address:
      r.fulfillment === 'physical' && r.address_name !== null
        ? {
            name: r.address_name,
            street: r.address_street,
            city: r.address_city,
            postal_code: r.address_postal_code,
            country: r.address_country,
          }
        : null,
  };
}
export type Voucher = ReturnType<typeof toVoucher>;

async function loadVoucher(db: Queryable, userId: number, id: number): Promise<Voucher | null> {
  const r = await db.query<VoucherRow>(`${VOUCHER_SELECT} WHERE r.user_id = $1 AND r.id = $2`, [userId, id]);
  return r.rows[0] ? toVoucher(r.rows[0]) : null;
}

const voucherNotFound = () => new HttpError(404, 'VOUCHER_NOT_FOUND', 'Voucher not found.');
export const badId = () => new HttpError(400, 'VALIDATION_ERROR', 'Invalid id.', { fields: { id: 'Must be a positive integer.' } });

/* ------------------------------------------------------------------ catalog */

// R7.3: the JSON field stays `image`; an uploaded object-storage URL wins over the legacy column.
const CATALOG_COLUMNS =
  'id, slug, title, cost, stock, (stock > 0) AS in_stock, fulfillment, COALESCE(image_url, image) AS image';

rewardsRouter.get('/catalog', async (req, res) => {
  const userId = sessionUserId(req);
  const balance = await settledBalance(userId);
  const items = await getPool().query(`SELECT ${CATALOG_COLUMNS} FROM reward_items ORDER BY cost, id`);
  res.json({ balance, items: items.rows });
});

rewardsRouter.get('/items/:id', async (req, res) => {
  const userId = sessionUserId(req);
  const id = parseIdParam(req.params.id);
  if (id === null) throw badId();
  const r = await getPool().query(
    `SELECT ${CATALOG_COLUMNS}, description, terms, voucher_valid_days FROM reward_items WHERE id = $1`,
    [id],
  );
  if (r.rowCount !== 1) throw new HttpError(404, 'UNKNOWN_ITEM', 'This reward is no longer available.');
  const balance = await settledBalance(userId);
  res.json({ balance, item: r.rows[0] });
});

/* ------------------------------------------------------------------ redemption */

export interface GeneratedCodes {
  redemption_code: string;
  voucher_code: string;
}

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
function digits(n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += String(randomInt(10));
  return s;
}

/** R4.6 code generator. Replaceable in-process by tests (QA Q7: collision retry). */
export const codeGenerator = {
  generate(): GeneratedCodes {
    let mid = '';
    for (let i = 0; i < 3; i++) mid += ALNUM[randomInt(ALNUM.length)];
    return { redemption_code: `RDM-${digits(5)}`, voucher_code: `RUN-${mid}-${digits(4)}` };
  },
};

/** Fault-injection seams for QA (AC-4.8 / Q4). No-ops in production. */
export const redeemHooks: {
  afterLedgerInsert?: (client: DbClient) => Promise<void>;
  afterStockUpdate?: (client: DbClient) => Promise<void>;
} = {};

const MAX_CODE_ATTEMPTS = 5;

/** Thrown inside the transaction to roll back and answer with a replay of an existing redemption. */
class ReplaySignal {
  constructor(public readonly redemptionId: number, public readonly itemId: number) {}
}

/** R4.4 key transport (body `idempotency_key` or header `Idempotency-Key`; equal if both). Shared with E6 runs. */
export function readIdempotencyKey(req: Request, body: Record<string, unknown>): string {
  const header = req.get('Idempotency-Key');
  const fromBody = body.idempotency_key;
  const hasHeader = header !== undefined;
  const hasBody = fromBody !== undefined && fromBody !== null;
  if (!hasHeader && !hasBody) {
    throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An idempotency key is required.');
  }
  const invalid = () =>
    new HttpError(400, 'IDEMPOTENCY_KEY_INVALID', 'The idempotency key is invalid (1-128 characters: A-Z, a-z, 0-9, _ or -).');
  if (hasBody && typeof fromBody !== 'string') throw invalid();
  if (hasHeader && hasBody && header !== fromBody) {
    throw new HttpError(400, 'IDEMPOTENCY_KEY_INVALID', 'The Idempotency-Key header and the body idempotency_key differ.');
  }
  const key = (hasBody ? fromBody : header) as string;
  if (!IDEMPOTENCY_KEY_RE.test(key)) throw invalid();
  return key;
}

async function findByKey(db: Queryable, userId: number, key: string) {
  const r = await db.query<{ id: number; item_id: number }>(
    'SELECT id, item_id FROM redemptions WHERE user_id = $1 AND idempotency_key = $2',
    [userId, key],
  );
  return r.rows[0] ?? null;
}

function mismatch(): HttpError {
  return new HttpError(
    422,
    'IDEMPOTENCY_KEY_MISMATCH',
    'This idempotency key was already used for a different reward.',
  );
}

rewardsRouter.post('/redeem', async (req, res) => {
  const userId = sessionUserId(req);
  const body = bodyOf(req.body);

  // 1. Validate (no transaction yet).
  if (!isPositiveInt4(body.item_id)) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'item_id must be a positive integer.', {
      fields: { item_id: 'Must be a positive integer.' },
    });
  }
  const itemId = body.item_id;
  const key = readIdempotencyKey(req, body);

  const replay = async (redemptionId: number) => {
    const voucher = await loadVoucher(getPool(), userId, redemptionId);
    const balance = await settledBalance(userId);
    res.set('Idempotent-Replayed', 'true');
    res.status(200).json({ redemption: voucher, balance, replayed: true });
  };

  // 2. Fast-path replay outside a transaction.
  const existing = await findByKey(getPool(), userId, key);
  if (existing) {
    if (existing.item_id !== itemId) throw mismatch();
    await replay(existing.id);
    return;
  }

  const client = await getPool().connect();
  let outcome: { voucher: Voucher; balance: number } | ReplaySignal;
  try {
    await client.query('BEGIN'); // 3. READ COMMITTED
    try {
      outcome = await redeemInTransaction(client, userId, itemId, key, body.address);
      await client.query('COMMIT'); // 14.
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (err instanceof HttpError || err instanceof ReplaySignal) throw err;
      console.error('[redeem] rolled back:', err);
      throw new HttpError(500, 'ROLLED_BACK', 'The redemption could not be completed. No points were deducted.');
    }
  } catch (err) {
    if (err instanceof ReplaySignal) {
      outcome = err;
    } else {
      throw err;
    }
  } finally {
    client.release(); // 15. always released
  }

  if (outcome instanceof ReplaySignal) {
    if (outcome.itemId !== itemId) throw mismatch();
    await replay(outcome.redemptionId);
    return;
  }
  res.status(201).json({ redemption: outcome.voucher, balance: outcome.balance, replayed: false });
});

async function redeemInTransaction(
  client: DbClient,
  userId: number,
  itemId: number,
  key: string,
  rawAddress: unknown,
): Promise<{ voucher: Voucher; balance: number }> {
  // 4. Serialize every balance change for this user.
  await lockUser(client, userId);

  // 5. Re-check idempotency inside the lock (a racing same-key request may have committed).
  const raced = await findByKey(client, userId, key);
  if (raced) throw new ReplaySignal(raced.id, raced.item_id);

  // 6. Expiry pass inside this transaction, before the balance check.
  await applyExpiryAdjustments(client, userId);

  // 7. Lock the item row (users -> reward_items lock order).
  const itemRes = await client.query<{
    id: number;
    cost: number;
    stock: number;
    fulfillment: 'digital' | 'physical';
  }>('SELECT id, cost, stock, fulfillment, voucher_valid_days, title, image FROM reward_items WHERE id = $1 FOR UPDATE', [
    itemId,
  ]);
  const item = itemRes.rows[0];
  if (!item) throw new HttpError(404, 'UNKNOWN_ITEM', 'This reward is no longer available.');

  // 8. Physical items need a full shipping address; digital items ignore any address.
  let address: ShippingAddress | null = null;
  if (item.fulfillment === 'physical') {
    const v = validateAddress(rawAddress);
    if (!v.address) {
      throw new HttpError(400, 'INVALID_ADDRESS', 'Please provide a complete shipping address.', { fields: v.fields });
    }
    address = v.address;
  }

  // 9. Stock before balance.
  if (item.stock <= 0) throw new HttpError(409, 'OUT_OF_STOCK', 'This reward is out of stock.');

  // 10. Balance (SUM(delta), after the expiry pass).
  const balance = await getBalance(client, userId);
  if (balance < item.cost) {
    throw new HttpError(409, 'INSUFFICIENT_POINTS', 'You do not have enough points for this reward.', {
      balance,
      cost: item.cost,
      points_needed: item.cost - balance,
    });
  }

  // 11. Deduct points: one negative ledger row.
  const ledger = await client.query<{ id: number }>(
    `INSERT INTO point_ledger (user_id, delta, reason) VALUES ($1, $2, 'redemption') RETURNING id`,
    [userId, -item.cost],
  );
  const ledgerId = ledger.rows[0].id;
  await redeemHooks.afterLedgerInsert?.(client);

  // 12. Defensive stock guard (CHECK stock >= 0 backs it up).
  const stock = await client.query('UPDATE reward_items SET stock = stock - 1 WHERE id = $1 AND stock > 0', [itemId]);
  if (stock.rowCount !== 1) throw new HttpError(409, 'OUT_OF_STOCK', 'This reward is out of stock.');
  await redeemHooks.afterStockUpdate?.(client);

  // 13. Insert the redemption, retrying on code collisions under a savepoint.
  let redemptionId: number | null = null;
  for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS && redemptionId === null; attempt++) {
    const codes = codeGenerator.generate();
    await client.query('SAVEPOINT code_gen');
    try {
      const ins = await client.query<{ id: number }>(
        `INSERT INTO redemptions (redemption_code, voucher_code, user_id, item_id, ledger_id, cost, fulfillment,
                                  idempotency_key, address_name, address_street, address_city,
                                  address_postal_code, address_country)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id`,
        [
          codes.redemption_code,
          codes.voucher_code,
          userId,
          itemId,
          ledgerId,
          item.cost,
          item.fulfillment,
          key,
          address?.name ?? null,
          address?.street ?? null,
          address?.city ?? null,
          address?.postal_code ?? null,
          address?.country ?? null,
        ],
      );
      await client.query('RELEASE SAVEPOINT code_gen');
      redemptionId = ins.rows[0].id;
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT code_gen');
      if (isUniqueViolation(err, 'redemptions_redemption_code_key') || isUniqueViolation(err, 'redemptions_voucher_code_key')) {
        continue; // regenerate and retry
      }
      if (isUniqueViolation(err, 'idx_redemptions_user_idempotency')) {
        const other = await findByKey(getPool(), userId, key);
        if (other) throw new ReplaySignal(other.id, other.item_id);
      }
      throw err;
    }
  }
  if (redemptionId === null) throw new Error('redemption code generation retries exhausted');

  const voucher = await loadVoucher(client, userId, redemptionId);
  if (!voucher) throw new Error('redemption row not visible after insert');
  return { voucher, balance: balance - item.cost };
}

/* ------------------------------------------------------------------ wallet (E5) */

rewardsRouter.get('/wallet', async (req, res) => {
  const userId = sessionUserId(req);
  const r = await getPool().query<VoucherRow>(
    `${VOUCHER_SELECT} WHERE r.user_id = $1 ORDER BY r.created_at DESC, r.id DESC`,
    [userId],
  );
  res.json({ vouchers: r.rows.map(toVoucher) });
});

rewardsRouter.get('/vouchers/:id', async (req, res) => {
  const userId = sessionUserId(req);
  const id = parseIdParam(req.params.id);
  if (id === null) throw badId();
  const voucher = await loadVoucher(getPool(), userId, id);
  if (!voucher) throw voucherNotFound();
  res.json({ voucher });
});

rewardsRouter.post('/vouchers/:id/use', async (req, res) => {
  const userId = sessionUserId(req);
  const id = parseIdParam(req.params.id);
  if (id === null) throw badId();
  // Any request body is ignored (no user_id / used_at is ever read).

  type Outcome = 'used' | 'not_found' | 'already_used' | 'expired';
  let outcome: Outcome;
  try {
    outcome = await withTransaction(async (client): Promise<Outcome> => {
      const r = await client.query<{ id: number; used_at: Date | null; expired: boolean }>(
        `SELECT r.id, r.used_at,
                (now() >= r.created_at + make_interval(days => ri.voucher_valid_days)) AS expired
           FROM redemptions r JOIN reward_items ri ON ri.id = r.item_id
          WHERE r.id = $1 AND r.user_id = $2
          FOR UPDATE OF r`,
        [id, userId],
      );
      const row = r.rows[0];
      if (!row) return rollbackWith('not_found');
      if (row.used_at !== null) return rollbackWith('already_used');
      if (row.expired) return rollbackWith('expired');
      const upd = await client.query(
        'UPDATE redemptions SET used_at = now() WHERE id = $1 AND user_id = $2 AND used_at IS NULL',
        [id, userId],
      );
      if (upd.rowCount !== 1) return rollbackWith('already_used');
      return 'used';
    });
  } catch (err) {
    if (err instanceof RollbackOutcome) outcome = err.outcome as Outcome;
    else if (err instanceof HttpError) throw err;
    else {
      console.error('[mark-used] rolled back:', err);
      throw new HttpError(500, 'INTERNAL_ERROR', 'Something went wrong. Please try again.');
    }
  }

  if (outcome === 'not_found') throw voucherNotFound();
  const voucher = await loadVoucher(getPool(), userId, id);
  if (!voucher) throw voucherNotFound();
  if (outcome === 'already_used') {
    throw new HttpError(409, 'ALREADY_USED', 'This voucher has already been used.', { voucher });
  }
  if (outcome === 'expired') {
    throw new HttpError(409, 'VOUCHER_EXPIRED', "This voucher has expired and can't be used.", { voucher });
  }
  res.status(200).json({ voucher });
});

/** Throwing this from a withTransaction callback forces ROLLBACK and carries the outcome out. */
class RollbackOutcome {
  constructor(public readonly outcome: string) {}
}
function rollbackWith(outcome: string): never {
  throw new RollbackOutcome(outcome);
}
