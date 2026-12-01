import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../app';
import { closePool, getPool } from '../db';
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
