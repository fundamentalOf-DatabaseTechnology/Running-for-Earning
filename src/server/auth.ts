/**
 * E1: authentication and server-side sessions.
 * - scrypt N=16384 r=8 p=1, 64-byte key, 16-byte salt; format scrypt$16384$8$1$<saltHex>$<hashHex> (R1.3)
 * - rr_session cookie holds a 32-byte base64url token; the DB stores only sha256(token) hex (R1.4)
 * - sliding 24 h expiry, cookie re-issued on every authenticated request (R1.5, R1.6, A-5)
 * - lockout: 5 consecutive failures per email_norm lock for 15 min, atomic UPSERT (R1.7)
 */
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { Router, type CookieOptions, type NextFunction, type Request, type Response } from 'express';
import { getPool, isUniqueViolation, withTransaction, type Queryable } from './db.js';
import { HttpError, unauthenticated, validationError, type FieldErrors } from './errors.js';
import { applyExpiryAdjustments, getBalance, lockUser, settledBalance } from './ledger.js';
import { findUserById, USER_COLUMNS, type PublicUser } from './users.js';
import { bodyOf, displayNameError, emailError, LIMITS, normalizeEmail, passwordPolicyError } from './validation.js';

/* ------------------------------------------------------------------ password hashing */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;
const SCRYPT_OPTS: ScryptOptions = { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 };

function scrypt(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.keylen, SCRYPT_OPTS);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltHex, hashHex] = parts;
  const expected = Buffer.from(hashHex, 'hex');
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 64 * 1024 * 1024,
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Dummy hash so an unknown email costs the same scrypt work as a wrong password (R1.8). */
let dummyHashPromise: Promise<string> | null = null;
function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(16).toString('hex'));
  return dummyHashPromise;
}

/* ------------------------------------------------------------------ session tokens + cookie */

export const SESSION_COOKIE = 'rr_session';
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // base64url(32 bytes), no padding

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function cookieOptions(maxAgeMs: number): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeMs,
    secure: process.env.NODE_ENV === 'production',
  };
}

function setSessionCookie(res: Response, token: string): void {
  res.cookie(SESSION_COOKIE, token, cookieOptions(SESSION_MAX_AGE_MS));
}

function clearSessionCookie(res: Response): void {
  res.cookie(SESSION_COOKIE, '', cookieOptions(0)); // Max-Age=0
}

/** Reads rr_session from the Cookie header. Returns null when absent or malformed (no DB call then). */
function readSessionToken(req: Request): { present: boolean; token: string | null } {
  const header = req.headers.cookie;
  if (!header) return { present: false, token: null };
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== SESSION_COOKIE) continue;
    let value = part.slice(idx + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      return { present: true, token: null };
    }
    return { present: true, token: TOKEN_RE.test(value) ? value : null };
  }
  return { present: false, token: null };
}

async function createSession(db: Queryable, userId: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '24 hours')`,
    [userId, hashToken(token)],
  );
  return token;
}

/* ------------------------------------------------------------------ middleware */

declare module 'express-serve-static-core' {
  interface Request {
    userId?: number;
    sessionId?: number;
  }
}

/**
 * requireSession: validates the cookie, slides expires_at by 24 h and re-issues the cookie.
 * Missing / malformed / unknown / expired -> 401 UNAUTHENTICATED (expired rows are deleted, cookie cleared).
 */
export async function requireSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  const { present, token } = readSessionToken(req);
  if (!token) {
    if (present) clearSessionCookie(res);
    throw unauthenticated();
  }
  const tokenHash = hashToken(token);
  const pool = getPool();
  const r = await pool.query<{ id: number; user_id: number }>(
    `UPDATE sessions SET expires_at = now() + interval '24 hours'
      WHERE token_hash = $1 AND expires_at > now()
      RETURNING id, user_id`,
    [tokenHash],
  );
  if (r.rowCount !== 1) {
    await pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
    clearSessionCookie(res);
    throw unauthenticated();
  }
  req.userId = r.rows[0].user_id;
  req.sessionId = r.rows[0].id;
  setSessionCookie(res, token);
  next();
}

/** The session user's id (requireSession must have run). */
export function sessionUserId(req: Request): number {
  if (req.userId === undefined) throw unauthenticated();
  return req.userId;
}

/* ------------------------------------------------------------------ routes */

export const authRouter = Router();

const LOCK_THRESHOLD = 5;

authRouter.post('/register', async (req, res) => {
  const body = bodyOf(req.body);
  const fields: FieldErrors = {};
  const eErr = emailError(body.email);
  if (eErr) fields.email = eErr;
  const pErr = passwordPolicyError(body.password);
  if (pErr) fields.password = pErr;
  const nErr = displayNameError(body.display_name);
  if (nErr) fields.display_name = nErr;
  if (Object.keys(fields).length) throw validationError(fields);

  const email = normalizeEmail(body.email as string);
  const displayName = (body.display_name as string).trim();
  const passwordHash = await hashPassword(body.password as string); // only after the 128-char cap passed

  try {
    const { user, token } = await withTransaction(async (client) => {
      const ins = await client.query<PublicUser>(
        `INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3) RETURNING ${USER_COLUMNS}`,
        [email, passwordHash, displayName],
      );
      const user = ins.rows[0];
      const token = await createSession(client, user.id);
      return { user, token };
    });
    setSessionCookie(res, token);
    res.status(201).json({ user, balance: 0 });
  } catch (err) {
    if (isUniqueViolation(err, 'users_email_uq')) {
      throw new HttpError(409, 'EMAIL_TAKEN', 'This email is already registered.');
    }
    throw err;
  }
});

authRouter.post('/login', async (req, res) => {
  const body = bodyOf(req.body);
  const fields: FieldErrors = {};
  if (typeof body.email !== 'string' || body.email.trim() === '') fields.email = 'Email is required.';
  if (typeof body.password !== 'string' || body.password === '') fields.password = 'Password is required.';
  else if (body.password.length > LIMITS.password_max) fields.password = `Password must be ${LIMITS.password_max} characters or fewer.`;
  if (Object.keys(fields).length) throw validationError(fields);

  const emailNorm = normalizeEmail(body.email as string);
  const password = body.password as string;
  const pool = getPool();

  // 2. Locked? Reject without incrementing.
  const lock = await pool.query<{ retry_after_seconds: number }>(
    `SELECT CEIL(EXTRACT(EPOCH FROM (locked_until - now())))::int AS retry_after_seconds
       FROM login_attempts WHERE email_norm = $1 AND locked_until > now()`,
    [emailNorm],
  );
  if (lock.rowCount === 1) throw lockedError(lock.rows[0].retry_after_seconds);

  // 3-4. Look up + verify (dummy hash for unknown emails: same work, same response).
  const found = await pool.query<{ id: number; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE lower(email) = $1',
    [emailNorm],
  );
  const row = found.rows[0];
  const ok = await verifyPassword(password, row ? row.password_hash : await dummyHash());

  if (!row || !ok) {
    // 5. One atomic UPSERT: increment, reset to 1 after an expired lock, lock at the 5th failure.
    await pool.query(
      `INSERT INTO login_attempts AS la (email_norm, failed_count, locked_until, updated_at)
       VALUES ($1, 1, NULL, now())
       ON CONFLICT (email_norm) DO UPDATE SET
         failed_count = CASE WHEN la.locked_until IS NOT NULL AND la.locked_until <= now() THEN 1
                             ELSE la.failed_count + 1 END,
         locked_until = CASE WHEN la.locked_until > now() THEN la.locked_until
                             WHEN (CASE WHEN la.locked_until IS NOT NULL AND la.locked_until <= now() THEN 1
                                        ELSE la.failed_count + 1 END) >= $2
                               THEN now() + interval '15 minutes'
                             ELSE NULL END,
         updated_at = now()`,
      [emailNorm, LOCK_THRESHOLD],
    );
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  // 6-8. Success: reset counter, rotate the presented session, create a new one.
  const { token: oldToken } = readSessionToken(req);
  const token = await withTransaction(async (client) => {
    await client.query('DELETE FROM login_attempts WHERE email_norm = $1', [emailNorm]);
    if (oldToken) await client.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(oldToken)]);
    return createSession(client, row.id);
  });
  setSessionCookie(res, token);

  const balance = await settledBalance(row.id);
  const user = await findUserById(pool, row.id);
  res.status(200).json({ user, balance });
});

function lockedError(seconds: number): HttpError {
  const retry = Math.min(900, Math.max(1, Number(seconds) || 1));
  return new HttpError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again later.', {
    retry_after_seconds: retry,
  });
}

authRouter.post('/logout', async (req, res) => {
  const { token } = readSessionToken(req);
  if (token) await getPool().query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  clearSessionCookie(res);
  res.status(204).end();
});

authRouter.get('/me', requireSession, async (req, res) => {
  const userId = sessionUserId(req);
  const result = await withTransaction(async (client) => {
    await lockUser(client, userId);
    await applyExpiryAdjustments(client, userId);
    const balance = await getBalance(client, userId);
    const user = await findUserById(client, userId);
    return { user, balance };
  });
  if (!result.user) throw unauthenticated();
  res.json(result);
});
