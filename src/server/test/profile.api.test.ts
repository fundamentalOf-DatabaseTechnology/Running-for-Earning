import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../app';
import { closePool, getPool } from '../db';
import { ensureSchema } from '../schema';
import { EXPIRY_ADJUSTMENT_REASON } from '../ledger';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Integration tests for KAN-6 (US-03): the session-guarded
 * GET /api/profile endpoint (profile + balance + ledger + expiring-soon)
 * and the D1 expiry-adjustment design, against the real PostgreSQL test DB.
 */

const EMAIL = 'profile.test@runningrewards.test';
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
  await getPool().query('TRUNCATE users, point_ledger, sessions, login_attempts RESTART IDENTITY CASCADE');
}

async function registerUser(email = EMAIL): Promise<{ id: number; cookie: string }> {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { user: { id: number } };
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { id: body.user.id, cookie };
}

/** Complete onboarding for a user (awards the +250 welcome bonus). */
async function completeOnboarding(userId: number, overrides: Record<string, unknown> = {}): Promise<void> {
  const response = await fetch(`${baseUrl}/api/onboarding`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: userId,
      displayName: 'Profile Runner',
      gender: 'Female',
      dateOfBirth: '1992-03-03',
      weeklyGoalKm: 20,
      ...overrides,
    }),
  });
  expect(response.status).toBe(200);
}

function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

async function insertLedgerRow(
  userId: number,
  delta: number,
  reason: string,
  options: { createdAt?: Date; expiresAt?: Date | null } = {},
): Promise<number> {
  const result = await getPool().query<{ id: number }>(
    `INSERT INTO point_ledger (user_id, delta, reason, created_at, expires_at)
     VALUES ($1, $2, $3, COALESCE($4, now()), $5)
     RETURNING id`,
    [userId, delta, reason, options.createdAt ?? null, options.expiresAt === undefined ? null : options.expiresAt],
  );
  return result.rows[0].id;
}

async function fetchProfile(cookie?: string): Promise<Response> {
  return fetch(`${baseUrl}/api/profile`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

interface ProfileBody {
  user: {
    id: number;
    display_name: string;
    email: string | null;
    gender: string | null;
    date_of_birth: string | null;
    weekly_goal_km: string | number | null;
    is_onboarded: boolean;
  };
  balance: number;
  ledger: Array<{ id: number; delta: number; reason: string; created_at: string; expires_at: string | null }>;
  expiring_soon: { total: number; earliest_expires_at: string } | null;
}

describe('GET /api/profile — session guard (D2, EC-6)', () => {
  it('401 without a session cookie', async () => {
    const response = await fetchProfile();
    expect(response.status).toBe(401);
  });

  it('401 with an invalid session token', async () => {
    const response = await fetchProfile('rr_session=deadbeef');
    expect(response.status).toBe(401);
  });

  it('EC-6/D2: GET /api/users/:id stays session-free (behavior unchanged)', async () => {
    const { id } = await registerUser();
    const response = await fetch(`${baseUrl}/api/users/${id}`);
    expect(response.status).toBe(200);
  });
});

describe('GET /api/profile — profile fields (AC-1, AC-2)', () => {
  it('returns the session owner profile incl. the stored email (AC-2)', async () => {
    const { id, cookie } = await registerUser('Profile.Runner@Example.com');
    await completeOnboarding(id);

    const response = await fetchProfile(cookie);
    expect(response.status).toBe(200);
    const body = (await response.json()) as ProfileBody;
    expect(body.user.id).toBe(id);
    expect(body.user.display_name).toBe('Profile Runner');
    // Normalized (trimmed + lowercased) stored email — never hardcoded.
    expect(body.user.email).toBe('profile.runner@example.com');
    expect(body.user.is_onboarded).toBe(true);
    expect(body.user.weekly_goal_km).toBe('20');
  });

  it('scopes the response to the session owner (AC-8/EC-6)', async () => {
    const mine = await registerUser('owner@test.dev');
    const other = await registerUser('other@test.dev');
    await completeOnboarding(mine.id);
    await completeOnboarding(other.id);
    await insertLedgerRow(other.id, 999, 'run_credit — secret', { expiresAt: daysFromNow(200) });

    const response = await fetchProfile(mine.cookie);
    const body = (await response.json()) as ProfileBody;
    expect(body.user.id).toBe(mine.id);
    expect(body.ledger.some((row) => row.reason.includes('secret'))).toBe(false);
    expect(body.ledger.every((row) => row.reason !== 'run_credit — secret')).toBe(true);
    expect(body.balance).toBe(250); // only my welcome bonus, not theirs
  });
});

describe('GET /api/profile — balance and ledger (AC-5, AC-7, AC-8, EC-1, EC-3)', () => {
  it('EC-1: empty ledger → balance 0 and empty ledger array', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    expect(body.balance).toBe(0);
    expect(body.ledger).toEqual([]);
    expect(body.expiring_soon).toBeNull();
  });

  it('EC-3: mixed signs → balance is the signed SUM, ledger carries both signs', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    await insertLedgerRow(id, 1000, 'run_credit — 10km', { expiresAt: daysFromNow(365) });
    await insertLedgerRow(id, 500, 'run_credit — 5km', { expiresAt: daysFromNow(365) });
    await insertLedgerRow(id, -250, 'redemption — Water Bottle');

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    expect(body.balance).toBe(1250);
    expect(body.ledger.map((row) => row.delta)).toEqual([-250, 500, 1000]); // newest first
    expect(body.ledger.every((row) => row.reason !== 'welcome_bonus')).toBe(true);
  });

  it('AC-7: ledger is newest-first with ISO created_at timestamps', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    const older = await insertLedgerRow(id, 100, 'run_credit — old', {
      createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
      expiresAt: daysFromNow(355),
    });
    const newer = await insertLedgerRow(id, 50, 'run_credit — new', {
      createdAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000),
      expiresAt: daysFromNow(364),
    });

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    const reasons = body.ledger.map((row) => row.reason);
    expect(reasons.indexOf('run_credit — new')).toBeLessThan(reasons.indexOf('run_credit — old'));
    // Non-increasing created_at across the whole list (newest first).
    for (let i = 1; i < body.ledger.length; i += 1) {
      expect(new Date(body.ledger[i - 1].created_at).getTime())
        .toBeGreaterThanOrEqual(new Date(body.ledger[i].created_at).getTime());
    }
    expect(body.ledger[body.ledger.length - 1].id).toBe(older);
    expect(body.ledger.some((row) => row.id === newer)).toBe(true);
    expect(() => new Date(body.ledger[0].created_at).toISOString()).not.toThrow();
  });

  it('D1: welcome bonus earns expires_at = earned_at + 12 months (D5/EC-4)', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    const bonus = body.ledger.find((row) => row.reason === 'welcome_bonus');
    expect(bonus).toBeDefined();
    expect(bonus?.expires_at).not.toBeNull();
    const earned = new Date(bonus!.created_at).getTime();
    const expires = new Date(bonus!.expires_at!).getTime();
    const months = (expires - earned) / (30.44 * 24 * 60 * 60 * 1000);
    expect(months).toBeGreaterThan(11.9);
    expect(months).toBeLessThan(12.1);
  });
});

describe('D1 — expiry adjustment rows', () => {
  it('expired earning entry → immutable negative adjustment row reduces the balance', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    const expiredId = await insertLedgerRow(id, 500, 'run_credit — expired', {
      createdAt: new Date(Date.now() - 13 * 30 * 24 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000), // expired yesterday
    });
    await insertLedgerRow(id, 300, 'run_credit — live', { expiresAt: daysFromNow(300) });

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    // Balance = SUM(delta): +500 (expired, kept for audit) + 300 (live) - 500 (adjustment).
    expect(body.balance).toBe(300);

    const adjustment = body.ledger.find((row) => row.reason === EXPIRY_ADJUSTMENT_REASON);
    expect(adjustment).toBeDefined();
    expect(adjustment!.delta).toBe(-500);

    // The original earning row is untouched (append-only, audit trail).
    const original = await getPool().query('SELECT delta, reason, expires_at FROM point_ledger WHERE id = $1', [expiredId]);
    expect(original.rows[0]).toMatchObject({ delta: 500, reason: 'run_credit — expired' });
    expect(original.rows[0].expires_at).not.toBeNull();
  });

  it('is idempotent: repeated reads create exactly one adjustment row per expired entry', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    await insertLedgerRow(id, 400, 'run_credit — expired', {
      createdAt: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });

    await fetchProfile(cookie);
    await fetchProfile(cookie);
    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;

    const adjustments = body.ledger.filter((row) => row.reason === EXPIRY_ADJUSTMENT_REASON);
    expect(adjustments).toHaveLength(1);
    // +400 (expired, kept) - 400 (single adjustment) = 0.
    expect(body.balance).toBe(0);
  });

  it('adjusted entries do not appear in expiring-soon; non-earning rows never expire', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    await insertLedgerRow(id, 200, 'run_credit — expired long ago', {
      createdAt: new Date(Date.now() - 500 * 24 * 60 * 60 * 1000),
      expiresAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
    });
    await insertLedgerRow(id, -100, 'redemption — never expires');

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    expect(body.balance).toBe(-100); // +200 - 200 (adjustment) - 100 (redemption)
    expect(body.expiring_soon).toBeNull();
  });

  it('backfill: legacy earning rows without expires_at are migrated by ensureSchema', async () => {
    const { id } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    const legacy = await insertLedgerRow(id, 750, 'run_credit — legacy', { expiresAt: null });

    await ensureSchema(getPool()); // startup path on an "old" database

    const row = await getPool().query('SELECT expires_at, created_at FROM point_ledger WHERE id = $1', [legacy]);
    expect(row.rows[0].expires_at).not.toBeNull();
    const created = new Date(row.rows[0].created_at).getTime();
    const expires = new Date(row.rows[0].expires_at).getTime();
    const months = (expires - created) / (30.44 * 24 * 60 * 60 * 1000);
    expect(months).toBeGreaterThan(11.9);
    expect(months).toBeLessThan(12.1);
  });
});

describe('GET /api/profile — expiring soon (AC-9, AC-10, EC-5, D7)', () => {
  it('AC-9/D7: reports total + earliest expiry for entries expiring within 30 days', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    await insertLedgerRow(id, 250, 'run_credit — expiring sooner', { expiresAt: daysFromNow(10) });
    await insertLedgerRow(id, 100, 'run_credit — expiring later', { expiresAt: daysFromNow(20) });
    await insertLedgerRow(id, 500, 'run_credit — safe', { expiresAt: daysFromNow(90) });

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    expect(body.expiring_soon).not.toBeNull();
    expect(body.expiring_soon!.total).toBe(350);
    expect(body.expiring_soon!.earliest_expires_at.slice(0, 10)).toBe(daysFromNow(10).toISOString().slice(0, 10));
  });

  it('AC-10: hidden (null) when nothing expires within 30 days', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    await insertLedgerRow(id, 500, 'run_credit — far out', { expiresAt: daysFromNow(31 + 5) });

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    expect(body.expiring_soon).toBeNull();
  });

  it('EC-5: an entry expiring exactly in 30 days is INCLUDED (inclusive window)', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    await getPool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    // Expires in exactly 30 days minus a small margin so the timestamp is
    // strictly inside the inclusive 30-day window regardless of clock skew.
    const edge = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000 - 60 * 1000);
    await insertLedgerRow(id, 125, 'run_credit — 30-day edge', { expiresAt: edge });

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    expect(body.expiring_soon).not.toBeNull();
    expect(body.expiring_soon!.total).toBe(125);
  });

  it('EC-4/D5: the welcome bonus participates in the expiring-soon computation', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    // Force the just-earned welcome bonus to expire in 5 days.
    await getPool().query("UPDATE point_ledger SET expires_at = $2 WHERE user_id = $1 AND reason = 'welcome_bonus'", [
      id,
      daysFromNow(5),
    ]);

    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    expect(body.expiring_soon).not.toBeNull();
    expect(body.expiring_soon!.total).toBe(250);
  });
});

describe('AC-4 — Edit Profile via POST /api/onboarding creates no ledger entries', () => {
  it('re-saving an onboarded profile updates fields without a new ledger row', async () => {
    const { id, cookie } = await registerUser();
    await completeOnboarding(id);
    const before = await getPool().query('SELECT COUNT(*)::int AS count FROM point_ledger WHERE user_id = $1', [id]);

    const saveResponse = await fetch(`${baseUrl}/api/onboarding`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        id,
        displayName: 'Renamed Runner',
        gender: 'Male',
        dateOfBirth: '1992-03-03',
        weightKg: 72.5,
        heightCm: 180,
        weeklyGoalKm: 30,
      }),
    });
    expect(saveResponse.status).toBe(200);
    const saved = (await saveResponse.json()) as { display_name: string; balance: number; is_onboarded: boolean };
    expect(saved.display_name).toBe('Renamed Runner');
    expect(saved.is_onboarded).toBe(true);
    expect(saved.balance).toBe(250);

    const after = await getPool().query('SELECT COUNT(*)::int AS count FROM point_ledger WHERE user_id = $1', [id]);
    expect(after.rows[0].count).toBe(before.rows[0].count);

    // The profile endpoint reflects the update (AC-4).
    const body = (await (await fetchProfile(cookie)).json()) as ProfileBody;
    expect(body.user.display_name).toBe('Renamed Runner');
    expect(body.user.weekly_goal_km).toBe('30');
  });
});
