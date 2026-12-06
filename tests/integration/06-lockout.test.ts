/**
 * Suite 6: login lockout (R1.7, R1.8).
 * AC-1.4, AC-1.5, AC-1.6, AC-1.7, "Lockout under parallel failures" (QA focus, Also)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, db, ITERATIONS, PASSWORD, registerUser, resetDb, startServer, stopServer } from './helpers.js';

beforeAll(startServer);
afterAll(stopServer);
beforeEach(resetDb);

const login = (email: string, password: string) => api().post('/api/auth/login').send({ email, password });

async function attempts(email: string) {
  const r = await db.query<{ failed_count: number; lock_secs: number | null }>(
    `SELECT failed_count, EXTRACT(EPOCH FROM (locked_until - now()))::float AS lock_secs FROM login_attempts WHERE email_norm = $1`,
    [email],
  );
  return r.rows[0] ?? null;
}

describe('Suite 6: lockout', () => {
  it('AC-1.5: unknown email and wrong password give identical 401 bodies', async () => {
    const u = await registerUser('known@example.com');
    const wrong = await login(u.email, 'WrongPass1');
    const unknown = await login('nobody@example.com', 'WrongPass1');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual({ error: 'Invalid email or password.', code: 'INVALID_CREDENTIALS' });
    expect(JSON.stringify(unknown.body)).toBe(JSON.stringify(wrong.body));
    expect(wrong.text).toBe(unknown.text);
  });

  it('AC-1.6: 5 failures -> each 401; the 6th attempt with the CORRECT password -> 423 ACCOUNT_LOCKED with retry_after_seconds', async () => {
    const u = await registerUser('lock@example.com');
    for (let i = 1; i <= 5; i++) {
      const r = await login(u.email, 'WrongPass1');
      expect(r.status, `attempt ${i}`).toBe(401);
      expect(r.body.code).toBe('INVALID_CREDENTIALS');
    }
    const a = await attempts(u.email);
    expect(a!.failed_count).toBe(5);
    expect(a!.lock_secs).toBeGreaterThan(14 * 60);
    expect(a!.lock_secs).toBeLessThanOrEqual(15 * 60);

    const sixth = await login(u.email, PASSWORD);
    expect(sixth.status).toBe(423);
    expect(sixth.body.code).toBe('ACCOUNT_LOCKED');
    expect(Number.isInteger(sixth.body.retry_after_seconds)).toBe(true);
    expect(sixth.body.retry_after_seconds).toBeGreaterThanOrEqual(1);
    expect(sixth.body.retry_after_seconds).toBeLessThanOrEqual(900);
    expect(sixth.headers['set-cookie'] ?? []).not.toContainEqual(expect.stringMatching(/^rr_session=[^;]+;.*Max-Age=86400/));
    // a locked attempt does not increment the counter
    expect((await attempts(u.email))!.failed_count).toBe(5);
    // case/whitespace variants hit the same lock (email_norm)
    expect((await login('  LOCK@Example.com ', PASSWORD)).status).toBe(423);
  });

  it('R1.7: an unknown email is locked the same way (the lock reveals nothing)', async () => {
    for (let i = 0; i < 5; i++) expect((await login('ghost@example.com', 'WrongPass1')).status).toBe(401);
    const r = await login('ghost@example.com', 'WrongPass1');
    expect(r.status).toBe(423);
    expect(r.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('AC-1.4: a success before the lock resets the counter', async () => {
    const u = await registerUser('reset@example.com');
    for (let i = 0; i < 4; i++) await login(u.email, 'WrongPass1');
    expect((await attempts(u.email))!.failed_count).toBe(4);
    expect((await login(u.email, PASSWORD)).status).toBe(200);
    expect(await attempts(u.email)).toBeNull();
    for (let i = 0; i < 4; i++) expect((await login(u.email, 'WrongPass1')).status).toBe(401);
    expect((await login(u.email, PASSWORD)).status).toBe(200); // 4 new failures do not lock
  });

  it('AC-1.7: after the lock expires (locked_until back-dated), a correct login -> 200 and the counter is reset', async () => {
    const u = await registerUser('expired-lock@example.com');
    for (let i = 0; i < 5; i++) await login(u.email, 'WrongPass1');
    expect((await login(u.email, PASSWORD)).status).toBe(423);
    await db.query(`UPDATE login_attempts SET locked_until = now() - interval '1 second' WHERE email_norm = $1`, [u.email]);
    const ok = await login(u.email, PASSWORD);
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe(u.email);
    expect(await attempts(u.email)).toBeNull();
  });

  it('R1.7: after the lock expires, the next failure starts again at count 1 (no immediate re-lock)', async () => {
    const u = await registerUser('restart@example.com');
    for (let i = 0; i < 5; i++) await login(u.email, 'WrongPass1');
    await db.query(`UPDATE login_attempts SET locked_until = now() - interval '1 second' WHERE email_norm = $1`, [u.email]);
    const r = await login(u.email, 'WrongPass1');
    expect(r.status).toBe(401);
    const a = await attempts(u.email);
    expect(a!.failed_count).toBe(1);
    expect(a!.lock_secs).toBeNull();
    expect((await login(u.email, PASSWORD)).status).toBe(200);
  });

  it(`parallel: 5 concurrent failures from a clean state -> all 401, count exactly 5, email locked (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const u = await registerUser(`par${i}@example.com`);
      const rs = await Promise.all(Array.from({ length: 5 }, () => login(u.email, 'WrongPass1')));
      expect(rs.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
      const a = await attempts(u.email);
      expect(a!.failed_count).toBe(5); // atomic UPSERT: no lost increments
      expect(a!.lock_secs).toBeGreaterThan(14 * 60);
      expect((await login(u.email, PASSWORD)).status).toBe(423);
    }
  });

  it(`parallel: 12 concurrent failures -> each 401 or 423, the email ends locked, a correct login -> 423 (x${ITERATIONS})`, async () => {
    for (let i = 0; i < ITERATIONS; i++) {
      await resetDb();
      const u = await registerUser(`par12-${i}@example.com`);
      const rs = await Promise.all(Array.from({ length: 12 }, () => login(u.email, 'WrongPass1')));
      for (const r of rs) expect([401, 423]).toContain(r.status);
      expect(rs.filter((r) => r.status === 401).length).toBeGreaterThanOrEqual(5);
      const a = await attempts(u.email);
      expect(a!.lock_secs).toBeGreaterThan(14 * 60);
      expect(a!.lock_secs).toBeLessThanOrEqual(15 * 60);
      expect((await login(u.email, PASSWORD)).status).toBe(423);
    }
  });
});
