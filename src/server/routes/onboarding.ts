import { Router } from 'express';
import { getPool } from '../db';
import {
  asOptionalNumeric,
  asTrimmedString,
  formatDateOnly,
  isValidPastDate,
} from '../validation';

export const onboardingRouter = Router();

/**
 * FR-2.5 / AC-10: completing onboarding upserts the user row and sets
 * `is_onboarded = true`. The API has no permission gating whatsoever:
 * whether the frontend reports permissions as granted, denied or
 * "Not now" (AC-8/AC-9/EC-4) is irrelevant here — onboarding always
 * completes. Any extra permission-related fields in the payload are
 * ignored.
 */
onboardingRouter.post('/', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;

  // Mandatory fields (AC-5/AC-7). gender is optional server-side because
  // "Prefer not to say" is an allowed answer; the UI still requires a choice.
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
    res.status(400).json({
      error: 'weightKg, heightCm and weeklyGoalKm must be numbers when provided.',
    });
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
    if (id !== null) {
      // Upsert: resuming user completes onboarding on the existing row.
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
      if (updated.rows.length > 0) {
        res.status(200).json(toClientUser(updated.rows[0]));
        return;
      }
    }

    const inserted = await pool.query(
      `INSERT INTO users (display_name, gender, date_of_birth, weight_kg,
                          height_cm, weekly_goal_km, is_onboarded)
       VALUES ($1, $2, $3, $4, $5, $6, true)
       RETURNING id, display_name, gender, date_of_birth, weight_kg,
                 height_cm, weekly_goal_km, is_onboarded, created_at`,
      [displayName, gender, dateOfBirth, weightKg, heightCm, weeklyGoalKm],
    );
    res.status(201).json(toClientUser(inserted.rows[0]));
  } catch (error) {
    res.status(500).json({ error: 'Failed to save onboarding data.' });
    console.error('POST /api/onboarding failed:', error);
  }
});

export interface DbUserRow {
  id: number;
  display_name: string;
  gender: string | null;
  date_of_birth: Date;
  weight_kg: string | null;
  height_cm: string | null;
  weekly_goal_km: string | null;
  is_onboarded: boolean;
  created_at: Date | string;
}

/** Serialize a row for the frontend (date_of_birth as YYYY-MM-DD). */
export function toClientUser(row: DbUserRow) {
  return {
    id: row.id,
    display_name: row.display_name,
    gender: row.gender,
    date_of_birth:
      row.date_of_birth instanceof Date ? formatDateOnly(row.date_of_birth) : row.date_of_birth,
    weight_kg: row.weight_kg,
    height_cm: row.height_cm,
    weekly_goal_km: row.weekly_goal_km,
    is_onboarded: row.is_onboarded,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}
