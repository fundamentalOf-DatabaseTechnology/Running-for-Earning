import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../app';
import { closePool, getPool } from '../db';
import { EXPIRY_ADJUSTMENT_REASON } from '../ledger';
import { DUPLICATE_EMAIL_MESSAGE, GENERIC_LOGIN_ERROR, PASSWORD_POLICY_MESSAGE } from '../routes/auth';
import { MAX_FAILED_ATTEMPTS } from '../auth/lockout';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * KAN-19 — API-level E2E cases against the real stack (real Express app +
 * real PostgreSQL test DB, same setup as the other server suites).
 *
 * - TC-13: expiry adjustment reduces the balance with append-only semantics
 *   (idempotent, originals never mutated/deleted) — asserted at the API AND
 *   the point_ledger level.
 * - TC-16: US-01 auth surface regression within the E2E paths (KAN-4):
 *   generic 401, 5-attempt/15-min lockout (423), password policy, duplicate
 *   email.
 */

const EMAIL = 'e2e.api@runningrewards.test';
const PASSWORD = 'CorrectHorse1!';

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
    throw new Error('Failed to bind E2E test server');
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

async function registerUser(
  email = EMAIL,
  password = PASSWORD,
): Promise<{ id: number; cookie: string; status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { id: (body.user as { id: number } | undefined)?.id ?? 0, cookie, status: response.status, body };
}

async function completeOnboarding(id: number): Promise<void> {
  const response = await fetch(`${baseUrl}/api/onboarding`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, displayName: 'E2E API Runner', gender: 'Female', dateOfBirth: '1992-03-03' }),
  });
  expect(response.status).toBe(200);
}

async function fetchProfile(cookie?: string): Promise<Response> {
  return fetch(`${baseUrl}/api/profile`, { headers: cookie ? { Cookie: cookie } : {} });
}

async function postLogin(email: string, password: string): Promise<Response> {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
}

describe('TC-13 — expiry adjustment reduces balance, append-only preserved (KAN-6 D1, AC-5/AC-6)', () => {
  it('one immutable -delta adjustment row on read; idempotent; original untouched; excluded from expiring-soon', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);

    // Force the earning entry (welcome bonus) into the expired state.
    await getPool().query(
      "UPDATE point_ledger SET expires_at = now() - interval '1 day' WHERE user_id = $1 AND reason = 'welcome_bonus'",
      [id],
    );
    const originalBefore = await getPool().query(
      'SELECT id, delta, reason, expires_at, created_at FROM point_ledger WHERE user_id = $1',
      [id],
    );
    expect(originalBefore.rows).toHaveLength(1);

    // First read: the expired entry is settled before the balance is computed.
    const first = await (await fetchProfile(cookie)).json();
    expect(first.balance).toBe(0);
    expect(first.expiring_soon).toBeNull(); // adjusted row never appears as expiring-soon

    const rows1 = await getPool().query(
      `SELECT id, delta, reason, expires_at, source_ledger_id
         FROM point_ledger WHERE user_id = $1 ORDER BY id`,
      [id],
    );
    expect(rows1.rows).toHaveLength(2);
    const original = rows1.rows[0];
    const adjustment = rows1.rows[1];
    expect(adjustment.reason).toBe(EXPIRY_ADJUSTMENT_REASON);
    expect(adjustment.delta).toBe(-250);
    expect(adjustment.source_ledger_id).toBe(original.id);
    expect(adjustment.expires_at).toBeNull();

    // Append-only: the original earning row is byte-for-byte unchanged.
    expect(original.delta).toBe(250);
    expect(original.reason).toBe('welcome_bonus');
    expect(new Date(original.expires_at).getTime()).toBe(
      new Date(originalBefore.rows[0].expires_at).getTime(),
    );

    // Idempotent across repeated reads: still exactly ONE adjustment row.
    for (let i = 0; i < 3; i += 1) {
      const again = await (await fetchProfile(cookie)).json();
      expect(again.balance).toBe(0);
      const rows = await getPool().query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM point_ledger
          WHERE user_id = $1 AND reason = $2`,
        [id, EXPIRY_ADJUSTMENT_REASON],
      );
      expect(rows.rows[0].count).toBe(1);
    }
  });
});

describe('TC-16 — auth surface regression within the E2E paths (KAN-4 US-01)', () => {
  it('invalid credentials are rejected generically with 401 (no account enumeration)', async () => {
    const { cookie } = await registerUser();
    expect(cookie).not.toBe('');

    const wrongPassword = await postLogin(EMAIL, 'WrongPassword1!');
    expect(wrongPassword.status).toBe(401);
    expect((await wrongPassword.json()).error).toBe(GENERIC_LOGIN_ERROR);

    const unknownEmail = await postLogin('nobody@runningrewards.test', PASSWORD);
    expect(unknownEmail.status).toBe(401);
    expect((await unknownEmail.json()).error).toBe(GENERIC_LOGIN_ERROR);
  });

  it('the 5-attempt/15-minute lockout still applies (423 even with correct credentials)', async () => {
    await registerUser();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) {
      const failed = await postLogin(EMAIL, `WrongPassword${i}!`);
      expect(failed.status).toBe(401);
    }
    const locked = await postLogin(EMAIL, PASSWORD);
    expect(locked.status).toBe(423);
    expect((await locked.json()).error).toContain('temporarily locked');
  });

  it('password rules still gate registration (400 + policy message)', async () => {
    const weak = await registerUser('weak.pw@runningrewards.test', 'weakpass');
    expect(weak.status).toBe(400);
    expect((weak.body.errors as Record<string, string>).password).toBe(PASSWORD_POLICY_MESSAGE);
  });

  it('duplicate-email registration is rejected (409)', async () => {
    await registerUser('dup.email@runningrewards.test');
    const duplicate = await registerUser('dup.email@runningrewards.test');
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toBe(DUPLICATE_EMAIL_MESSAGE);
  });
});
