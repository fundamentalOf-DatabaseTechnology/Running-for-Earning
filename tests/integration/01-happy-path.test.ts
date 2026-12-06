/**
 * Suite 1: happy path, end to end through HTTP with DB assertions.
 * register -> login -> onboarding -> profile -> catalog -> redeem -> wallet -> mark-used -> logout
 * AC-1.1, AC-1.4, AC-1.8, AC-1.10, AC-2.3, AC-2.7, AC-3.1, AC-3.2, AC-3.3, AC-4.1, AC-5.1, AC-5.6, AC-5.7, AC-5.10, Q9, Q16
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addEarning,
  api,
  cookiePair,
  count,
  createItem,
  db,
  ledgerCount,
  ONBOARDING,
  PASSWORD,
  redemptionCount,
  resetDb,
  sessionCookieFrom,
  sha256,
  startServer,
  stockOf,
  stopServer,
  sumDelta,
  tokenOf,
} from './helpers.js';

beforeAll(startServer);
afterAll(stopServer);
beforeEach(resetDb);

const RDM_RE = /^RDM-\d{5}$/;
const RUN_RE = /^RUN-[A-Z0-9]{3}-\d{4}$/;

function expectSessionCookieFlags(setCookie: string) {
  expect(setCookie).toMatch(/^rr_session=[A-Za-z0-9_-]{43};/);
  expect(setCookie).toMatch(/;\s*HttpOnly/i);
  expect(setCookie).toMatch(/;\s*SameSite=Lax/i);
  expect(setCookie).toMatch(/;\s*Path=\/(;|$)/);
  expect(setCookie).toMatch(/;\s*Max-Age=86400/);
  expect(setCookie).not.toMatch(/;\s*Secure/i); // NODE_ENV=test (Secure only in production, A-4)
}

describe('Suite 1: happy path', () => {
  it('register -> login -> onboarding -> profile -> catalog -> redeem -> wallet -> mark-used -> logout', async () => {
    const email = 'alex@example.com';

    // --- register (AC-1.1)
    const reg = await api().post('/api/auth/register').send({ email: '  Alex@Example.com ', password: PASSWORD, display_name: 'Alex Rivera' });
    expect(reg.status).toBe(201);
    expect(reg.body.balance).toBe(0);
    expect(reg.body.user).toMatchObject({ email, display_name: 'Alex Rivera', is_onboarded: false });
    expect(reg.body.user).not.toHaveProperty('password_hash');
    const regSetCookie = sessionCookieFrom(reg)!;
    expectSessionCookieFlags(regSetCookie);
    const regToken = tokenOf(regSetCookie);
    const userId: number = reg.body.user.id;
    const sess = await db.query('SELECT token_hash FROM sessions WHERE user_id = $1', [userId]);
    expect(sess.rows.map((r) => r.token_hash)).toEqual([sha256(regToken)]);
    // raw token stored nowhere
    expect(await count('SELECT 1 FROM sessions WHERE token_hash = $1', [regToken])).toBe(0);

    // --- login, presenting the old cookie: rotation (A-7), new cookie, counter cleared (AC-1.4)
    await db.query(`INSERT INTO login_attempts (email_norm, failed_count) VALUES ($1, 2)`, [email]);
    const login = await api().post('/api/auth/login').set('Cookie', `rr_session=${regToken}`).send({ email: 'ALEX@example.com', password: PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.balance).toBe(0);
    const loginSetCookie = sessionCookieFrom(login)!;
    expectSessionCookieFlags(loginSetCookie);
    const cookie = cookiePair(login);
    expect(tokenOf(cookie)).not.toBe(regToken);
    expect(await count('SELECT 1 FROM login_attempts WHERE email_norm = $1', [email])).toBe(0);
    expect(await count('SELECT 1 FROM sessions WHERE token_hash = $1', [sha256(regToken)])).toBe(0);
    expect(await count('SELECT 1 FROM sessions WHERE token_hash = $1', [sha256(tokenOf(cookie))])).toBe(1);

    // --- /auth/me slides expiry (AC-1.8)
    await db.query(`UPDATE sessions SET expires_at = now() + interval '1 hour' WHERE token_hash = $1`, [sha256(tokenOf(cookie))]);
    const me = await api().get('/api/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expectSessionCookieFlags(sessionCookieFrom(me)!);
    const slid = await db.query<{ hrs: number }>(
      `SELECT EXTRACT(EPOCH FROM (expires_at - now()))/3600 AS hrs FROM sessions WHERE token_hash = $1`,
      [sha256(tokenOf(cookie))],
    );
    expect(slid.rows[0].hrs).toBeGreaterThan(23.9);

    // --- onboarding: +250 exactly once (AC-2.3, AC-2.7)
    const ob = await api().post('/api/onboarding').set('Cookie', cookie).send(ONBOARDING);
    expect(ob.status).toBe(200);
    expect(ob.body.balance).toBe(250);
    expect(ob.body.user.is_onboarded).toBe(true);
    expect(ob.body.user.date_of_birth).toBe('1995-04-12');
    expect(ob.body.welcome_bonus).toMatchObject({ delta: 250 });
    const wb = await db.query(
      `SELECT delta, expires_at, created_at, (expires_at = created_at + interval '12 months') AS twelve
         FROM point_ledger WHERE user_id = $1 AND reason = 'welcome_bonus'`,
      [userId],
    );
    expect(wb.rows).toHaveLength(1);
    expect(wb.rows[0].delta).toBe(250);
    expect(wb.rows[0].twelve).toBe(true);
    const ob2 = await api().post('/api/onboarding').set('Cookie', cookie).send(ONBOARDING);
    expect(ob2.status).toBe(409);
    expect(ob2.body.code).toBe('ALREADY_ONBOARDED');
    expect(await ledgerCount(userId, 'welcome_bonus')).toBe(1);
    expect(await sumDelta(userId)).toBe(250);

    // --- profile: AC-3.1, then full ledger with no pagination (AC-3.3)
    const p1 = await api().get('/api/profile').set('Cookie', cookie);
    expect(p1.status).toBe(200);
    expect(p1.body.balance).toBe(250);
    expect(p1.body.expiring_soon).toBeNull();
    expect(p1.body.weekly_goal_progress_pct).toBe(0);
    expect(p1.body.ledger.items).toHaveLength(1);
    expect(p1.body.ledger.items[0]).toMatchObject({ delta: 250, reason: 'welcome_bonus', label: 'Welcome Bonus' });

    for (let i = 0; i < 44; i++) await addEarning(userId, 25); // 45 rows total
    const p2 = await api().get('/api/profile').set('Cookie', cookie);
    expect(p2.status).toBe(200);
    expect(p2.body.ledger.items).toHaveLength(45);
    expect(p2.body.ledger).not.toHaveProperty('next_cursor');
    expect(p2.body).not.toHaveProperty('next_cursor');
    const ids = p2.body.ledger.items.map((x: { id: number }) => x.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a)); // newest first
    expect(p2.body.balance).toBe(250 + 44 * 25);
    expect(p2.body.balance).toBe(await sumDelta(userId));
    const balanceBefore = p2.body.balance as number; // 1350

    // --- catalog
    const socks = await createItem({ cost: 600, stock: 5, title: 'Running Socks', validDays: 30 });
    const cat = await api().get('/api/rewards/catalog').set('Cookie', cookie);
    expect(cat.status).toBe(200);
    expect(cat.body.balance).toBe(balanceBefore);
    const catItem = cat.body.items.find((i: { id: number }) => i.id === socks);
    expect(catItem).toMatchObject({ title: 'Running Socks', cost: 600, stock: 5, in_stock: true, fulfillment: 'digital' });

    // --- redeem (AC-4.1)
    const ledgerRowsBefore = await ledgerCount(userId);
    const red = await api().post('/api/rewards/redeem').set('Cookie', cookie).set('Idempotency-Key', 'happy-key-1').send({ item_id: socks });
    expect(red.status).toBe(201);
    expect(red.body.replayed).toBe(false);
    expect(red.body.balance).toBe(balanceBefore - 600);
    const v = red.body.redemption;
    expect(v.redemption_code).toMatch(RDM_RE);
    expect(v.voucher_code).toMatch(RUN_RE);
    expect(v).toMatchObject({ cost: 600, status: 'Active', used_at: null, address: null, item: { id: socks, title: 'Running Socks', fulfillment: 'digital' } });
    expect(await ledgerCount(userId)).toBe(ledgerRowsBefore + 1);
    const neg = await db.query(
      `SELECT pl.id, pl.delta, pl.reason, pl.expires_at, r.id AS rid FROM point_ledger pl
         JOIN redemptions r ON r.ledger_id = pl.id WHERE pl.user_id = $1`,
      [userId],
    );
    expect(neg.rows).toHaveLength(1);
    expect(neg.rows[0]).toMatchObject({ delta: -600, reason: 'redemption', expires_at: null, rid: v.id });
    expect(await stockOf(socks)).toBe(4);
    expect(await sumDelta(userId)).toBe(red.body.balance);

    // profile label for the redemption row (AC-3.2)
    const p3 = await api().get('/api/profile').set('Cookie', cookie);
    expect(p3.body.ledger.items[0]).toMatchObject({ delta: -600, reason: 'redemption', label: 'Running Socks', redemption: { redemption_code: v.redemption_code, item_id: socks } });
    expect(p3.body.balance).toBe(await sumDelta(userId));

    // --- wallet (AC-5.1)
    const w = await api().get('/api/rewards/wallet').set('Cookie', cookie);
    expect(w.status).toBe(200);
    expect(w.body.vouchers).toHaveLength(1);
    expect(w.body.vouchers[0]).toMatchObject({ id: v.id, redemption_code: v.redemption_code, voucher_code: v.voucher_code, status: 'Active', used_at: null });
    const exp = new Date(w.body.vouchers[0].created_at).getTime() + 30 * 86400_000;
    expect(new Date(w.body.vouchers[0].voucher_expires_at).getTime()).toBe(exp);
    expect(w.body.vouchers[0]).toEqual(v); // redeem response uses the same derivation (Q15d)

    // --- mark used (AC-5.6, AC-5.7, AC-5.10)
    const sumBefore = await sumDelta(userId);
    const rowsBefore = await ledgerCount(userId);
    const use1 = await api().post(`/api/rewards/vouchers/${v.id}/use`).set('Cookie', cookie).send({ used_at: '2000-01-01T00:00:00Z', user_id: 999 });
    expect(use1.status).toBe(200);
    expect(use1.body.voucher.status).toBe('Used');
    expect(Math.abs(new Date(use1.body.voucher.used_at).getTime() - Date.now())).toBeLessThan(60_000);
    const use2 = await api().post(`/api/rewards/vouchers/${v.id}/use`).set('Cookie', cookie);
    expect(use2.status).toBe(409);
    expect(use2.body.code).toBe('ALREADY_USED');
    expect(use2.body.voucher.used_at).toBe(use1.body.voucher.used_at);
    const dbUsed = await db.query<{ used_at: Date }>('SELECT used_at FROM redemptions WHERE id = $1', [v.id]);
    expect(dbUsed.rows[0].used_at.toISOString()).toBe(use1.body.voucher.used_at);
    expect(await sumDelta(userId)).toBe(sumBefore);
    expect(await ledgerCount(userId)).toBe(rowsBefore);
    expect(await stockOf(socks)).toBe(4);
    expect(await redemptionCount(userId)).toBe(1);

    // --- logout (AC-1.10)
    const out = await api().post('/api/auth/logout').set('Cookie', cookie);
    expect(out.status).toBe(204);
    expect(sessionCookieFrom(out)).toMatch(/Max-Age=0/);
    expect(await count('SELECT 1 FROM sessions WHERE token_hash = $1', [sha256(tokenOf(cookie))])).toBe(0);
    const after = await api().get('/api/auth/me').set('Cookie', cookie);
    expect(after.status).toBe(401);
    expect(after.body.code).toBe('UNAUTHENTICATED');
  });

  it('AC-1.9 expired session -> 401 and cookie cleared; AC-1.11 guarded endpoints without cookie -> 401 JSON', async () => {
    const reg = await api().post('/api/auth/register').send({ email: 'exp@example.com', password: PASSWORD, display_name: 'E' });
    const cookie = cookiePair(reg);
    await db.query(`UPDATE sessions SET expires_at = now() - interval '1 second'`);
    const me = await api().get('/api/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(401);
    expect(me.body.code).toBe('UNAUTHENTICATED');
    expect(sessionCookieFrom(me)).toMatch(/Max-Age=0/);

    for (const [method, path] of [
      ['get', '/api/auth/me'],
      ['get', '/api/profile'],
      ['post', '/api/onboarding'],
      ['get', '/api/rewards/catalog'],
      ['post', '/api/rewards/redeem'],
      ['get', '/api/rewards/wallet'],
      ['get', '/api/rewards/vouchers/1'],
      ['post', '/api/rewards/vouchers/1/use'],
    ] as const) {
      const r = await api()[method](path);
      expect(r.status, `${method} ${path}`).toBe(401);
      expect(r.body.code).toBe('UNAUTHENTICATED');
    }
  });
});
