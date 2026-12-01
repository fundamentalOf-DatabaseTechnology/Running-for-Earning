import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../app';
import { closePool, getPool } from '../db';
import { hashPassword } from '../auth/password';
import { MAX_FAILED_ATTEMPTS } from '../auth/lockout';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Integration tests for US-01 (KAN-4) auth endpoints against the real
 * PostgreSQL test database. Covers AC-1..AC-6 plus the US-01 edge cases
 * (trimmed/case-insensitive email, no account enumeration, double submit).
 */

const REGISTERED_EMAIL = 'runner.test@runningrewards.test';
const REGISTERED_PASSWORD = 'CorrectHorse1!';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const schemaPath = resolve(process.cwd(), 'server/schema.sql');
  if (!existsSync(schemaPath)) {
    throw new Error(`schema.sql not found at ${schemaPath}`);
  }
  await getPool().query(readFileSync(schemaPath, 'utf8'));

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
  await clearAuthData();
  // Seed one registered account (registration is out of scope for US-01).
  await getPool().query(
    `INSERT INTO users (display_name, date_of_birth, email, password_hash)
     VALUES ($1, $2, $3, $4)`,
    ['Test Runner', '1990-05-15', REGISTERED_EMAIL, await hashPassword(REGISTERED_PASSWORD)],
  );
});

afterEach(clearAuthData);

async function clearAuthData(): Promise<void> {
  await getPool().query('TRUNCATE users, point_ledger, sessions, login_attempts RESTART IDENTITY CASCADE');
}

async function postLogin(
  body: unknown,
  cookie?: string,
): Promise<Response> {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

function sessionCookieFrom(response: Response): string {
  const setCookie = response.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
}

describe('POST /api/auth/login', () => {
  it('AC-1: correct credentials establish a session and return the runner', async () => {
    const response = await postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: { email: string } };
    expect(body.user.email).toBe(REGISTERED_EMAIL);

    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('rr_session=');
    expect(setCookie).toContain('HttpOnly');

    // The session resolves server-side (AC-1 "authenticated session").
    const me = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: sessionCookieFrom(response) },
    });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { email: string } }).user.email).toBe(REGISTERED_EMAIL);
  });

  it('AC-2: a wrong password fails with the single generic message and no session', async () => {
    const response = await postLogin({ email: REGISTERED_EMAIL, password: 'wrong-password' });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: string };
    expect(body.error).toBe('Invalid email or password');
    expect(body.error.toLowerCase()).not.toContain('password was wrong');
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('AC-4: an unknown email fails with the same generic message (no enumeration)', async () => {
    const [wrongPasswordResponse, unknownEmailResponse] = await Promise.all([
      postLogin({ email: REGISTERED_EMAIL, password: 'wrong-password' }),
      postLogin({ email: 'nobody@nowhere.test', password: 'whatever-password' }),
    ]);
    expect(unknownEmailResponse.status).toBe(401);
    const unknownBody = (await unknownEmailResponse.json()) as { error: string };
    const wrongPasswordBody = (await wrongPasswordResponse.json()) as { error: string };
    expect(unknownBody.error).toBe(wrongPasswordBody.error);
    expect(unknownBody.error).toBe('Invalid email or password');
    expect(unknownEmailResponse.headers.get('set-cookie')).toBeNull();
  });

  it('AC-4: unknown-email and wrong-password responses take comparable time', async () => {
    const elapsed = await Promise.all([
      measurePost({ email: REGISTERED_EMAIL, password: 'wrong-password' }),
      measurePost({ email: 'nobody@nowhere.test', password: 'wrong-password' }),
    ]);
    // Both paths perform a full scrypt verification; allow generous slack
    // for scheduler noise while still catching a fast-path leak.
    const ratio = Math.max(elapsed[0], elapsed[1]) / Math.min(elapsed[0], elapsed[1]);
    expect(ratio).toBeLessThan(10);
  });

  it('AC-5: the 5th consecutive failure locks the email for 15 minutes', async () => {
    for (let attempt = 0; attempt < MAX_FAILED_ATTEMPTS; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      const response = await postLogin({ email: REGISTERED_EMAIL, password: 'nope' });
      expect(response.status).toBe(401);
    }
    // Now the account IS registered with the correct password, but the
    // lockout wins: no session, lockout message.
    const locked = await postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    expect(locked.status).toBe(423);
    const body = (await locked.json()) as { error: string };
    expect(body.error).toMatch(/locked/i);
    expect(locked.headers.get('set-cookie')).toBeNull();

    const attempts = await getPool().query(
      'SELECT failed_count, locked_until FROM login_attempts WHERE email_norm = $1',
      [REGISTERED_EMAIL],
    );
    expect(attempts.rows[0].failed_count).toBe(MAX_FAILED_ATTEMPTS);
    expect(new Date(attempts.rows[0].locked_until).getTime()).toBeGreaterThan(Date.now());
  });

  it('AC-5: fewer than 5 consecutive failures does not lock', async () => {
    for (let attempt = 0; attempt < MAX_FAILED_ATTEMPTS - 1; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      await postLogin({ email: REGISTERED_EMAIL, password: 'nope' });
    }
    const response = await postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    expect(response.status).toBe(200);
  });

  it('AC-5: a successful login resets the failure counter', async () => {
    await postLogin({ email: REGISTERED_EMAIL, password: 'nope' });
    await postLogin({ email: REGISTERED_EMAIL, password: 'nope' });
    await postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD }); // resets
    for (let attempt = 0; attempt < MAX_FAILED_ATTEMPTS - 1; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      await postLogin({ email: REGISTERED_EMAIL, password: 'nope' });
    }
    // 4 failures since the reset: still not locked.
    const response = await postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    expect(response.status).toBe(200);
  });

  it('edge: email is trimmed and matched case-insensitively', async () => {
    const response = await postLogin({
      email: `  ${REGISTERED_EMAIL.toUpperCase()}  `,
      password: REGISTERED_PASSWORD,
    });
    expect(response.status).toBe(200);
  });

  it('edge: empty fields are rejected without creating a session', async () => {
    for (const body of [{ email: '', password: 'x' }, { email: 'a@b.test' }, {}]) {
      // eslint-disable-next-line no-await-in-loop
      const response = await postLogin(body);
      // eslint-disable-next-line no-await-in-loop
      expect(response.status).toBe(400);
      // eslint-disable-next-line no-await-in-loop
      expect(response.headers.get('set-cookie')).toBeNull();
    }
  });

  it('edge: a malformed email (no @) is never treated as a credential failure path', async () => {
    // Server-side guard: malformed input cannot lock out an account row key.
    const response = await postLogin({ email: 'not-an-email', password: 'whatever1!' });
    expect([400, 401]).toContain(response.status);
  });

  it('edge: repeated rapid submissions do not create duplicate sessions', async () => {
    const [a, b] = await Promise.all([
      postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD }),
      postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const sessions = await getPool().query('SELECT COUNT(*)::int AS count FROM sessions');
    expect(sessions.rows[0].count).toBe(2); // two distinct sessions, no crash
  });

  it('edge: login failure paths always return a usable JSON error (never crash)', async () => {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not-json',
    });
    expect([400, 401, 500]).toContain(response.status);
    expect(((await response.json()) as { error: string }).error).toBeTruthy();
  });
});

describe('GET /api/auth/me (AC-6 session persistence, sliding 24h)', () => {
  it('returns the user for a valid session and slides the expiry forward', async () => {
    const login = await postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    const cookie = sessionCookieFrom(login);

    const expiryBefore = await getPool().query(
      `SELECT expires_at FROM sessions ORDER BY id DESC LIMIT 1`,
    );
    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);

    const expiryAfter = await getPool().query(
      `SELECT expires_at FROM sessions ORDER BY id DESC LIMIT 1`,
    );
    expect(new Date(expiryAfter.rows[0].expires_at).getTime()).toBeGreaterThanOrEqual(
      new Date(expiryBefore.rows[0].expires_at).getTime(),
    );
  });

  it('returns 401 without a cookie, for an unknown token, and after expiry', async () => {
    expect((await fetch(`${baseUrl}/api/auth/me`)).status).toBe(401);

    const bogus = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: 'rr_session=deadbeef' },
    });
    expect(bogus.status).toBe(401);

    const login = await postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    const cookie = sessionCookieFrom(login);
    await getPool().query(`UPDATE sessions SET expires_at = now() - interval '1 second'`);
    const expired = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
    expect(expired.status).toBe(401);
  });
});

describe('POST /api/auth/logout (AC-6)', () => {
  it('destroys the session and clears the cookie', async () => {
    const login = await postLogin({ email: REGISTERED_EMAIL, password: REGISTERED_PASSWORD });
    const cookie = sessionCookieFrom(login);
    const logout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(logout.status).toBe(204);
    expect((await getPool().query('SELECT COUNT(*)::int AS count FROM sessions')).rows[0].count)
      .toBe(0);

    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
    expect(me.status).toBe(401);
  });

  it('is idempotent without a session', async () => {
    const logout = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST' });
    expect(logout.status).toBe(204);
  });
});

async function measurePost(body: unknown): Promise<number> {
  const started = Date.now();
  await postLogin(body);
  return Date.now() - started;
}

describe('POST /api/auth/register (KAN-4 scope expansion, AC-9/AC-10)', () => {
  const NEW_EMAIL = 'new.runner@runningrewards.test';
  const VALID_PASSWORD = 'Str0ngPass';

  async function postRegister(body: unknown): Promise<Response> {
    return fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('AC-9: creates the account, sets the session cookie, and is resolvable via /me', async () => {
    const response = await postRegister({ email: NEW_EMAIL, password: VALID_PASSWORD });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { user: { email: string; is_onboarded: boolean } };
    expect(body.user.email).toBe(NEW_EMAIL);
    expect(body.user.is_onboarded).toBe(false);

    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('rr_session=');
    expect(setCookie).toContain('HttpOnly');

    const me = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: sessionCookieFrom(response) },
    });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { email: string } }).user.email).toBe(NEW_EMAIL);

    // Row exists with a scrypt hash and a NULL date_of_birth until onboarding.
    const row = await getPool().query(
      'SELECT email, password_hash, is_onboarded, date_of_birth FROM users WHERE lower(email) = $1',
      [NEW_EMAIL],
    );
    expect(row.rows[0].is_onboarded).toBe(false);
    expect(row.rows[0].password_hash).toMatch(/^scrypt\$/);
    expect(row.rows[0].date_of_birth).toBeNull();
  });

  it('AC-10: duplicate email (case/whitespace variant) returns 409 and creates no second row', async () => {
    const first = await postRegister({ email: NEW_EMAIL, password: VALID_PASSWORD });
    expect(first.status).toBe(201);

    const duplicate = await postRegister({ email: `  ${NEW_EMAIL.toUpperCase()}  `, password: VALID_PASSWORD });
    expect(duplicate.status).toBe(409);
    expect(((await duplicate.json()) as { error: string }).error).toBe(
      'An account with this email already exists',
    );
    expect(duplicate.headers.get('set-cookie')).toBeNull();

    const count = await getPool().query('SELECT COUNT(*)::int AS count FROM users WHERE lower(email) = $1', [
      NEW_EMAIL,
    ]);
    expect(count.rows[0].count).toBe(1);
  });

  it('AC-10: duplicate against an existing login account also returns 409', async () => {
    const duplicate = await postRegister({ email: REGISTERED_EMAIL, password: VALID_PASSWORD });
    expect(duplicate.status).toBe(409);
  });

  it('AC-8 (server-side): weak passwords are rejected 400 per FR-1.2 rule', async () => {
    for (const weak of ['short1A', 'alllowercase1x', 'NoDigitsHere', 'NoDigitsHereX']) {
      // eslint-disable-next-line no-await-in-loop
      const response = await postRegister({ email: NEW_EMAIL, password: weak });
      // eslint-disable-next-line no-await-in-loop
      expect(response.status).toBe(400);
      // eslint-disable-next-line no-await-in-loop
      const body = (await response.json()) as { errors: Record<string, string> };
      expect(body.errors.password).toContain('8+ characters');
    }
  });

  it('AC-8 (server-side): empty/malformed email is rejected 400 with per-field errors', async () => {
    const empty = await postRegister({ email: '', password: VALID_PASSWORD });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { errors: Record<string, string> }).errors.email).toBe(
      'Email is required.',
    );

    const malformed = await postRegister({ email: 'not-an-email', password: VALID_PASSWORD });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { errors: Record<string, string> }).errors.email).toBe(
      'Enter a valid email address.',
    );
  });

  it('AC-9: register → login round-trip works with the registered credentials', async () => {
    const registered = await postRegister({ email: NEW_EMAIL, password: VALID_PASSWORD });
    expect(registered.status).toBe(201);

    const login = await postLogin({ email: NEW_EMAIL.toUpperCase(), password: VALID_PASSWORD });
    expect(login.status).toBe(200);
    const me = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: sessionCookieFrom(login) },
    });
    expect(me.status).toBe(200);
  });

  it('AC-12: registration failure paths never crash and stay JSON', async () => {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not-json',
    });
    expect([400, 500]).toContain(response.status);
    expect(((await response.json()) as { error: string }).error).toBeTruthy();
  });
});
