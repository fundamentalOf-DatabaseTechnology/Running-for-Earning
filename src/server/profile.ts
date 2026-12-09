/**
 * E3: GET /api/profile (dashboard payload with the COMPLETE ledger, no pagination; Q-4)
 *     PATCH /api/profile (display_name, weight_kg, height_cm, weekly_goal_km only; R3.8)
 */
import { Router } from 'express';
import { withTransaction } from './db.js';
import { HttpError, unauthenticated, validationError, type FieldErrors } from './errors.js';
import { requireSession, sessionUserId } from './auth.js';
import { applyExpiryAdjustments, getBalance, getExpiringSoon, lockUser } from './ledger.js';
import { findUserById, USER_COLUMNS, type PublicUser } from './users.js';
import { displayNameError, isPlainObject, LIMITS, numberFieldError } from './validation.js';

export const profileRouter = Router();

const REASON_LABELS: Record<string, string> = {
  welcome_bonus: 'Welcome Bonus',
  run_credit: 'Run credit',
  redemption: 'Reward redemption', // fallback; the item title is used when the redemption join resolves
  expiry_adjustment: 'Points expired',
};

interface LedgerRow {
  id: number;
  delta: number;
  reason: string;
  created_at: Date;
  expires_at: Date | null;
  source_ledger_id: number | null;
  redemption_code: string | null;
  item_id: number | null;
  item_title: string | null;
  run_id: number | null;
  run_has_route: boolean;
}

profileRouter.get('/', requireSession, async (req, res) => {
  const userId = sessionUserId(req);
  const payload = await withTransaction(async (client) => {
    await lockUser(client, userId);
    await applyExpiryAdjustments(client, userId);
    const user = await findUserById(client, userId);
    if (!user) throw unauthenticated();
    const balance = await getBalance(client, userId);
    const expiring_soon = await getExpiringSoon(client, userId);
    const ledger = await client.query<LedgerRow>(
      `SELECT pl.id, pl.delta, pl.reason, pl.created_at, pl.expires_at, pl.source_ledger_id,
              r.redemption_code, r.item_id, ri.title AS item_title,
              ru.id AS run_id, (ru.route_data IS NOT NULL) AS run_has_route
         FROM point_ledger pl
         LEFT JOIN redemptions r   ON r.ledger_id = pl.id
         LEFT JOIN reward_items ri ON ri.id = r.item_id
         LEFT JOIN runs ru         ON ru.ledger_id = pl.id   -- E12 R12.8: a flag only, never ru.route_data
        WHERE pl.user_id = $1
        ORDER BY pl.id DESC`,
      [userId],
    );
    return {
      user,
      balance,
      weekly_goal_progress_pct: 0, // placeholder: run tracking is out of scope (R3.7, Q-24)
      expiring_soon,
      ledger: {
        items: ledger.rows.map((row) => ({
          id: row.id,
          delta: row.delta,
          reason: row.reason,
          label: row.reason === 'redemption' && row.item_title ? row.item_title : REASON_LABELS[row.reason] ?? row.reason,
          created_at: row.created_at,
          expires_at: row.expires_at,
          source_ledger_id: row.source_ledger_id,
          redemption:
            row.redemption_code && row.item_id !== null
              ? { redemption_code: row.redemption_code, item_id: row.item_id }
              : null,
          // E12 (Sprint 5): non-null only for run_credit rows that have a runs row (seed rows -> null).
          run: row.run_id !== null ? { id: row.run_id, has_route: row.run_has_route } : null,
        })),
      },
    };
  });
  res.json(payload);
});

const EDITABLE = ['display_name', 'weight_kg', 'height_cm', 'weekly_goal_km'] as const;
type Editable = (typeof EDITABLE)[number];

profileRouter.patch('/', requireSession, async (req, res) => {
  const userId = sessionUserId(req);
  if (!isPlainObject(req.body)) throw validationError({ body: 'Send at least one editable field.' });
  const body = req.body;

  const fields: FieldErrors = {};
  for (const key of Object.keys(body)) {
    if (!(EDITABLE as readonly string[]).includes(key)) fields[key] = 'This field cannot be edited.';
  }
  const present = EDITABLE.filter((k) => body[k] !== undefined);
  if (present.length === 0 && Object.keys(fields).length === 0) {
    throw validationError({ body: 'Send at least one editable field.' });
  }
  const validators: Record<Editable, (v: unknown) => string | undefined> = {
    display_name: displayNameError,
    weight_kg: (v) => numberFieldError(v, 'Weight', LIMITS.weight_kg),
    height_cm: (v) => numberFieldError(v, 'Height', LIMITS.height_cm),
    weekly_goal_km: (v) => numberFieldError(v, 'Weekly goal', LIMITS.weekly_goal_km),
  };
  for (const k of present) {
    const msg = validators[k](body[k]);
    if (msg) fields[k] = msg;
  }
  if (Object.keys(fields).length) throw validationError(fields);

  const user = await withTransaction(async (client) => {
    const cur = await client.query<{ is_onboarded: boolean }>(
      'SELECT is_onboarded FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    if (cur.rowCount !== 1) throw unauthenticated();
    if (!cur.rows[0].is_onboarded) {
      throw new HttpError(409, 'ONBOARDING_INCOMPLETE', 'Complete onboarding before editing your profile.');
    }
    // Column names come only from the EDITABLE whitelist; values are parameters.
    const sets = present.map((k, i) => `${k} = $${i + 2}`);
    const values = present.map((k) => (k === 'display_name' ? (body[k] as string).trim() : body[k]));
    const r = await client.query<PublicUser>(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING ${USER_COLUMNS}`,
      [userId, ...values],
    );
    return r.rows[0];
  });
  res.json({ user });
});
