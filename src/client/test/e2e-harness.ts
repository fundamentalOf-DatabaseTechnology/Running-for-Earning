import type { Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from '../../server/app';
import { closePool, getPool } from '../../server/db';
import type { Pool } from 'pg';

/**
 * KAN-19 — E2E harness (TC-1..TC-16).
 *
 * Harness choice (documented in .agents/work/KAN-19/handoff.md): the
 * repository has no browser-E2E runner (no Playwright/Cypress dependency),
 * so the suite runs the REAL application stack inside the established
 * Vitest tooling instead:
 *
 * - the real Express API (`createApp()`) is bound to an ephemeral port,
 * - the real PostgreSQL test database `running_rewards_test` (dockerized
 *   Postgres 16 on localhost:54329, same as the `server/test/*.api.test.ts`
 *   suites) holds the state,
 * - the real React app (`<App />` and its full component tree) is rendered
 *   in jsdom exactly like the existing `client/__tests__/app.test.tsx`.
 *
 * The only bridge between the browser-like world and the server is a
 * `window.fetch` replacement that routes every client fetch to the real
 * Express server while emulating the browser cookie store for the
 * httpOnly `rr_session` cookie (jsdom has no cookie jar for `fetch`):
 * `Set-Cookie` responses are captured into a per-"browser" jar and
 * re-attached as a `Cookie` header on subsequent requests — the same
 * httpOnly round-trip a real browser performs (TC-1/TC-7/TC-15).
 *
 * Every test creates its own users through the real API (never the seed
 * script); shared tables are truncated between tests like the existing
 * server suites (`TRUNCATE ... RESTART IDENTITY CASCADE`).
 */

export interface E2eBrowser {
  /**
   * Cookie jar emulating the browser's httpOnly cookie store
   * (name -> value; entries are deleted when the server clears them).
   */
  cookies: Map<string, string>;
  /** Log of `${method} ${path}` for every request the app issued. */
  requests: string[];
}

const ORIGINAL_FETCH = globalThis.fetch;

export class E2eEnvironment {
  private server: Server | null = null;
  baseUrl = '';

  /** Apply the real schema and bind the real Express app to an ephemeral port. */
  async start(): Promise<void> {
    const schemaPath = resolve(process.cwd(), 'server/schema.sql');
    if (!existsSync(schemaPath)) {
      throw new Error(`schema.sql not found at ${schemaPath}`);
    }
    await getPool().query(readFileSync(schemaPath, 'utf8'));

    this.server = createApp().listen(0);
    const address = this.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Failed to bind E2E test server');
    }
    this.baseUrl = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    if (this.server !== null) {
      const closing = this.server;
      this.server = null;
      await new Promise<void>((resolveClose) => closing.close(() => resolveClose()));
    }
    await closePool();
  }

  /** Reset ALL state between tests (superset of the server-suite TRUNCATE). */
  async truncate(): Promise<void> {
    await getPool().query(
      'TRUNCATE users, point_ledger, sessions, login_attempts, reward_items, redemptions RESTART IDENTITY CASCADE',
    );
  }

  /**
   * Create a fresh "browser" (cookie jar + request log) and install its
   * fetch as the global `window.fetch` so the real app components hit the
   * real API. Returns a restore function.
   */
  installBrowser(): { browser: E2eBrowser; restore: () => void } {
    const browser: E2eBrowser = { cookies: new Map(), requests: [] };
    const baseUrl = this.baseUrl;
    const browserFetch: typeof fetch = async (input, init) => {
      const rawUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const target = new URL(rawUrl);
      target.protocol = new URL(baseUrl).protocol;
      target.host = new URL(baseUrl).host;

      const headers = new Headers(init?.headers);
      const cookieHeader = [...browser.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
      if (cookieHeader !== '') {
        headers.set('Cookie', cookieHeader);
      }

      const response = await ORIGINAL_FETCH(target.toString(), { ...init, headers });

      // Emulate the browser cookie store for the httpOnly session cookie:
      // store new values, drop cookies the server cleared (empty value).
      const setCookies =
        typeof response.headers.getSetCookie === 'function'
          ? response.headers.getSetCookie()
          : ([response.headers.get('set-cookie')].filter(Boolean) as string[]);
      for (const setCookie of setCookies) {
        const pair = setCookie.split(';')[0] ?? '';
        const index = pair.indexOf('=');
        if (index === -1) continue;
        const name = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        if (value === '') {
          browser.cookies.delete(name);
        } else {
          browser.cookies.set(name, value);
        }
      }

      browser.requests.push(`${init?.method ?? 'GET'} ${target.pathname}`);
      return response;
    };
    globalThis.fetch = browserFetch;
    return {
      browser,
      restore: () => {
        globalThis.fetch = ORIGINAL_FETCH;
      },
    };
  }

  pool(): Pool {
    return getPool();
  }
}

/* ------------------------------------------------------------------ */
/* In-test data factories — everything goes through the real API/DB.  */
/* ------------------------------------------------------------------ */

/** Register through the real API; returns the DB id of the new user. */
export async function registerUserViaApi(
  baseUrl: string,
  email: string,
  password = 'CorrectHorse1!',
): Promise<number> {
  const response = await ORIGINAL_FETCH(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (response.status !== 201) {
    throw new Error(`register failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { user: { id: number } };
  return body.user.id;
}

export interface OnboardingOverrides {
  displayName?: string;
  gender?: string | null;
  dateOfBirth?: string;
  weightKg?: number;
  heightCm?: number;
  weeklyGoalKm?: number;
}

/** Complete onboarding through the real API (awards the welcome bonus). */
export async function completeOnboardingViaApi(
  baseUrl: string,
  id: number,
  overrides: OnboardingOverrides = {},
): Promise<void> {
  const response = await ORIGINAL_FETCH(`${baseUrl}/api/onboarding`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      displayName: overrides.displayName ?? 'E2E Runner',
      gender: overrides.gender === null ? undefined : (overrides.gender ?? 'Female'),
      dateOfBirth: overrides.dateOfBirth ?? '1992-03-03',
      weightKg: overrides.weightKg,
      heightCm: overrides.heightCm,
      weeklyGoalKm: overrides.weeklyGoalKm,
    }),
  });
  if (response.status !== 200) {
    throw new Error(`onboarding failed: HTTP ${response.status}`);
  }
}

/**"
 * Log the active "browser" in through the real API. Uses the CURRENT
 * globalThis.fetch (the installed browser wrapper) so the httpOnly session
 * cookie is captured into the browser's cookie jar.
 */
export async function loginBrowser(
  baseUrl: string,
  email: string,
  password = 'CorrectHorse1!',
): Promise<void> {
  const response = await globalThis.fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    throw new Error(`login failed: HTTP ${response.status}`);
  }
}

/** Convenience: a registered AND onboarded user (welcome bonus credited). */
export async function createOnboardedUser(
  baseUrl: string,
  email: string,
  overrides: OnboardingOverrides = {},
): Promise<number> {
  const id = await registerUserViaApi(baseUrl, email);
  await completeOnboardingViaApi(baseUrl, id, overrides);
  return id;
}

/** Insert an arbitrary ledger row directly (test-side seeding, TC-10..TC-13). */
export async function insertLedgerRow(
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

/** Insert a catalog item directly (reward_items is seed-populated, no admin UI). */
export async function insertRewardItem(
  slug: string,
  cost: number,
  fulfillment: 'digital' | 'physical' = 'digital',
): Promise<number> {
  const result = await getPool().query<{ id: number }>(
    `INSERT INTO reward_items (slug, title, description, terms, cost, stock, fulfillment, image, voucher_valid_days)
     VALUES ($1, $2, 'E2E test item', 'E2E terms', $3, 10, $4, '/img/e2e.png', 30)
     RETURNING id`,
    [slug, `E2E Item ${slug}`, cost, fulfillment],
  );
  return result.rows[0].id;
}

/** Redeem through the real API (TC-10's ledger-changing action).
 *  Uses the ACTIVE globalThis.fetch (the installed browser wrapper) so the
 *  session-guarded endpoint sees the browser's httpOnly cookie. */
export async function redeemViaApi(
  baseUrl: string,
  itemId: number,
  idempotencyKey: string,
): Promise<number> {
  const response = await globalThis.fetch(`${baseUrl}/api/rewards/redeem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemId, idempotencyKey }),
  });
  if (response.status !== 201) {
    throw new Error(`redeem failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { cost: number };
  return body.cost;
}

export async function ledgerRowCount(userId: number): Promise<number> {
  const result = await getPool().query<{ count: number }>(
    'SELECT COUNT(*)::int AS count FROM point_ledger WHERE user_id = $1',
    [userId],
  );
  return result.rows[0].count;
}

export async function ledgerRowsOf(
  userId: number,
): Promise<Array<{ id: number; delta: number; reason: string }>> {
  const result = await getPool().query<{ id: number; delta: number; reason: string }>(
    'SELECT id, delta, reason FROM point_ledger WHERE user_id = $1 ORDER BY id',
    [userId],
  );
  return result.rows;
}

export async function userIsOnboarded(userId: number): Promise<boolean> {
  const result = await getPool().query<{ is_onboarded: boolean }>(
    'SELECT is_onboarded FROM users WHERE id = $1',
    [userId],
  );
  return result.rows[0].is_onboarded === true;
}

export function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

let emailCounter = 0;
/** Unique per-invocation email so repeated runs never collide. */
export function uniqueEmail(prefix: string): string {
  emailCounter += 1;
  return `${prefix}-${Date.now()}-${emailCounter}@e2e.runningrewards.test`;
}
