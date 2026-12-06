/**
 * Shared harness for the QA integration suites.
 *
 * - The real Express app (createApp) listens on an ephemeral port; requests go over real TCP via
 *   supertest(baseUrl), so parallel requests use separate HTTP connections and separate pg clients.
 * - The DB is reset per test by recreating the schema (A-14): DROP SCHEMA public CASCADE, then ensureSchema().
 * - `db` is an independent pg pool used only for assertions and fixtures (never the app's pool).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import pg from 'pg';
import supertest from 'supertest';
import { createApp } from '../../src/server/app.js';
import { closePool, ensureSchema } from '../../src/server/db.js';

const url = process.env.DATABASE_URL ?? '';
// Safety: this harness drops the public schema. Refuse anything that is not an explicit test database.
if (!/\/rr_test(\?|$)/.test(url)) {
  throw new Error(`Refusing to run integration tests against DATABASE_URL=${url} (database name must be rr_test)`);
}

export const db = new pg.Pool({ connectionString: url, max: 5 });

let server: Server | null = null;
let baseUrl = '';

export async function startServer(): Promise<void> {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export async function stopServer(): Promise<void> {
  if (server) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  await closePool();
  await db.end();
}

/** supertest bound to the real listening server (a new TCP connection per request). */
export function api() {
  return supertest(baseUrl);
}

export async function resetDb(): Promise<void> {
  // Sprint 3 (E8): the warehouse lives in schema "dw" with no FKs into public, so drop it explicitly.
  await db.query('DROP SCHEMA IF EXISTS dw CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await ensureSchema();
}

/* ------------------------------------------------------------------ fixtures */

export const PASSWORD = 'Runner123';

export function sessionCookieFrom(res: { headers: Record<string, unknown> }): string | null {
  const raw = res.headers['set-cookie'] as string[] | string | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const c = list.find((s) => s.startsWith('rr_session='));
  return c ?? null;
}

/** "rr_session=<token>" (the request Cookie header value) from a Set-Cookie response. */
export function cookiePair(res: { headers: Record<string, unknown> }): string {
  const c = sessionCookieFrom(res);
  if (!c) throw new Error('no rr_session cookie in response');
  return c.split(';')[0];
}

export function tokenOf(cookie: string): string {
  return cookie.split(';')[0].slice('rr_session='.length);
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export interface TestUser {
  id: number;
  email: string;
  cookie: string;
}

let userSeq = 0;
export async function registerUser(email = `qa.user${++userSeq}.${Date.now()}@example.com`): Promise<TestUser> {
  const res = await api().post('/api/auth/register').send({ email, password: PASSWORD, display_name: 'QA Runner' });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { id: res.body.user.id, email, cookie: cookiePair(res) };
}

export const ONBOARDING = {
  display_name: 'QA Runner',
  gender: 'prefer_not_to_say',
  date_of_birth: '1995-04-12',
  weight_kg: 68,
  height_cm: 175,
  weekly_goal_km: 15,
};

export async function onboard(u: TestUser) {
  return api().post('/api/onboarding').set('Cookie', u.cookie).send(ONBOARDING);
}

/**
 * A user with exactly `points` (as run_credit rows inserted directly, expiring in 12 months).
 * Not onboarded, so no welcome bonus is involved.
 */
export async function userWithPoints(points: number): Promise<TestUser> {
  const u = await registerUser();
  if (points > 0) await addEarning(u.id, points);
  return u;
}

/** Direct INSERT of an earning row (inserts are allowed on the append-only ledger). */
export async function addEarning(
  userId: number,
  delta: number,
  opts: { expiresAt?: string; createdAt?: string } = {},
): Promise<number> {
  const r = await db.query<{ id: number }>(
    `INSERT INTO point_ledger (user_id, delta, reason, expires_at, created_at)
     VALUES ($1, $2, 'run_credit', COALESCE($3::timestamptz, now() + interval '12 months'), COALESCE($4::timestamptz, now()))
     RETURNING id`,
    [userId, delta, opts.expiresAt ?? null, opts.createdAt ?? null],
  );
  return r.rows[0].id;
}

/** Direct INSERT of a bare redemption debit (no redemptions row), used for expiry fixtures. */
export async function addDebit(userId: number, amount: number): Promise<number> {
  const r = await db.query<{ id: number }>(
    `INSERT INTO point_ledger (user_id, delta, reason) VALUES ($1, $2, 'redemption') RETURNING id`,
    [userId, -amount],
  );
  return r.rows[0].id;
}

let itemSeq = 0;
export async function createItem(
  opts: { cost: number; stock: number; fulfillment?: 'digital' | 'physical'; validDays?: number; title?: string },
): Promise<number> {
  const n = ++itemSeq;
  const r = await db.query<{ id: number }>(
    `INSERT INTO reward_items (slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days)
     VALUES ($1, $2, 'QA item', 'QA terms', $3, $4, $5, NULL, $6) RETURNING id`,
    [`qa-item-${n}`, opts.title ?? `QA Item ${n}`, opts.cost, opts.stock, opts.fulfillment ?? 'digital', opts.validDays ?? 30],
  );
  return r.rows[0].id;
}

export function redeem(u: TestUser, itemId: number, key: string = randomUUID(), extra: Record<string, unknown> = {}) {
  return api()
    .post('/api/rewards/redeem')
    .set('Cookie', u.cookie)
    .send({ item_id: itemId, idempotency_key: key, ...extra });
}

/* ------------------------------------------------------------------ DB assertions */

export async function sumDelta(userId: number): Promise<number> {
  const r = await db.query<{ s: string }>('SELECT COALESCE(SUM(delta),0)::text AS s FROM point_ledger WHERE user_id = $1', [userId]);
  return Number(r.rows[0].s);
}

export async function count(sql: string, params: unknown[] = []): Promise<number> {
  const r = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) q`, params);
  return Number(r.rows[0].n);
}

export async function ledgerCount(userId: number, reason?: string): Promise<number> {
  return reason
    ? count('SELECT 1 FROM point_ledger WHERE user_id = $1 AND reason = $2', [userId, reason])
    : count('SELECT 1 FROM point_ledger WHERE user_id = $1', [userId]);
}

export async function redemptionCount(userId?: number): Promise<number> {
  return userId === undefined
    ? count('SELECT 1 FROM redemptions')
    : count('SELECT 1 FROM redemptions WHERE user_id = $1', [userId]);
}

export async function stockOf(itemId: number): Promise<number> {
  const r = await db.query<{ stock: number }>('SELECT stock FROM reward_items WHERE id = $1', [itemId]);
  return r.rows[0].stock;
}

export function statuses(results: Array<{ status: number }>): number[] {
  return results.map((r) => r.status).sort();
}

export const ITERATIONS = 5;
