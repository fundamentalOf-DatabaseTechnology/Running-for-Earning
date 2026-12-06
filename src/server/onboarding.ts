/**
 * E2: POST /api/onboarding. One transaction; the +250 welcome bonus is granted at most once
 * (users row lock + is_onboarded check + partial unique index idx_point_ledger_welcome_bonus).
 */
import { Router } from 'express';
import { getPool, withTransaction } from './db.js';
import { HttpError, validationError, type FieldErrors } from './errors.js';
import { requireSession, sessionUserId } from './auth.js';
import { applyExpiryAdjustments, getBalance } from './ledger.js';
import { USER_COLUMNS, type PublicUser } from './users.js';
import {
  bodyOf,
  dateOfBirthError,
  displayNameError,
  genderError,
  LIMITS,
  numberFieldError,
} from './validation.js';

export const onboardingRouter = Router();

onboardingRouter.post('/', requireSession, async (req, res) => {
  const userId = sessionUserId(req);
  const body = bodyOf(req.body);

  const today = (await getPool().query<{ today: string }>('SELECT CURRENT_DATE AS today')).rows[0].today;
  const fields: FieldErrors = {};
  const checks: Array<[string, string | undefined]> = [
    ['display_name', displayNameError(body.display_name)],
    ['gender', genderError(body.gender)],
    ['date_of_birth', dateOfBirthError(body.date_of_birth, today)],
    ['weight_kg', numberFieldError(body.weight_kg, 'Weight', LIMITS.weight_kg)],
    ['height_cm', numberFieldError(body.height_cm, 'Height', LIMITS.height_cm)],
    ['weekly_goal_km', numberFieldError(body.weekly_goal_km, 'Weekly goal', LIMITS.weekly_goal_km)],
  ];
  for (const [k, msg] of checks) if (msg) fields[k] = msg;
  if (Object.keys(fields).length) throw validationError(fields);

  const result = await withTransaction(async (client) => {
    // Lock the user row first (§0 ledger write rule), then reject repeats before reaching the insert.
    const locked = await client.query<{ is_onboarded: boolean }>(
      'SELECT is_onboarded FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    if (locked.rowCount !== 1) throw new HttpError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
    if (locked.rows[0].is_onboarded) {
      throw new HttpError(409, 'ALREADY_ONBOARDED', 'Onboarding is already complete.');
    }

    const upd = await client.query<PublicUser>(
      `UPDATE users SET display_name = $2, gender = $3, date_of_birth = $4, weight_kg = $5,
                        height_cm = $6, weekly_goal_km = $7, is_onboarded = true
        WHERE id = $1
        RETURNING ${USER_COLUMNS}`,
      [
        userId,
        (body.display_name as string).trim(),
        (body.gender as string | undefined) ?? 'prefer_not_to_say',
        body.date_of_birth,
        body.weight_kg,
        body.height_cm,
        body.weekly_goal_km,
      ],
    );

    const bonus = await client.query<{ id: number; delta: number; expires_at: Date }>(
      `INSERT INTO point_ledger (user_id, delta, reason, expires_at)
       VALUES ($1, 250, 'welcome_bonus', now() + interval '12 months')
       ON CONFLICT (user_id) WHERE reason = 'welcome_bonus' DO NOTHING
       RETURNING id, delta, expires_at`,
      [userId],
    );

    await applyExpiryAdjustments(client, userId);
    const balance = await getBalance(client, userId);
    const b = bonus.rows[0];
    return {
      user: upd.rows[0],
      balance,
      welcome_bonus: b ? { ledger_id: b.id, delta: b.delta, expires_at: b.expires_at } : null,
    };
  });

  res.status(200).json(result);
});
