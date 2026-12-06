/**
 * Suite 5: FIFO points expiry (R3.4, R3.5) and voucher expiry (R5.2-R5.4).
 * Fixtures are back-dated by direct INSERT (allowed on the append-only ledger).
 * AC-3.4, AC-3.4a, AC-3.4b, AC-3.5, Q10 (expiry race), Q11, AC-5.8, AC-5.9, Q13, Q15
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addDebit,
  addEarning,
  api,
  createItem,
  db,
  ITERATIONS,
  ledgerCount,
  redeem,
  registerUser,
  resetDb,
  startServer,
  stockOf,
  stopServer,
  sumDelta,
  type TestUser,
} from './helpers.js';

beforeAll(startServer);
afterAll(stopServer);
beforeEach(resetDb);

/** expires_at relative to now, created_at 12 months earlier (so created_at < expires_at as in real data). */
function earning(u: TestUser, delta: number, expiresIn: string) {
  return db
    .query<{ id: number }>(
      `INSERT INTO point_ledger (user_id, delta, reason, expires_at, created_at)
       VALUES ($1, $2, 'run_credit', now() + $3::interval, now() + $3::interval - interval '12 months') RETURNING id`,
      [u.id, delta, expiresIn],
    )
    .then((r) => r.rows[0].id);
}

async function adjustments(userId: number) {
  const r = await db.query<{ delta: number; source_ledger_id: number }>(
    `SELECT delta, source_ledger_id FROM point_ledger WHERE user_id = $1 AND reason = 'expiry_adjustment' ORDER BY id`,
    [userId],
  );
  return r.rows;
}

const profile = (u: TestUser) => api().get('/api/profile').set('Cookie', u.cookie);

describe('Suite 5: FIFO points expiry', () => {
  it('AC-3.4: an unspent expired row -> one adjustment of -full amount; a second read adds nothing', async () => {
    const u = await registerUser();
    const e = await earning(u, 100, '-1 day');
    await earning(u, 50, '6 months');
    const p = await profile(u);
    expect(p.status).toBe(200);
    expect(p.body.balance).toBe(50);
    expect(await adjustments(u.id)).toEqual([{ delta: -100, source_ledger_id: e }]);
    const item = p.body.ledger.items.find((x: { reason: string }) => x.reason === 'expiry_adjustment');
    expect(item).toMatchObject({ delta: -100, label: 'Points expired', source_ledger_id: e });

    const p2 = await profile(u);
    expect(p2.body.balance).toBe(50);
    const me = await api().get('/api/auth/me').set('Cookie', u.cookie);
    expect(me.body.balance).toBe(50);
    expect(await adjustments(u.id)).toHaveLength(1);
    expect(await sumDelta(u.id)).toBe(50);
  });

  it('partly spent: +500 expired, -300 spent -> adjustment of only the unspent -200', async () => {
    const u = await registerUser();
    const e = await earning(u, 500, '-1 day');
    await earning(u, 100, '6 months');
    await addDebit(u.id, 300);
    const p = await profile(u);
    expect(p.body.balance).toBe(100);
    expect(await adjustments(u.id)).toEqual([{ delta: -200, source_ledger_id: e }]);
  });

  it('AC-3.4a: +250 (expires first, fully spent by -300) -> no adjustment, balance 450, expiring_soon 450', async () => {
    const u = await registerUser();
    await earning(u, 250, '-1 day');
    await earning(u, 500, '20 days');
    await addDebit(u.id, 300);
    const p = await profile(u);
    expect(p.body.balance).toBe(450);
    expect(await adjustments(u.id)).toEqual([]);
    expect(p.body.expiring_soon.total).toBe(450);
  });

  it('AC-3.4a part 2: +250 and +500 both expired, -300 -> one adjustment -450 on the +500 row; balance 0', async () => {
    const u = await registerUser();
    await earning(u, 250, '-2 days');
    const e2 = await earning(u, 500, '-1 day');
    await addDebit(u.id, 300);
    const p = await profile(u);
    expect(p.body.balance).toBe(0);
    expect(await adjustments(u.id)).toEqual([{ delta: -450, source_ledger_id: e2 }]);
    await profile(u);
    expect(await adjustments(u.id)).toHaveLength(1);
  });

  it('fully spent: +200 expired, -200 -> no adjustment row, balance 0', async () => {
    const u = await registerUser();
    await earning(u, 200, '-1 day');
    await addDebit(u.id, 200);
    const p = await profile(u);
    expect(p.body.balance).toBe(0);
    expect(await adjustments(u.id)).toEqual([]);
  });

  it('multiple earnings expiring at once (unspent, partly, fully) -> FIFO adjustments only for unspent parts', async () => {
    const u = await registerUser();
    const a = await earning(u, 100, '-5 days'); // fully spent
    const b = await earning(u, 200, '-4 days'); // partly spent (150 of 200)
    const c = await earning(u, 300, '-3 days'); // unspent
    await earning(u, 1000, '11 months'); // live
    await addDebit(u.id, 250);
    const p = await profile(u);
    expect(await adjustments(u.id)).toEqual([
      { delta: -50, source_ledger_id: b },
      { delta: -300, source_ledger_id: c },
    ]);
    expect(p.body.balance).toBe(1000);
    expect(a).toBeGreaterThan(0);
  });

  it('AC-3.4b: random sequences -> balance >= 0 after every pass, adjustment <= source delta, equals FIFO model', async () => {
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 8; round++) {
      await resetDb();
      const u = await registerUser();
      const earnings: Array<{ id: number; delta: number; days: number }> = [];
      const k = 2 + rnd(4);
      for (let i = 0; i < k; i++) {
        const delta = 50 + rnd(10) * 50;
        const days = rnd(2) === 0 ? -(1 + rnd(30)) : 40 + rnd(300); // expired or comfortably live
        earnings.push({ id: await earning(u, delta, `${days} days`), delta, days });
      }
      const totalEarned = earnings.reduce((s, e) => s + e.delta, 0);
      const debit = rnd(totalEarned + 1);
      if (debit > 0) await addDebit(u.id, debit);

      const p = await profile(u);
      expect(p.status).toBe(200);

      // FIFO model (R3.4): order by (expires_at, id)
      const ordered = [...earnings].sort((x, y) => x.days - y.days || x.id - y.id);
      let D = debit;
      let cum = 0;
      const expected: Array<{ delta: number; source_ledger_id: number }> = [];
      for (const e of ordered) {
        cum += e.delta;
        if (e.days >= 0) continue;
        const unspent = Math.min(e.delta, Math.max(0, cum - D));
        if (unspent > 0) {
          expected.push({ delta: -unspent, source_ledger_id: e.id });
          D += unspent;
        }
      }
      const got = await adjustments(u.id);
      expect(got.sort((x, y) => x.source_ledger_id - y.source_ledger_id), `round ${round}`).toEqual(
        expected.sort((x, y) => x.source_ledger_id - y.source_ledger_id),
      );
      for (const adj of got) {
        const src = earnings.find((e) => e.id === adj.source_ledger_id)!;
        expect(-adj.delta).toBeLessThanOrEqual(src.delta);
      }
      const sum = await sumDelta(u.id);
      expect(sum).toBeGreaterThanOrEqual(0);
      expect(p.body.balance).toBe(sum);
      await profile(u);
      expect(await adjustments(u.id)).toHaveLength(got.length);
    }
  });

  it('AC-3.5: expiring_soon shows only unspent points; null when the expiring row is fully spent', async () => {
    const u = await registerUser();
    await earning(u, 300, '10 days');
    await earning(u, 200, '200 days');
    await addDebit(u.id, 100);
    const p = await profile(u);
    expect(p.body.balance).toBe(400);
    expect(p.body.expiring_soon.total).toBe(200);
    const exp = await db.query<{ expires_at: Date }>(
      `SELECT expires_at FROM point_ledger WHERE user_id = $1 AND delta = 300`,
      [u.id],
    );
    expect(p.body.expiring_soon.earliest_expires_at).toBe(exp.rows[0].expires_at.toISOString());

    const v = await registerUser();
    await earning(v, 300, '10 days');
    await earning(v, 200, '200 days');
    await addDebit(v.id, 300);
    const pv = await profile(v);
    expect(pv.body.balance).toBe(200);
    expect(pv.body.expiring_soon).toBeNull();
  });

  it('Deck p.5 step 6: an expiry that becomes due is applied inside the redeem transaction before the balance check', async () => {
    // success case: +600 expired (unadjusted), +1000 live, cost 600 -> balance 1600 - 600 (expiry) - 600 = 400
    const u = await registerUser();
    const e = await earning(u, 600, '-1 hour');
    await earning(u, 1000, '11 months');
    const item = await createItem({ cost: 600, stock: 5 });
    const ok = await redeem(u, item); // no read before: the redeem txn is the first to see the expiry
    expect(ok.status).toBe(201);
    expect(ok.body.balance).toBe(400);
    expect(await adjustments(u.id)).toEqual([{ delta: -600, source_ledger_id: e }]);
    expect(await sumDelta(u.id)).toBe(400);

    // failure case: +600 expired, +500 live, cost 600 -> 409 with balance 500 (not 1100)
    const w = await registerUser();
    await earning(w, 600, '-1 hour');
    await earning(w, 500, '11 months');
    const fail = await redeem(w, item);
    expect(fail.status).toBe(409);
    expect(fail.body).toMatchObject({ code: 'INSUFFICIENT_POINTS', balance: 500, points_needed: 100 });
    expect(await ledgerCount(w.id, 'redemption')).toBe(0);
    expect(await stockOf(item)).toBe(4);
    // the failed txn rolled back (incl. its adjustment); the next read settles it again
    const p = await profile(w);
    expect(p.body.balance).toBe(500);
    expect(await adjustments(w.id)).toHaveLength(1);
  });

  it(`Q10: parallel reads that all trigger the same expiry -> exactly one adjustment row (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const u = await registerUser();
      const e = await earning(u, 100, '-1 day');
      await earning(u, 40, '6 months');
      const reqs = Array.from({ length: 10 }, (_, k) =>
        k % 3 === 0 ? api().get('/api/auth/me').set('Cookie', u.cookie)
        : k % 3 === 1 ? profile(u)
        : api().get('/api/rewards/catalog').set('Cookie', u.cookie),
      );
      const rs = await Promise.all(reqs);
      for (const r of rs) {
        expect(r.status).toBe(200);
        expect(r.body.balance).toBe(40);
      }
      expect(await adjustments(u.id)).toEqual([{ delta: -100, source_ledger_id: e }]);
      expect(await sumDelta(u.id)).toBe(40);
    }
  });
});

describe('Suite 5b: voucher expiry', () => {
  async function backdatedVoucher(u: TestUser, itemId: number, cost: number, ageDays: number, usedAfterDays: number | null) {
    const led = await addDebit(u.id, cost);
    const n = String(led).padStart(4, '0');
    const r = await db.query<{ id: number }>(
      `INSERT INTO redemptions (redemption_code, voucher_code, user_id, item_id, ledger_id, cost, fulfillment, idempotency_key, created_at, used_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'digital', $7, now() - make_interval(days => $8),
               CASE WHEN $9::int IS NULL THEN NULL ELSE now() - make_interval(days => $8) + make_interval(days => $9::int) END)
       RETURNING id`,
      [`RDM-1${n}`, `RUN-QAX-${n}`, u.id, itemId, led, cost, `qa-backdated-${led}`, ageDays, usedAfterDays],
    );
    return r.rows[0].id;
  }

  it('Q13 / AC-5.8: mark-used on an expired voucher -> 409 VOUCHER_EXPIRED, used_at stays NULL, GET shows Expired', async () => {
    const u = await registerUser();
    await addEarning(u.id, 1000);
    const item = await createItem({ cost: 300, stock: 5, validDays: 30 });
    const vid = await backdatedVoucher(u, item, 300, 60, null);
    const sum = await sumDelta(u.id);

    const res = await api().post(`/api/rewards/vouchers/${vid}/use`).set('Cookie', u.cookie);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VOUCHER_EXPIRED');
    expect(res.body.voucher).toMatchObject({ id: vid, status: 'Expired', used_at: null });
    const row = await db.query('SELECT used_at FROM redemptions WHERE id = $1', [vid]);
    expect(row.rows[0].used_at).toBeNull();
    const get = await api().get(`/api/rewards/vouchers/${vid}`).set('Cookie', u.cookie);
    expect(get.body.voucher.status).toBe('Expired');
    expect(await sumDelta(u.id)).toBe(sum);
    expect(await stockOf(item)).toBe(5);
  });

  it('AC-5.9: used before expiry, now past expiry -> GET Used, POST 409 ALREADY_USED (not VOUCHER_EXPIRED)', async () => {
    const u = await registerUser();
    await addEarning(u.id, 1000);
    const item = await createItem({ cost: 300, stock: 5, validDays: 30 });
    const vid = await backdatedVoucher(u, item, 300, 60, 1);
    const get = await api().get(`/api/rewards/vouchers/${vid}`).set('Cookie', u.cookie);
    expect(get.body.voucher.status).toBe('Used');
    const res = await api().post(`/api/rewards/vouchers/${vid}/use`).set('Cookie', u.cookie);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_USED');
  });

  it('Q15b: vouchers expiring in +1 min / -1 min read as Active / Expired', async () => {
    const u = await registerUser();
    await addEarning(u.id, 1000);
    const item = await createItem({ cost: 100, stock: 5, validDays: 1 });
    const led1 = await addDebit(u.id, 100);
    const led2 = await addDebit(u.id, 100);
    const ins = (led: number, offset: string) =>
      db.query<{ id: number }>(
        `INSERT INTO redemptions (redemption_code, voucher_code, user_id, item_id, ledger_id, cost, fulfillment, idempotency_key, created_at)
         VALUES ($1, $2, $3, $4, $5, 100, 'digital', $6, now() - interval '1 day' + $7::interval) RETURNING id`,
        [`RDM-2${String(led).padStart(4, '0')}`, `RUN-QAB-${String(led).padStart(4, '0')}`, u.id, item, led, `k${led}`, offset],
      );
    const active = (await ins(led1, '1 minute')).rows[0].id;
    const expired = (await ins(led2, '-1 minute')).rows[0].id;
    const w = await api().get('/api/rewards/wallet').set('Cookie', u.cookie);
    const byId = Object.fromEntries(w.body.vouchers.map((v: { id: number; status: string }) => [v.id, v.status]));
    expect(byId[active]).toBe('Active');
    expect(byId[expired]).toBe('Expired');
  });

  it('Q15a: voucher_status() boundaries (SQL)', async () => {
    const r = await db.query(
      `WITH t AS (SELECT now() AS ts)
       SELECT voucher_status(NULL, ts, ts - interval '1 microsecond') AS before,
              voucher_status(NULL, ts, ts) AS at,
              voucher_status(NULL, ts, ts + interval '1 microsecond') AS after,
              voucher_status(ts - interval '1 day', ts, ts + interval '1 day') AS used
         FROM t`,
    );
    expect(r.rows[0]).toEqual({ before: 'Active', at: 'Expired', after: 'Expired', used: 'Used' });
  });
});
