import { Router } from 'express';
import { getPool } from '../db';
import {
  applyExpiryAdjustments,
  fetchLedgerBalance,
  fetchLedgerHistory,
  getExpiringSoon,
  type ExpiringSoon,
  type LedgerEntry,
} from '../ledger';
import { SESSION_COOKIE_NAME, resolveSession } from '../auth/sessions';
import { parseCookies } from './auth';
import { type DbUserRow, toClientUser } from './onboarding';
import { formatDateOnly } from '../validation';

/**
 * KAN-6 (US-03): session-guarded profile + point-ledger endpoint.
 *
 * - PO decision D2: ONLY this new endpoint carries the session check;
 *   GET /api/users/:id (KAN-5) is deliberately left untouched.
 * - EC-6: the ledger is scoped to the session owner — the user id comes
 *   from the resolved session, never from a request parameter.
 * - D1: expiry adjustment rows are generated (idempotently) on every read
 *   BEFORE balance/ledger/expiring-soon are computed, so expired points
 *   always reduce the displayed balance.
 * - D6: the full ledger history is returned (no pagination in MVP).
 */
export const profileRouter = Router();

export interface ProfileResponse {
  user: ReturnType<typeof toClientUser> & { email: string | null };
  /** AC-5: displayed balance = SUM(delta) over ALL ledger rows (incl. adjustments). */
  balance: number;
  /** AC-7/AC-8: newest-first ledger history for the session owner. */
  ledger: LedgerEntry[];
  /** AC-9/AC-10/D7: null when nothing expires within the next 30 days. */
  expiring_soon: ExpiringSoon | null;
}

profileRouter.get('/', async (req, res) => {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
  if (!token) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  let session;
  try {
    session = await resolveSession(token);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load profile.' });
    console.error('GET /api/profile failed (session lookup):', error);
    return;
  }
  if (session === null) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  const userId = session.userId;

  try {
    // D1: settle expired points first (idempotent), then read.
    await applyExpiryAdjustments(userId);

    const userResult = await getPool().query(
      `SELECT u.id, u.display_name, u.gender, u.date_of_birth, u.weight_kg,
              u.height_cm, u.weekly_goal_km, u.is_onboarded, u.email, u.created_at
         FROM users u
        WHERE u.id = $1`,
      [userId],
    );
    if (userResult.rows.length === 0) {
      // Session points at a deleted user: treat as unauthenticated.
      res.status(401).json({ error: 'Not authenticated.' });
      return;
    }
    const row = userResult.rows[0] as DbUserRow & { email: string | null };

    const [balance, ledger, expiringSoon] = await Promise.all([
      fetchLedgerBalance(userId),
      fetchLedgerHistory(userId),
      getExpiringSoon(userId),
    ]);

    const clientUser = toClientUser(row);
    // AC-2: the email stored on the users row (normalized at registration).
    const dob =
      row.date_of_birth instanceof Date ? formatDateOnly(row.date_of_birth) : row.date_of_birth;
    const payload: ProfileResponse = {
      user: { ...clientUser, date_of_birth: dob, email: row.email },
      balance,
      ledger,
      expiring_soon: expiringSoon,
    };
    res.status(200).json(payload);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load profile.' });
    console.error('GET /api/profile failed:', error);
  }
});
