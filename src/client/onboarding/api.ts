/**
 * API client for the onboarding backend (server/, Express + PostgreSQL).
 * The DB row is the source of truth for onboarding state; localStorage
 * only caches the session gate.
 *
 * KAN-6 BUG FIX (rework 1): `credentials: 'include'` on every fetch — the
 * client/API are cross-origin in every dev setup (see auth/api.ts for the
 * full SameSite=Lax reasoning), so the default 'same-origin' never sent
 * the session cookie.
 */

const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

/** Shape of the user record returned by the API (see src/server/schema.sql). */
export interface ApiUser {
  id: number;
  display_name: string;
  gender: string | null;
  date_of_birth: string | null; // YYYY-MM-DD; null for registered-but-not-onboarded users (KAN-4 AC-9)
  weight_kg: string | number | null;
  height_cm: string | number | null;
  weekly_goal_km: string | number | null;
  is_onboarded: boolean;
  /** AC-12: computed point balance (SUM of point_ledger deltas). */
  balance?: number;
  created_at: string;
}

export interface OnboardingPayload {
  id?: number;
  displayName: string;
  gender?: string;
  dateOfBirth: string;
  weightKg?: string;
  heightCm?: string;
  weeklyGoalKm?: string;
}

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** EC-1: read the authoritative onboarding state from the DB. */
export async function fetchUser(id: number): Promise<ApiUser> {
  const response = await fetch(`${API_BASE_URL}/api/users/${id}`, { credentials: 'include' });
  if (!response.ok) {
    throw new Error(`Failed to load user ${id} (HTTP ${response.status}).`);
  }
  return (await parseJson(response)) as ApiUser;
}

/** AC-10: completing onboarding upserts the row with is_onboarded = true. */
export async function submitOnboarding(payload: OnboardingPayload): Promise<ApiUser> {
  const body: Record<string, unknown> = {
    displayName: payload.displayName,
    dateOfBirth: payload.dateOfBirth,
  };
  if (payload.id !== undefined) {
    body.id = payload.id;
  }
  if (payload.gender !== '') {
    body.gender = payload.gender;
  }
  if (payload.weightKg !== '') {
    body.weightKg = payload.weightKg;
  }
  if (payload.heightCm !== '') {
    body.heightCm = payload.heightCm;
  }
  if (payload.weeklyGoalKm !== '') {
    body.weeklyGoalKm = payload.weeklyGoalKm;
  }

  const response = await fetch(`${API_BASE_URL}/api/onboarding`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Failed to save onboarding data (HTTP ${response.status}).`);
  }
  return (await parseJson(response)) as ApiUser;
}

/** Map an API user record to the frontend profile model. */
export function profileFromUser(user: ApiUser) {
  return {
    displayName: user.display_name ?? '',
    gender: user.gender ?? '',
    dateOfBirth: user.date_of_birth ?? '',
    weight: user.weight_kg === null ? '' : String(user.weight_kg),
    height: user.height_cm === null ? '' : String(user.height_cm),
    weeklyRunningGoal: user.weekly_goal_km === null ? '' : String(user.weekly_goal_km),
  };
}
