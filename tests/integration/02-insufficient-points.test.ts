/**
 * Suite 2: insufficient points, out of stock and the balance-exact boundary.
 * AC-4.2, AC-4.3, AC-4.11, R4.1 (no side effects on failure), Q9
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addEarning,
  createItem,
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

describe('Suite 2: insufficient points', () => {
  it('AC-4.2: balance 300, cost 600 -> 409 INSUFFICIENT_POINTS, no ledger row, no redemption, stock unchanged', async () => {
    const u = await userWithPoints(300);
    const item = await createItem({ cost: 600, stock: 3 });
    const rowsBefore = await ledgerCount(u.id);

    const res = await redeem(u, item);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'INSUFFICIENT_POINTS', balance: 300, cost: 600, points_needed: 300 });
    expect(typeof res.body.error).toBe('string');

    expect(await ledgerCount(u.id)).toBe(rowsBefore);
    expect(await ledgerCount(u.id, 'redemption')).toBe(0);
    expect(await redemptionCount(u.id)).toBe(0);
    expect(await stockOf(item)).toBe(3);
    expect(await sumDelta(u.id)).toBe(300);
  });

  it('AC-4.11: a key that failed with 409 can be reused after earning more points -> 201', async () => {
    const u = await userWithPoints(300);
    const item = await createItem({ cost: 600, stock: 3 });
    const key = randomUUID();
    expect((await redeem(u, item, key)).status).toBe(409);
    await addEarning(u.id, 300);
    const ok = await redeem(u, item, key);
    expect(ok.status).toBe(201);
    expect(ok.body.balance).toBe(0);
    expect(await sumDelta(u.id)).toBe(0);
    expect(await redemptionCount(u.id)).toBe(1);
    expect(await stockOf(item)).toBe(2);
  });

  it('boundary: cost == balance succeeds and the balance reaches exactly 0, never below', async () => {
    const u = await userWithPoints(600);
    const item = await createItem({ cost: 600, stock: 3 });
    const cheap = await createItem({ cost: 1, stock: 3 });

    const ok = await redeem(u, item);
    expect(ok.status).toBe(201);
    expect(ok.body.balance).toBe(0);
    expect(await sumDelta(u.id)).toBe(0);
    expect(await stockOf(item)).toBe(2);

    // one point short: cost 1 with balance 0
    const fail = await redeem(u, cheap);
    expect(fail.status).toBe(409);
    expect(fail.body).toMatchObject({ code: 'INSUFFICIENT_POINTS', balance: 0, cost: 1, points_needed: 1 });
    expect(await sumDelta(u.id)).toBe(0);
    expect(await stockOf(cheap)).toBe(3);
    expect(await redemptionCount(u.id)).toBe(1);
  });

  it('boundary: balance = cost - 1 fails', async () => {
    const u = await userWithPoints(599);
    const item = await createItem({ cost: 600, stock: 3 });
    const res = await redeem(u, item);
    expect(res.status).toBe(409);
    expect(res.body.points_needed).toBe(1);
    expect(await sumDelta(u.id)).toBe(599);
    expect(await stockOf(item)).toBe(3);
  });

  it('AC-4.3: stock 0 -> 409 OUT_OF_STOCK (stock is checked before balance) and the balance is unchanged', async () => {
    const rich = await userWithPoints(1000);
    const poor = await userWithPoints(10);
    const item = await createItem({ cost: 600, stock: 0 });
    const a = await redeem(rich, item);
    expect(a.status).toBe(409);
    expect(a.body.code).toBe('OUT_OF_STOCK');
    const b = await redeem(poor, item);
    expect(b.body.code).toBe('OUT_OF_STOCK');
    expect(await sumDelta(rich.id)).toBe(1000);
    expect(await ledgerCount(rich.id)).toBe(1);
    expect(await stockOf(item)).toBe(0);
    expect(await redemptionCount()).toBe(0);
  });
});
