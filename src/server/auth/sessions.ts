import { createHash, randomBytes } from 'node:crypto';
import { getPool } from '../db';

/**
 * Server-side sessions for US-01 (KAN-4).
 *
 * The httpOnly cookie carries only an opaque random token; the database row
 * holds the SHA-256 of that token so a DB dump cannot be used to hijack
 * sessions. Expiry slides on every authenticated lookup.
 */

export const SESSION_COOKIE_NAME = 'rr_session';
/** Sliding expiry window (hours) applied on every authenticated request. */
export const SESSION_TTL_HOURS = 24;

/** SHA-256 of a raw token — what the sessions table stores. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Create a session row and return the raw client token. */
export async function createSession(userId: number): Promise<string> {
  const token = randomBytes(32).toString('hex');
  await getPool().query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [userId, hashToken(token), SESSION_TTL_HOURS],
  );
  return token;
}

export interface ResolvedSession {
  userId: number;
  sessionId: number;
}

/**
 * Resolve a raw session token to its (sliding-renewed) session.
 * Returns null for missing/unknown/expired tokens.
 */
export async function resolveSession(token: string | undefined): Promise<ResolvedSession | null> {
  if (token === undefined || token === '') {
    return null;
  }
  const result = await getPool().query(
    `SELECT s.id AS session_id, s.user_id
       FROM sessions s
      WHERE token_hash = $1 AND expires_at > now()`,
    [hashToken(token)],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  // Sliding expiry: every authenticated touch extends the window.
  await getPool().query(
    `UPDATE sessions SET expires_at = now() + make_interval(hours => $1) WHERE id = $2`,
    [SESSION_TTL_HOURS, row.session_id as number],
  );
  return { userId: row.user_id as number, sessionId: row.session_id as number };
}

/** Delete a session row (logout). */
export async function destroySessionByToken(token: string): Promise<void> {
  await getPool().query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

/** Serialize the session cookie (httpOnly; SameSite=Lax; 24h Max-Age). */
export function serializeSessionCookie(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_HOURS * 60 * 60}`;
}

/** Serialize an expired cookie that clears the session on the client. */
export function serializeClearedSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
