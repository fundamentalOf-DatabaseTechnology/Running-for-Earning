import type { Queryable } from './db.js';

/** Columns of the public `user` object (never password_hash). */
export const USER_COLUMNS =
  'id, email, display_name, gender, date_of_birth, weight_kg, height_cm, weekly_goal_km, is_onboarded, is_admin, created_at';

export interface PublicUser {
  id: number;
  email: string;
  display_name: string;
  gender: string | null;
  date_of_birth: string | null;
  weight_kg: number | null;
  height_cm: number | null;
  weekly_goal_km: number | null;
  is_onboarded: boolean;
  /** Display hint only (R7.9); the server re-checks via requireAdmin. Set by SQL only. */
  is_admin: boolean;
  created_at: Date;
}

export async function findUserById(db: Queryable, id: number): Promise<PublicUser | null> {
  const r = await db.query<PublicUser>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}
