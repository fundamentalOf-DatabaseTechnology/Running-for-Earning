/**
 * Suite 3: idempotency (replay) plus rollback seams.
 * AC-4.4, AC-4.5, AC-4.6, AC-4.8, AC-4.10, Q4, Q5, Q6, Q7 (Deck p.6: "same key sent 4x: one voucher, one deduction")
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { codeGenerator, redeemHooks } from '../../src/server/rewards.js';
import {
  api,
  createItem,
  db,
  ITERATIONS,
  ledgerCount,
  redeem,
  redemptionCount,
  resetDb,
  startServer,
  stockOf,
  stopServer,
  sumDelta,
  userWithPoints,
} from './helpers.js';

beforeAll(startServer);
afterAll(stopServer);
beforeEach(resetDb);

const originalGenerate = codeGenerator.generate;
afterEach(() => {
  codeGenerator.generate = originalGenerate;
  delete redeemHooks.afterLedgerInsert;
  delete redeemHooks.afterStockUpdate;
});

describe('Suite 3: idempotency', () => {
  it('AC-4.10 / Q6: same key 4x sequentially -> one 201 then three 200 replays with identical codes; 1 ledger row, 1 redemption, stock -1', async () => {
    const u = await userWithPoints(1000);
    const item = await createItem({ cost: 350, stock: 10 });
    const key = randomUUID();

    const first = await redeem(u, item, key);
    expect(first.status).toBe(201);
    expect(first.body.replayed).toBe(false);
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    for (let i = 0; i < 3; i++) {
      const r = await redeem(u, item, key);
      expect(r.status).toBe(200);
      expect(r.body.replayed).toBe(true);
      expect(r.headers['idempotent-replayed']).toBe('true');
      expect(r.body.redemption).toEqual(first.body.redemption);
      expect(r.body.balance).toBe(650);
    }
    expect(await ledgerCount(u.id, 'redemption')).toBe(1);
    expect(await redemptionCount(u.id)).toBe(1);
    expect(await stockOf(item)).toBe(9);
    expect(await sumDelta(u.id)).toBe(650);
  });

  // 20 > PG_POOL_MAX (10): also exercises pool queueing.
  for (const n of [4, 10, 20]) {
    it(`Q5: same key, ${n} parallel requests -> exactly one 201, ${n - 1} replays, identical codes (x${ITERATIONS})`, async () => {
      for (let it = 0; it < ITERATIONS; it++) {
        await resetDb();
        const u = await userWithPoints(1000);
        const item = await createItem({ cost: 350, stock: 10 });
        const key = randomUUID();

        const results = await Promise.all(Array.from({ length: n }, () => redeem(u, item, key)));
        const created = results.filter((r) => r.status === 201);
        const replays = results.filter((r) => r.status === 200);
        expect(created, `iteration ${it}: ${JSON.stringify(results.map((r) => [r.status, r.body.code]))}`).toHaveLength(1);
        expect(replays).toHaveLength(n - 1);
        for (const r of replays) {
          expect(r.body.replayed).toBe(true);
          expect(r.headers['idempotent-replayed']).toBe('true');
          expect(r.body.redemption.redemption_code).toBe(created[0].body.redemption.redemption_code);
          expect(r.body.redemption.voucher_code).toBe(created[0].body.redemption.voucher_code);
        }
        expect(await ledgerCount(u.id, 'redemption')).toBe(1);
        expect(await redemptionCount(u.id)).toBe(1);
        expect(await stockOf(item)).toBe(9);
        expect(await sumDelta(u.id)).toBe(650);
      }
    });
  }

  it('AC-4.5: same key with a different item -> 422 IDEMPOTENCY_KEY_MISMATCH and nothing changes', async () => {
    const u = await userWithPoints(1000);
    const a = await createItem({ cost: 100, stock: 5 });
    const b = await createItem({ cost: 100, stock: 5 });
    const key = randomUUID();
    expect((await redeem(u, a, key)).status).toBe(201);
    const res = await redeem(u, b, key);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    expect(await stockOf(b)).toBe(5);
    expect(await redemptionCount(u.id)).toBe(1);
    expect(await sumDelta(u.id)).toBe(900);
  });

  it('Q6: the key works from the header or the body interchangeably; a header/body mismatch -> 400', async () => {
    const u = await userWithPoints(1000);
    const item = await createItem({ cost: 100, stock: 5 });
    const key = randomUUID();

    const viaHeader = await api().post('/api/rewards/redeem').set('Cookie', u.cookie).set('Idempotency-Key', key).send({ item_id: item });
    expect(viaHeader.status).toBe(201);
    const viaBody = await api().post('/api/rewards/redeem').set('Cookie', u.cookie).send({ item_id: item, idempotency_key: key });
    expect(viaBody.status).toBe(200);
    expect(viaBody.body.redemption.voucher_code).toBe(viaHeader.body.redemption.voucher_code);
    const both = await api().post('/api/rewards/redeem').set('Cookie', u.cookie).set('Idempotency-Key', key).send({ item_id: item, idempotency_key: key });
    expect(both.status).toBe(200);

    const mismatch = await api()
      .post('/api/rewards/redeem')
      .set('Cookie', u.cookie)
      .set('Idempotency-Key', randomUUID())
      .send({ item_id: item, idempotency_key: randomUUID() });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.code).toBe('IDEMPOTENCY_KEY_INVALID');

    expect(await redemptionCount(u.id)).toBe(1);
    expect(await stockOf(item)).toBe(4);
    expect(await sumDelta(u.id)).toBe(900);
  });

  it('AC-4.6: no key -> 400 IDEMPOTENCY_KEY_REQUIRED; malformed key -> 400 IDEMPOTENCY_KEY_INVALID; no side effects', async () => {
    const u = await userWithPoints(1000);
    const item = await createItem({ cost: 100, stock: 5 });
    const none = await api().post('/api/rewards/redeem').set('Cookie', u.cookie).send({ item_id: item });
    expect(none.status).toBe(400);
    expect(none.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    for (const bad of ['has space', 'x'.repeat(129), 'semi;colon', '']) {
      const r = await redeem(u, item, bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.code).toBe('IDEMPOTENCY_KEY_INVALID');
    }
    expect(await redemptionCount()).toBe(0);
    expect(await stockOf(item)).toBe(5);
  });

  it('Q6: the same key used by a different user is independent (201 for both)', async () => {
    const a = await userWithPoints(500);
    const b = await userWithPoints(500);
    const item = await createItem({ cost: 100, stock: 5 });
    const key = 'shared-key-123';
    const ra = await redeem(a, item, key);
    const rb = await redeem(b, item, key);
    expect(ra.status).toBe(201);
    expect(rb.status).toBe(201);
    expect(ra.body.redemption.id).not.toBe(rb.body.redemption.id);
    expect(await stockOf(item)).toBe(3);
  });
});

describe('Suite 3b: rollback seams (Q4, Q7, AC-4.8)', () => {
  async function snapshot(userId: number, itemId: number) {
    const ledger = await db.query('SELECT * FROM point_ledger WHERE user_id = $1 ORDER BY id', [userId]);
    return { ledger: JSON.stringify(ledger.rows), stock: await stockOf(itemId), redemptions: await redemptionCount() };
  }

  for (const hook of ['afterLedgerInsert', 'afterStockUpdate'] as const) {
    it(`Q4: fault injected ${hook} -> 500 ROLLED_BACK, ledger/stock/redemptions unchanged, same key reusable`, async () => {
      const u = await userWithPoints(1000);
      const item = await createItem({ cost: 600, stock: 2 });
      const before = await snapshot(u.id, item);
      redeemHooks[hook] = async () => {
        throw new Error('QA injected fault');
      };
      const key = randomUUID();
      const res = await redeem(u, item, key);
      expect(res.status).toBe(500);
      expect(res.body.code).toBe('ROLLED_BACK');
      expect(await snapshot(u.id, item)).toEqual(before);

      delete redeemHooks[hook];
      const retry = await redeem(u, item, key);
      expect(retry.status).toBe(201);
    });
  }

  it('Q7: two forced code collisions -> success on attempt 3', async () => {
    const u = await userWithPoints(1000);
    const item = await createItem({ cost: 100, stock: 5 });
    const first = await redeem(u, item);
    expect(first.status).toBe(201);
    const taken = { redemption_code: first.body.redemption.redemption_code, voucher_code: first.body.redemption.voucher_code };
    let calls = 0;
    codeGenerator.generate = () => (++calls <= 2 ? taken : originalGenerate());
    const res = await redeem(u, item);
    expect(res.status).toBe(201);
    expect(calls).toBe(3);
    expect(await redemptionCount(u.id)).toBe(2);
    expect(await ledgerCount(u.id, 'redemption')).toBe(2);
    expect(await sumDelta(u.id)).toBe(800);
  });

  it('Q7: retries exhausted (5 collisions) -> 500 ROLLED_BACK with no side effects', async () => {
    const u = await userWithPoints(1000);
    const item = await createItem({ cost: 100, stock: 5 });
    const first = await redeem(u, item);
    const taken = { redemption_code: first.body.redemption.redemption_code, voucher_code: first.body.redemption.voucher_code };
    const before = await snapshot(u.id, item);
    let calls = 0;
    codeGenerator.generate = () => {
      calls++;
      return taken;
    };
    const res = await redeem(u, item);
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('ROLLED_BACK');
    expect(calls).toBe(5);
    expect(await snapshot(u.id, item)).toEqual(before);
  });
});
