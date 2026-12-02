import { Router } from 'express';
import { getPool } from '../db';
import {
  asOptionalNumeric,
  asTrimmedString,
  formatDateOnly,
  isValidPastDate,
} from '../validation';

export const onboardingRouter = Router();

/** AC-11: one-time welcome bonus, credited on the false -> true transition. */
export const WELCOME_BONUS_POINTS = 250;
export const WELCOME_BONUS_REASON = 'welcome_bonus';

export interface DbUserRow {
  id: number;
  display_name: string;
  gender: string | null;
  date_of_birth: Date | string;
  weight_kg: string | null;
  height_cm: string | null;
  weekly_goal_km: string | null;
  is_onboarded: boolean;
  created_at: Date | string;
  balance?: number | string;
}

/** Serialize a user row for the frontend (date as YYYY-MM-DD, numeric balance). */
export function toClientUser(row: DbUserRow) {
  return {
    id: row.id,
    display_name: row.display_name,
    gender: row.gender,
    date_of_birth: row.date_of_birth instanceof Date ? formatDateOnly(row.date_of_birth) : row.date_of_birth,
    weight_kg: row.weight_kg,
    height_cm: row.height_cm,
    weekly_goal_km: row.weekly_goal_km,
    is_onboarded: row.is_onboarded,
    // AC-12: computed point balance (SUM of the user's ledger deltas).
    balance: typeof row.balance === 'number' ? row.balance : Number(row.balance ?? 0),
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

async function fetchBalance(userId: number): Promise<number> {
  const result = await getPool().query<{ balance: string | number }>(
    'SELECT COALESCE(SUM(delta), 0)::int AS balance FROM point_ledger WHERE user_id = $1',
    [userId],
  );
  return Number(result.rows[0]?.balance ?? 0);
}

/**
 * AC-11: record the one-time +250 welcome bonus. The unique partial index
 * on (user_id) WHERE reason = 'welcome_bonus' (schema.sql) makes this
 * idempotent even under races; the transition check (only when the user
 * was not yet onboarded) is the primary guard. Repeat submissions for an
 * already-onboarded user never reach this.
 *
 * KAN-6 (D5/EC-4): the bonus is an EARNING entry, so it carries
 * expires_at = earned_at + 12 months like every other earned amount.
 */
async function awardWelcomeBonusOnce(userId: number): Promise<void> {
  await getPool().query(
    `INSERT INTO point_ledger (user_id, delta, reason, expires_at)
     VALUES ($1, $2, $3, now() + INTERVAL '12 months')
     ON CONFLICT (user_id) WHERE reason = $3 DO NOTHING`,
    [userId, WELCOME_BONUS_POINTS, WELCOME_BONUS_REASON],
  );
}

/**
 * FR-2.5 / AC-10: completing onboarding upserts the user with is_onboarded=true,
 * awards the one-time welcome bonus (AC-11), and returns the record including
 * the computed balance (AC-12). The API has no permission gating: toggle states
 * are irrelevant here (AC-8/AC-9/EC-4).
 */
onboardingRouter.post('/', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;

  const displayName = asTrimmedString(body.displayName);
  const genderRaw = asTrimmedString(body.gender);
  const dateOfBirth = asTrimmedString(body.dateOfBirth);

  if (displayName === null || displayName === '') {
    res.status(400).json({ error: 'displayName is required.' });
    return;
  }
  if (dateOfBirth === null || dateOfBirth === '') {
    res.status(400).json({ error: 'dateOfBirth is required.' });
    return;
  }
  if (!isValidPastDate(dateOfBirth)) {
    res.status(400).json({ error: 'dateOfBirth must be a valid past date.' });
    return;
  }

  const weightKg = asOptionalNumeric(body.weightKg);
  const heightCm = asOptionalNumeric(body.heightCm);
  const weeklyGoalKm = asOptionalNumeric(body.weeklyGoalKm);
  if (weightKg === undefined || heightCm === undefined || weeklyGoalKm === undefined) {
    res.status(400).json({ error: 'weightKg, heightCm and weeklyGoalKm must be numbers when provided.' });
    return;
  }
  const gender = genderRaw === '' ? null : genderRaw;

  const id = asOptionalNumeric(body.id);
  if (id === undefined) {
    res.status(400).json({ error: 'id must be a number when provided.' });
    return;
  }

  try {
    const pool = getPool();

    // AC-11: capture the pre-completion onboarding state for the transition
    // check, and whether the id refers to an existing row (registered users
    // from KAN-4 exist with is_onboarded=false).
    let wasOnboarded = false;
    let rowExisted = false;
    if (id !== null) {
      const existing = await pool.query<{ is_onboarded: boolean }>('SELECT is_onboarded FROM users WHERE id = $1', [id]);
      if (existing.rows[0] !== undefined) {
        rowExisted = true;
        wasOnboarded = existing.rows[0].is_onboarded === true;
      }
    }

    let row: DbUserRow | undefined;
    if (id !== null) {
      const updated = await pool.query(
        `UPDATE users
            SET display_name = $1, gender = $2, date_of_birth = $3,
                weight_kg = $4, height_cm = $5, weekly_goal_km = $6,
                is_onboarded = true
          WHERE id = $7
        RETURNING id, display_name, gender, date_of_birth, weight_kg,
                  height_cm, weekly_goal_km, is_onboarded, created_at`,
        [displayName, gender, dateOfBirth, weightKg, heightCm, weeklyGoalKm, id],
      );
      row = updated.rows[0] as DbUserRow | undefined;
    }

    if (!row) {
      const inserted = await pool.query(
        `INSERT INTO users (display_name, gender, date_of_birth, weight_kg, height_cm, weekly_goal_km, is_onboarded)
         VALUES ($1, $2, $3, $4, $5, $6, true)
       RETURNING id, display_name, gender, date_of_birth, weight_kg, height_cm, weekly_goal_km, is_onboarded, created_at`,
        [displayName, gender, dateOfBirth, weightKg, heightCm, weeklyGoalKm],
      );
      row = inserted.rows[0] as DbUserRow;
    }

    const userId = row.id;

    // AC-11: exactly-once welcome bonus on the false -> true transition.
    if (!wasOnboarded) {
      await awardWelcomeBonusOnce(userId);
    }

    const balance = await fetchBalance(userId);
    // 200 when an existing row (e.g. a KAN-4-registered user) was updated;
    // 201 only for a genuinely new row.
    res.status(rowExisted ? 200 : 201).json({ ...toClientUser(row), balance });
  } catch (error) {
    res.status(500).json({ error: 'Failed to save onboarding data.' });
    console.error('POST /api/onboarding failed:', error);
  }
});
