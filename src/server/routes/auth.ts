import { Router, type Response } from 'express';
import { getPool } from '../db';
import { getDummyPasswordHash, verifyPassword } from '../auth/password';
import {
  SESSION_COOKIE_NAME,
  createSession,
  destroySessionByToken,
  resolveSession,
  serializeClearedSessionCookie,
  serializeSessionCookie,
} from '../auth/sessions';
import { applyAttempt, isLocked, LOCKOUT_MINUTES } from '../auth/lockout';

export const GENERIC_LOGIN_ERROR = 'Invalid email or password';

export const authRouter = Router();

/** Normalize an email for lookups: trimmed, lowercased (US-01 edge case). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header?.split(';') ?? []) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

interface DbUserRow {
  id: number;
  email: string | null;
  display_name: string;
  gender: string | null;
  date_of_birth: Date;
  weight_kg: string | null;
  height_cm: string | null;
  weekly_goal_km: string | null;
  is_onboarded: boolean;
  created_at: Date | string;
}

function toClientUser(row: DbUserRow) {
  return {
    id: row.id,
    display_name: row.display_name,
    gender: row.gender,
    date_of_birth:
      row.date_of_birth instanceof Date
        ? row.date_of_birth.toISOString().slice(0, 10)
        : row.date_of_birth,
    weight_kg: row.weight_kg,
    height_cm: row.height_cm,
    weekly_goal_km: row.weekly_goal_km,
    is_onboarded: row.is_onboarded,
    email: row.email,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

/** GET /api/auth/me — 200 { user } for a valid session, 401 otherwise. */
authRouter.get('/me', async (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
  if (!token) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  const session = await resolveSession(token);
  if (session === null) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  const result = await getPool().query(
    `SELECT id, email, display_name, gender, date_of_birth, weight_kg,
            height_cm, weekly_goal_km, is_onboarded, created_at
       FROM users WHERE id = $1`,
    [session.userId],
  );
  if (result.rows.length === 0) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  res.status(200).json({ user: toClientUser(result.rows[0]) });
});

/** POST /api/auth/login — AC-1 happy path; AC-2 generic failure message. */
authRouter.post('/login', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (email === '' || password === '') {
    res.status(400).json({ error: 'email and password are required.' });
    return;
  }

  try {
    // AC-5: lockout guard runs before credential verification.
    if (await isLocked(email)) {
      res.status(423).json({
        error: `Too many failed login attempts. Account temporarily locked. Try again in ${LOCKOUT_MINUTES} minutes.`,
      });
      return;
    }

    const userResult = await getPool().query(
      `SELECT id, email, display_name, gender, date_of_birth, weight_kg,
              height_cm, weekly_goal_km, is_onboarded, created_at, password_hash
         FROM users WHERE lower(email) = $1`,
      [email],
    );
    const user = userResult.rows[0] as (DbUserRow & { password_hash: string }) | undefined;

    // AC-2/AC-4: identical generic message and comparable work (dummy scrypt
    // verification) whether or not the account exists.
    const storedHash =
      user?.password_hash ?? (await getDummyPasswordHash());
    const passwordOk = await verifyPassword(password, storedHash);

    if (user === undefined || !passwordOk) {
      await applyAttempt(email, true);
      sendLoginFailure(res);
      return;
    }

    await applyAttempt(email, false);
    const token = await createSession(user.id);
    res.setHeader('Set-Cookie', serializeSessionCookie(token));
    res.status(200).json({ user: toClientUser(user) });
  } catch (error) {
    res.status(500).json({ error: 'Login failed.' });
    console.error('POST /api/auth/login failed:', error);
  }
});

function sendLoginFailure(res: Response): void {
  res.status(401).json({ error: GENERIC_LOGIN_ERROR });
}

/** POST /api/auth/logout — destroy the session and clear the cookie. */
authRouter.post('/logout', async (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
  if (token) {
    await destroySessionByToken(token);
  }
  res.setHeader('Set-Cookie', serializeClearedSessionCookie());
  res.status(204).end();
});
