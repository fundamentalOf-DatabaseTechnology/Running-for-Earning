// KAN-6 BUG FIX (rework 1) — DOB timezone regression test.
//
// This file pins the worker timezone to UTC+14 (Pacific/Kiritimati) BEFORE
// any query runs: pg returns a DATE column as LOCAL midnight, so with the
// old `toISOString().slice(0, 10)` serialization on GET /api/auth/me the
// stored 2023-01-11 came back as 2023-01-10 (one day early). The fixed
// serializers (formatDateOnly, same helper as GET /api/profile) format in
// the parse timezone and round-trip the stored DATE exactly, in any TZ.
process.env.TZ = 'Pacific/Kiritimati';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../app';
import { closePool, getPool } from '../db';
import { hashPassword } from '../auth/password';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const EMAIL = 'dob.tz@runningrewards.test';
const PASSWORD = 'CorrectHorse1!';
const STORED_DOB = '2023-01-11'; // the exact value the user reported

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
  await getPool().query('TRUNCATE users, point_ledger, sessions, login_attempts RESTART IDENTITY CASCADE');
  await getPool().query(
    `INSERT INTO users (display_name, gender, date_of_birth, is_onboarded, email, password_hash)
     VALUES ('Trung', 'Male', $1, true, $2, $3)`,
    [STORED_DOB, EMAIL, await hashPassword(PASSWORD)],
  );
});

afterEach(async () => {
  await getPool().query('TRUNCATE users, point_ledger, sessions, login_attempts RESTART IDENTITY CASCADE');
});

async function login(): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  expect(response.status).toBe(200);
  return (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
}

describe('DOB serialization (KAN-6 rework 1, forced UTC+14 server timezone)', () => {
  it('GET /api/auth/me returns the DOB exactly as stored (no UTC day shift)', async () => {
    const cookie = await login();
    const response = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: { date_of_birth: string } };
    expect(body.user.date_of_birth).toBe(STORED_DOB);
  });

  it('POST /api/auth/login returns the DOB exactly as stored', async () => {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const body = (await response.json()) as { user: { date_of_birth: string } };
    expect(body.user.date_of_birth).toBe(STORED_DOB);
  });

  it('GET /api/profile returns the DOB exactly as stored (KAN-6 path)', async () => {
    const cookie = await login();
    const response = await fetch(`${baseUrl}/api/profile`, { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: { date_of_birth: string } };
    expect(body.user.date_of_birth).toBe(STORED_DOB);
  });
});
