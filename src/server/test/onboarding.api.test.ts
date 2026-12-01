import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../app';
import { closePool, getPool } from '../db';
import { ensureSchema } from '../schema';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Integration tests for POST /api/onboarding and GET /api/users/:id
 * against the real PostgreSQL test database (running_rewards_test).
 */

const validPayload = {
  displayName: 'Runner One',
  gender: 'Female',
  dateOfBirth: '1990-05-15',
  weightKg: 72.5,
  heightCm: 180,
  weeklyGoalKm: 25,
};

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  // Apply the schema (idempotent CREATE TABLE IF NOT EXISTS).
  const schemaPath = resolve(process.cwd(), 'server/schema.sql');
  if (!existsSync(schemaPath)) {
    throw new Error(`schema.sql not found at ${schemaPath}`);
  }
  const schema = readFileSync(schemaPath, 'utf8');
  await getPool().query(schema);

  server = createApp().listen(0);
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Failed to bind test server');
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await closePool();
});

beforeEach(async () => {
  // Union cleanup (KAN-5 + KAN-4 suites share the test DB): CASCADE clears
  // the FK graph (sessions/login_attempts reference users).
  await getPool().query('TRUNCATE users, point_ledger, sessions, login_attempts RESTART IDENTITY CASCADE');
});

afterEach(async () => {
  await getPool().query('TRUNCATE users, point_ledger, sessions, login_attempts RESTART IDENTITY CASCADE');

});

async function postOnboarding(body: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/onboarding`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/onboarding', () => {
  it('creates a user with is_onboarded=true and returns the record (AC-10)', async () => {
    const response = await postOnboarding(validPayload);
    expect(response.status).toBe(201);
    const user = (await response.json()) as Record<string, unknown>;
    expect(user.is_onboarded).toBe(true);
    expect(user.display_name).toBe('Runner One');
    expect(user.date_of_birth).toBe('1990-05-15');
  });

  describe('welcome bonus (AC-11/AC-12)', () => {
    async function ledgerRows(userId: number) {
      const result = await getPool().query(
        `SELECT delta, reason FROM point_ledger WHERE user_id = $1 ORDER BY id`,
        [userId],
      );
      return result.rows;
    }

    it('credits +250 to the ledger on first completion and returns the balance (AC-11/AC-12)', async () => {
      const response = await postOnboarding(validPayload);
      expect(response.status).toBe(201);
      const user = (await response.json()) as { id: number; balance: number };

      expect(user.balance).toBe(250);
      expect(await ledgerRows(user.id)).toEqual([{ delta: 250, reason: 'welcome_bonus' }]);
    });

    it('is idempotent: repeat submissions by the same (now onboarded) user never duplicate the bonus', async () => {
      const first = await postOnboarding(validPayload);
      const created = (await first.json()) as { id: number; balance: number };
      expect(created.balance).toBe(250);

      // Resumed / repeat submission with the same id (already onboarded).
      const second = await postOnboarding({ ...validPayload, id: created.id, displayName: 'Runner One Again' });
      expect(second.status).toBe(200);
      const updated = (await second.json()) as { id: number; balance: number };

      expect(updated.id).toBe(created.id);
      expect(updated.balance).toBe(250); // unchanged — exactly one bonus entry
      expect(await ledgerRows(created.id)).toEqual([{ delta: 250, reason: 'welcome_bonus' }]);
    });

    it('awards the bonus once per user (a second new user gets their own bonus)', async () => {
      await postOnboarding(validPayload);
      const response = await postOnboarding({ ...validPayload, displayName: 'Runner Two' });
      const second = (await response.json()) as { id: number; balance: number };

      expect(second.balance).toBe(250);
      const total = await getPool().query(
        `SELECT COUNT(*)::int AS count FROM point_ledger WHERE reason = 'welcome_bonus'`,
      );
      expect(total.rows[0].count).toBe(2);
    });
  });

  it('stores optional fields as NULL when omitted (EC-3)', async () => {
    const response = await postOnboarding({
      displayName: 'Minimal Runner',
      dateOfBirth: '2000-01-01',
    });
    expect(response.status).toBe(201);
    const user = (await response.json()) as Record<string, unknown>;
    expect(user.gender).toBeNull();
    expect(user.weight_kg).toBeNull();
    expect(user.height_cm).toBeNull();
    expect(user.weekly_goal_km).toBeNull();
  });

  it('completes onboarding even when every permission was denied (AC-9, EC-4: no permission gating in the API)', async () => {
    const response = await postOnboarding({
      ...validPayload,
      permissions: { fitness: 'denied', notifications: 'denied' },
    });
    expect(response.status).toBe(201);
  });

  it('rejects a missing displayName (AC-7)', async () => {
    const response = await postOnboarding({ dateOfBirth: '1990-05-15' });
    expect(response.status).toBe(400);
  });

  it('rejects an empty displayName (AC-7)', async () => {
    const response = await postOnboarding({ ...validPayload, displayName: '   ' });
    expect(response.status).toBe(400);
  });

  it('rejects a missing dateOfBirth (AC-7)', async () => {
    const response = await postOnboarding({ displayName: 'Runner One' });
    expect(response.status).toBe(400);
  });

  it('rejects a future dateOfBirth (AC-7, EC-3)', async () => {
    const future = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const response = await postOnboarding({ ...validPayload, dateOfBirth: future });
    expect(response.status).toBe(400);
  });

  it('rejects a non-parseable dateOfBirth (AC-7, EC-3)', async () => {
    const response = await postOnboarding({ ...validPayload, dateOfBirth: 'not-a-date' });
    expect(response.status).toBe(400);
  });

  it('rejects non-numeric optional values (DB column is NUMERIC)', async () => {
    const response = await postOnboarding({ ...validPayload, weightKg: 'heavy' });
    expect(response.status).toBe(400);
  });

  it('upserts an existing row when id is provided instead of duplicating (EC-1 resume)', async () => {
    const first = await postOnboarding(validPayload);
    const created = (await first.json()) as { id: number };

    const second = await postOnboarding({
      id: created.id,
      displayName: 'Runner One Updated',
      gender: 'Male',
      dateOfBirth: '1990-05-15',
      weightKg: 80,
    });
    expect(second.status).toBe(200);
    const user = (await second.json()) as Record<string, unknown>;
    expect(user.id).toBe(created.id);
    expect(user.is_onboarded).toBe(true);
    expect(await getPool().query('SELECT COUNT(*)::int AS count FROM users')).toMatchObject({
      rows: [{ count: 1 }],
    });
  });

  it('rejects a non-numeric id', async () => {
    const response = await postOnboarding({ ...validPayload, id: 'abc' });
    expect(response.status).toBe(400);
  });
});

describe('GET /api/users/:id', () => {
  it('returns the user record (EC-1 resume source of truth)', async () => {
    const created = await postOnboarding(validPayload);
    const createdUser = (await created.json()) as { id: number };

    const response = await fetch(`${baseUrl}/api/users/${createdUser.id}`);
    expect(response.status).toBe(200);
    const user = (await response.json()) as Record<string, unknown>;
    expect(user.id).toBe(createdUser.id);
    expect(user.display_name).toBe('Runner One');
    expect(user.is_onboarded).toBe(true);
    expect(user.balance).toBe(250); // AC-12: computed ledger balance
  });

  it('returns 404 for an unknown user', async () => {
    const response = await fetch(`${baseUrl}/api/users/99999`);
    expect(response.status).toBe(404);
  });

  it('returns 400 for a malformed id', async () => {
    const response = await fetch(`${baseUrl}/api/users/not-a-number`);
    expect(response.status).toBe(400);
  });
});

describe('schema bootstrap (self-migration at startup)', () => {
  it('re-creates a missing welcome-bonus index and POST /api/onboarding succeeds again (stale-DB 500 regression)', async () => {
    // Simulate the user's stale database (predates the welcome-bonus index):
    // the bonus insert's ON CONFLICT clause fails without it, so saves 500.
    await getPool().query('DROP INDEX IF EXISTS idx_point_ledger_welcome_bonus');
    const missing = await getPool().query(
      "SELECT 1 FROM pg_indexes WHERE indexname = 'idx_point_ledger_welcome_bonus'",
    );
    expect(missing.rowCount).toBe(0);

    // Server startup path: ensureSchema() applies the idempotent schema.
    await ensureSchema(getPool());

    // Index restored -> POST /api/onboarding saves and credits the bonus.
    const indexes = await getPool().query(
      "SELECT 1 FROM pg_indexes WHERE indexname = 'idx_point_ledger_welcome_bonus'",
    );
    expect(indexes.rowCount).toBe(1);

    const response = await postOnboarding({ ...validPayload, displayName: 'Bootstrap Runner' });
    expect(response.status).toBe(201);
    const user = (await response.json()) as { id: number; balance: number };
    expect(user.balance).toBe(250);
    const ledger = await getPool().query(
      'SELECT reason FROM point_ledger WHERE user_id = $1',
      [user.id],
    );
    expect(ledger.rows).toEqual([{ reason: 'welcome_bonus' }]);
  });

  it('ensureSchema is idempotent (safe to run on every startup)', async () => {
    await expect(ensureSchema(getPool())).resolves.toBeUndefined();
    await expect(ensureSchema(getPool())).resolves.toBeUndefined();
  });

  it('ensureSchema fails loudly when schema.sql cannot be found', async () => {
    const originalCwd = process.cwd();
    try {
      process.chdir('/'); // no server/schema.sql reachable from here
      await expect(ensureSchema(getPool())).rejects.toThrow(/schema\.sql/);
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe('registered-user onboarding upsert (KAN-4+KAN-5 integration regression)', () => {
  it('T3: completing onboarding for a REGISTERED user updates the existing row (no duplicate) and awards the bonus exactly once', async () => {
    // Register (KAN-4): creates the row with is_onboarded=false, NULL profile.
    const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'merge.regression@test.dev', password: 'Str0ngPass1' }),
    });
    expect(registerResponse.status).toBe(201);
    const registered = (await registerResponse.json()) as { user: { id: number } };
    const registeredId = registered.user.id;

    const countBefore = await getPool().query('SELECT COUNT(*)::int AS count FROM users');
    const rowsBefore = countBefore.rows[0].count;

    // Complete onboarding for the REGISTERED row (id pass-through).
    const response = await postOnboarding({
      id: registeredId,
      displayName: 'Merge Runner',
      gender: 'Prefer not to say',
      dateOfBirth: '1995-06-15',
      weeklyGoalKm: 20,
    });
    expect(response.status).toBe(200);
    const user = (await response.json()) as { id: number; is_onboarded: boolean; balance: number };
    expect(user.id).toBe(registeredId); // same row, not a new one
    expect(user.is_onboarded).toBe(true);
    expect(user.balance).toBe(250); // bonus lands on the registered row

    const countAfter = await getPool().query('SELECT COUNT(*)::int AS count FROM users');
    expect(countAfter.rows[0].count).toBe(rowsBefore); // no duplicate row

    // Repeat submission (e.g. resume/double-submit): bonus stays exactly once.
    await postOnboarding({
      id: registeredId,
      displayName: 'Merge Runner',
      gender: 'Prefer not to say',
      dateOfBirth: '1995-06-15',
    });
    const ledger = await getPool().query(
      "SELECT COUNT(*)::int AS count FROM point_ledger WHERE user_id = $1 AND reason = 'welcome_bonus'",
      [registeredId],
    );
    expect(ledger.rows[0].count).toBe(1);
  });
});
