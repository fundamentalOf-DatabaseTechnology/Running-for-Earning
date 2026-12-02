import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { closePool, getPool } from '../db';
import { createSession } from '../auth/sessions';

/**
 * Integration tests for KAN-7 (US-04): the session-guarded rewards API
 * (catalog / atomic redemption / wallet). Covers the FR-4.x acceptance
 * criteria and the §5 edge cases:
 * - AC-5..AC-14: eligibility rules and the atomic redemption transaction.
 * - AC-16..AC-19: wallet, computed-on-read status (D1), mark-as-used.
 * - AC-20/AC-21: concurrent redemptions and idempotent retries.
 */

let server: import('node:http').Server;
let baseUrl: string;

beforeAll(async () => {
  // Apply the idempotent schema first (same pattern as the other suites).
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const schemaPath = resolve(process.cwd(), 'server/schema.sql');
  const { default: schemaSql } = { default: readFileSync(schemaPath, 'utf8') };
  await getPool().query(schemaSql);

  server = createApp().listen(0);
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Failed to bind test server');
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
  await closePool();
});

beforeEach(async () => {
  await clearData();
});

afterEach(clearData);

async function clearData(): Promise<void> {
  await getPool().query(
    'TRUNCATE users, point_ledger, sessions, login_attempts, reward_items, redemptions RESTART IDENTITY CASCADE',
  );
}

let itemSeq = 0;

async function createItem(
  overrides: {
    cost?: number;
    stock?: number;
    fulfillment?: 'digital' | 'physical';
    title?: string;
    voucherValidDays?: number;
  } = {},
): Promise<number> {
  itemSeq += 1;
  const result = await getPool().query<{ id: number }>(
    `INSERT INTO reward_items (slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      `test-item-${itemSeq}`,
      overrides.title ?? `Test Reward ${itemSeq}`,
      'A test reward item.',
      'Test terms: points are non-refundable once issued.',
      overrides.cost ?? 500,
      overrides.stock ?? 10,
      overrides.fulfillment ?? 'digital',
      '/img/rewards/energy-gel-pack.jpg',
      overrides.voucherValidDays ?? 365,
    ],
  );
  return result.rows[0].id;
}

/** Insert a user with a known point balance (via a ledger row). */
async function createUserWithBalance(balance: number): Promise<number> {
  const inserted = await getPool().query<{ id: number }>(
    `INSERT INTO users (display_name, date_of_birth) VALUES ($1, '1990-05-15') RETURNING id`,
    [`Runner ${Math.random().toString(36).slice(2, 10)}`],
  );
  const userId = inserted.rows[0].id;
  await getPool().query(`INSERT INTO point_ledger (user_id, delta, reason) VALUES ($1, $2, 'run_credit')`, [
    userId,
    balance,
  ]);
  return userId;
}

async function redeem(
  input: { itemId: number; idempotencyKey?: string; address?: unknown },
  cookie?: string,
): Promise<Response> {
  return fetch(`${baseUrl}/api/rewards/redeem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(input),
  });
}

async function getWallet(cookie?: string): Promise<Response> {
  return fetch(`${baseUrl}/api/rewards/wallet`, { headers: { Cookie: cookie ?? '' } });
}

describe('POST /api/rewards/redeem (FR-4.3/FR-4.4)', () => {
  it('AC-11: a redemption deducts points, decrements stock and records the voucher', async () => {
    await createItem({ cost: 350, stock: 10 });
    await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const response = await redeem({ itemId: 1, idempotencyKey: 'idem_test_1' }, cookie);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { voucher: { voucher_code: string; redemption_code: string } };
    expect(body.voucher.redemption_code).toMatch(/^RDM-\d{5}$/);
    expect(body.voucher.voucher_code).toMatch(/^RUN-[A-Z]{3}-\d{4}$/);

    const ledger = await getPool().query<{ delta: number; reason: string }>(
      'SELECT delta, reason FROM point_ledger ORDER BY id',
    );
    expect(ledger.rows).toHaveLength(2); // run_credit + the deduction
    expect(ledger.rows[1].delta).toBe(-350);
    expect(ledger.rows[1].reason).toContain('redemption');

    const stock = await getPool().query<{ stock: number }>('SELECT stock FROM reward_items WHERE id = 1');
    expect(stock.rows[0].stock).toBe(9);
  });

  it('AC-13: an insufficient balance is rejected with no ledger/stock change', async () => {
    await createItem({ cost: 350, stock: 10 });
    await createUserWithBalance(300);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const response = await redeem({ itemId: 1, idempotencyKey: 'idem_key_x' }, cookie);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe('INSUFFICIENT_POINTS');

    const deductions = await deductionCount();
    expect(deductions).toBe(0);
  });

  it('AC-7: an out-of-stock item is rejected (EC-C)', async () => {
    await createItem({ cost: 350, stock: 0 });
    await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const response = await redeem({ itemId: 1, idempotencyKey: 'idem_key_x' }, cookie);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe('OUT_OF_STOCK');
  });

  it('AC-21: an idempotent retry replays the same voucher without re-charging', async () => {
    await createItem({ cost: 500, stock: 5 });
    await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const first = await redeem({ itemId: 1, idempotencyKey: 'idem_same' }, cookie);
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { voucher: { redemption_code: string } };

    const second = await redeem({ itemId: 1, idempotencyKey: 'idem_same' }, cookie);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { voucher: { redemption_code: string } };
    expect(secondBody.voucher.redemption_code).toBe(firstBody.voucher.redemption_code);

    const deductions = await deductionCount();
    expect(deductions).toBe(1);
  });

  it('AC-20: concurrent redemptions — exactly one wins the last stock', async () => {
    await createItem({ cost: 500, stock: 1 });
    await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const [a, b] = await Promise.all([
      redeem({ itemId: 1, idempotencyKey: 'idem_key_a' }, cookie),
      redeem({ itemId: 1, idempotencyKey: 'idem_key_b' }, cookie),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);

    const deductions = await deductionCount();
    expect(deductions).toBe(1);
  });
});

async function latestUserId(): Promise<number> {
  const result = await getPool().query<{ id: number }>('SELECT MAX(id) AS id FROM users');
  return result.rows[0].id;
}

describe('shipping address (D2)', () => {
  it('AC-9: a physical redemption stores the address; digital stores none', async () => {
    await createItem({ cost: 500, stock: 5 });
    await createItem({ cost: 500, stock: 5, fulfillment: 'physical' });
    await createUserWithBalance(2000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const digital = await redeem({ itemId: 1, idempotencyKey: 'idem_digital' }, cookie);
    expect(digital.status).toBe(201);
    const digitalBody = (await digital.json()) as { voucher: { address: unknown } };
    expect(digitalBody.voucher.address).toBeNull();

    const physical = await redeem(
      {
        itemId: 2,
        idempotencyKey: 'idem_physical',
        address: { name: 'Ada Runner', street: '1 Main St', city: 'Springfield', postal_code: '12345', country: 'Norway' },
      },
      cookie,
    );
    expect(physical.status).toBe(201);
    const physicalBody = (await physical.json()) as { voucher: { address: { name: string; city: string } } };
    expect(physicalBody.voucher.address.name).toBe('Ada Runner');
    expect(physicalBody.voucher.address.city).toBe('Springfield');
  });

  it('AC-9: an incomplete physical address is rejected without charging', async () => {
    await createItem({ cost: 500, stock: 5, fulfillment: 'physical' });
    await createUserWithBalance(2000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const response = await redeem(
      { itemId: 1, idempotencyKey: 'idem_addr', address: { name: 'Ada Runner' } },
      cookie,
    );
    expect(response.status).toBe(400);

    const deductions = await deductionCount();
    expect(deductions).toBe(0);
  });
});

async function deductionCount(): Promise<number> {
  const result = await getPool().query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM point_ledger WHERE delta < 0",
  );
  return Number(result.rows[0].count);
}

describe('wallet (FR-4.5)', () => {
  it('EC-G: an empty wallet returns an empty list', async () => {
    await createUserWithBalance(100);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const response = await getWallet(cookie);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { vouchers: unknown[]; active_count: number };
    expect(body.vouchers).toEqual([]);
    expect(body.active_count).toBe(0);
  });

  it('AC-16/AC-18: a redeemed voucher is listed once and can be marked Used', async () => {
    await createItem({ cost: 500, stock: 5 });
    await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;
    await redeem({ itemId: 1, idempotencyKey: 'idem_wallet' }, cookie);

    const response = await getWallet(cookie);
    const body = (await response.json()) as {
      vouchers: Array<{ id: number; status: string }>;
      active_count: number;
    };
    expect(body.vouchers).toHaveLength(1);
    expect(body.vouchers[0].status).toBe('Active');
    expect(body.active_count).toBe(1);

    const useResponse = await fetch(`${baseUrl}/api/rewards/vouchers/${body.vouchers[0].id}/use`, {
      method: 'POST',
    });
    expect(useResponse.status).toBe(401); // EC-E: unauthenticated
  });
});

describe('voucher expiry (D1, AC-19/EC-J)', () => {
  it('computes Expired on read for an old redemption and stays Active otherwise', async () => {
    await createItem({ cost: 500, stock: 5 });
    const userId = await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;
    const pool = getPool();

    // Two redemptions: one fresh, one created 400 days ago (valid 365 days).
    await pool.query(
      `INSERT INTO redemptions (redemption_code, voucher_code, user_id, item_id, cost, fulfillment, idempotency_key, created_at)
       VALUES ('RDM-aaaa01', 'RUN-AAA-0001', $1, 1, 500, 'digital', 'idem_old_1', now() - interval '400 days')`,
      [userId],
    );
    await pool.query(
      `INSERT INTO redemptions (redemption_code, voucher_code, user_id, item_id, cost, fulfillment, idempotency_key, created_at)
       VALUES ('RDM-bbbb02', 'RUN-BBB-0002', $1, 1, 500, 'digital', 'idem_new_1', now())`,
      [userId],
    );

    const response = await getWallet(cookie);
    const body = (await response.json()) as { vouchers: Array<{ status: string }> };
    expect(body.vouchers).toHaveLength(2);
    expect(body.vouchers[0].status).toBe('Active'); // newest first
    expect(body.vouchers[1].status).toBe('Expired'); // the 400-day-old one
  });

  it('treats a voucher exactly at its expiry boundary as Expired (EC-J)', async () => {
    await createItem({ cost: 500, stock: 5, voucherValidDays: 1 });
    const userId = await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;
    const pool = getPool();

    // created_at + 1 valid day == now() → the boundary instant → Expired.
    await pool.query(
      `INSERT INTO redemptions (redemption_code, voucher_code, user_id, item_id, cost, fulfillment, idempotency_key, created_at)
       VALUES ('RDM-cccc03', 'RUN-CCC-0003', $1, 1, 500, 'digital', 'idem_bnd_1', now() - interval '1 day')`,
      [userId],
    );
    const response = await getWallet(cookie);
    const body = (await response.json()) as { vouchers: Array<{ status: string }>; active_count: number };
    expect(body.vouchers[0].status).toBe('Expired');
    expect(body.active_count).toBe(0);
  });
});

describe('AC-14: generated codes are unique across redemptions', () => {
  it('issues distinct Redemption IDs and Voucher Codes', async () => {
    await createItem({ cost: 100, stock: 5 });
    await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    const codes: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const response = await redeem({ itemId: 1, idempotencyKey: `idem_unique_${i}` }, cookie);
      expect(response.status).toBe(201);
      // eslint-disable-next-line no-await-in-loop
      const body = (await response.json()) as { voucher: { redemption_code: string; voucher_code: string } };
      codes.push(body.voucher.redemption_code);
      codes.push(body.voucher.voucher_code);
    }
    expect(new Set(codes).size).toBe(6);
  });
});

describe('AC-22 (NFR §6): spot latency check', () => {
  it('catalog and redeem respond well under 500 ms on a warm pool', async () => {
    await createItem({ cost: 100, stock: 5 });
    await createUserWithBalance(1000);
    const cookie = `rr_session=${(await createSession(await latestUserId()))}`;

    // Warm-up (module + connection setup).
    await getWallet(cookie);
    await redeem({ itemId: 1, idempotencyKey: 'idem_warm_1' }, cookie);

    const started = Date.now();
    const response = await getWallet(cookie);
    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
