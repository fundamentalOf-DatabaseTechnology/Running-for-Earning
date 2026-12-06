/**
 * Suite 4: race conditions. Truly parallel HTTP requests (Promise.all, one TCP connection and one
 * pg client per request) against the real server; DB state is asserted after each race.
 * Each race runs ITERATIONS times on a fresh schema to reduce flakiness.
 * Q1 / AC-4.9, Q2, Q3, Q10 / AC-2.8, Q12, Q16
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  api,
  createItem,
  db,
  ITERATIONS,
  ledgerCount,
  onboard,
  redeem,
  redemptionCount,
  registerUser,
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

const summary = (rs: Array<{ status: number; body: { code?: string } }>) => JSON.stringify(rs.map((r) => [r.status, r.body.code]));

describe('Suite 4: concurrency', () => {
  it(`Q1 / AC-4.9: two users, stock 1 -> exactly one 201 and one OUT_OF_STOCK; stock 0, never -1 (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const a = await userWithPoints(1000);
      const b = await userWithPoints(1000);
      const item = await createItem({ cost: 600, stock: 1 });

      const rs = await Promise.all([redeem(a, item), redeem(b, item)]);
      expect(rs.map((r) => r.status).sort(), summary(rs)).toEqual([201, 409]);
      const loser = rs.find((r) => r.status === 409)!;
      expect(loser.body.code).toBe('OUT_OF_STOCK');
      const winnerIsA = rs[0].status === 201;

      expect(await stockOf(item)).toBe(0);
      expect(await redemptionCount()).toBe(1);
      const [w, l] = winnerIsA ? [a, b] : [b, a];
      expect(await sumDelta(w.id)).toBe(400);
      expect(await sumDelta(l.id)).toBe(1000);
      expect(await ledgerCount(l.id)).toBe(1); // loser's ledger unchanged
    }
  });

  it(`Q1 (wide): 10 users race for stock 3 -> exactly 3 x 201, 7 x OUT_OF_STOCK, stock 0 (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const users = [];
      for (let k = 0; k < 10; k++) users.push(await userWithPoints(1000));
      const item = await createItem({ cost: 600, stock: 3 });
      const rs = await Promise.all(users.map((u) => redeem(u, item)));
      expect(rs.filter((r) => r.status === 201), summary(rs)).toHaveLength(3);
      expect(rs.filter((r) => r.status === 409 && r.body.code === 'OUT_OF_STOCK')).toHaveLength(7);
      expect(await stockOf(item)).toBe(0);
      expect(await redemptionCount()).toBe(3);
      const total = await db.query<{ s: number }>('SELECT COALESCE(SUM(delta),0)::int AS s FROM point_ledger');
      expect(total.rows[0].s).toBe(10 * 1000 - 3 * 600);
    }
  });

  it(`Q2: same user, different keys, same item, balance covers one -> exactly one 201, rest INSUFFICIENT_POINTS (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const u = await userWithPoints(600);
      const item = await createItem({ cost: 600, stock: 10 });
      const rs = await Promise.all(Array.from({ length: 5 }, () => redeem(u, item, randomUUID())));
      expect(rs.filter((r) => r.status === 201), summary(rs)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409 && r.body.code === 'INSUFFICIENT_POINTS')).toHaveLength(4);
      expect(await sumDelta(u.id)).toBe(0);
      expect(await stockOf(item)).toBe(9);
      expect(await redemptionCount(u.id)).toBe(1);
      expect(await ledgerCount(u.id, 'redemption')).toBe(1);
    }
  });

  it(`Q3: same user, different items, balance covers only one -> exactly one success, SUM(delta) >= 0 (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const u = await userWithPoints(600);
      const items = [
        await createItem({ cost: 600, stock: 5 }),
        await createItem({ cost: 500, stock: 5 }),
        await createItem({ cost: 400, stock: 5 }),
      ];
      const rs = await Promise.all(items.map((it) => redeem(u, it)));
      expect(rs.filter((r) => r.status === 201), summary(rs)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409 && r.body.code === 'INSUFFICIENT_POINTS')).toHaveLength(2);
      const sum = await sumDelta(u.id);
      expect(sum).toBeGreaterThanOrEqual(0);
      const winner = rs.find((r) => r.status === 201)!;
      expect(sum).toBe(winner.body.balance);
      expect(await redemptionCount(u.id)).toBe(1);
      const stocks = await Promise.all(items.map(stockOf));
      expect(stocks.reduce((x, y) => x + y, 0)).toBe(14);
    }
  });

  it(`Q10 / AC-2.8: 5 parallel onboardings -> one 200, four 409 ALREADY_ONBOARDED, one welcome_bonus row (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const u = await registerUser();
      const rs = await Promise.all(Array.from({ length: 5 }, () => onboard(u)));
      expect(rs.filter((r) => r.status === 200), summary(rs)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409 && r.body.code === 'ALREADY_ONBOARDED')).toHaveLength(4);
      expect(await ledgerCount(u.id, 'welcome_bonus')).toBe(1);
      expect(await sumDelta(u.id)).toBe(250);
    }
  });

  it(`Q12 / Q16: 10 parallel mark-used -> exactly one 200, nine 409 ALREADY_USED with the same used_at; points/stock unchanged (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const u = await userWithPoints(1000);
      const item = await createItem({ cost: 300, stock: 5 });
      const red = await redeem(u, item);
      expect(red.status).toBe(201);
      const vid = red.body.redemption.id;
      const sum = await sumDelta(u.id);
      const rows = await ledgerCount(u.id);

      const rs = await Promise.all(
        Array.from({ length: 10 }, () => api().post(`/api/rewards/vouchers/${vid}/use`).set('Cookie', u.cookie)),
      );
      const ok = rs.filter((r) => r.status === 200);
      expect(ok, summary(rs)).toHaveLength(1);
      const conflicts = rs.filter((r) => r.status === 409);
      expect(conflicts).toHaveLength(9);
      const usedAt = ok[0].body.voucher.used_at;
      for (const c of conflicts) {
        expect(c.body.code).toBe('ALREADY_USED');
        expect(c.body.voucher.used_at).toBe(usedAt);
      }
      const dbRow = await db.query<{ used_at: Date }>('SELECT used_at FROM redemptions WHERE id = $1', [vid]);
      expect(dbRow.rows[0].used_at.toISOString()).toBe(usedAt);
      expect(await sumDelta(u.id)).toBe(sum);
      expect(await ledgerCount(u.id)).toBe(rows);
      expect(await stockOf(item)).toBe(4);
    }
  });

  /**
   * Deterministic proof that the requests are truly concurrent: a test connection holds the users row
   * lock while N redeem requests are fired; we wait until N backends are simultaneously blocked on that
   * lock (pg_stat_activity), then release it. Exactly one must win.
   */
  for (const mode of ['different keys (Q2)', 'same key (Q5)'] as const) {
    it(`barrier: ${mode}, 6 requests queued on the users row lock at once -> exactly one deduction`, async () => {
      const u = await userWithPoints(600);
      const item = await createItem({ cost: 600, stock: 10 });
      const sameKey = randomUUID();
      const holder = await db.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [u.id]);
        const pending = Promise.all(
          Array.from({ length: 6 }, () => redeem(u, item, mode.startsWith('same') ? sameKey : randomUUID())),
        );
        let waiting = 0;
        for (let t = 0; t < 200 && waiting < 6; t++) {
          await new Promise((r) => setTimeout(r, 50));
          const w = await db.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%FROM users WHERE id = $1 FOR UPDATE%'`,
          );
          waiting = w.rows[0].n;
        }
        expect(waiting).toBe(6); // 6 separate backends blocked at the same moment
        await holder.query('COMMIT');
        const rs = await pending;
        expect(rs.filter((r) => r.status === 201), summary(rs)).toHaveLength(1);
        if (mode.startsWith('same')) {
          expect(rs.filter((r) => r.status === 200 && r.body.replayed === true)).toHaveLength(5);
        } else {
          expect(rs.filter((r) => r.status === 409 && r.body.code === 'INSUFFICIENT_POINTS')).toHaveLength(5);
        }
      } finally {
        holder.release();
      }
      expect(await sumDelta(u.id)).toBe(0);
      expect(await redemptionCount(u.id)).toBe(1);
      expect(await stockOf(item)).toBe(9);
    });
  }

  it('two registrations race for the same email -> one 201, one 409 EMAIL_TAKEN', async () => {
    const body = { email: 'race@example.com', password: 'Runner123', display_name: 'R' };
    const rs = await Promise.all([
      api().post('/api/auth/register').send(body),
      api().post('/api/auth/register').send({ ...body, email: 'RACE@example.com' }),
    ]);
    expect(rs.map((r) => r.status).sort(), summary(rs)).toEqual([201, 409]);
    expect(rs.find((r) => r.status === 409)!.body.code).toBe('EMAIL_TAKEN');
  });
});
