/**
 * API client for the KAN-6 (US-03) session-guarded profile endpoint
 * (GET /api/profile). Sessions are server-side; the httpOnly cookie is
 * managed by the browser (same mechanism as auth/api.ts).
 */

const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

/** One immutable point-ledger row (server/ledger.ts). */
export interface LedgerEntry {
  id: number;
  delta: number;
  reason: string;
  /** ISO timestamp of the transaction. */
  created_at: string;
  /** ISO timestamp for earning entries (12-month rule); null otherwise. */
  expires_at: string | null;
}

/** D7: points expiring within 30 days (null when none). */
export interface ExpiringSoon {
  total: number;
  earliest_expires_at: string;
}

export interface ProfileApiUser {
  id: number;
  display_name: string;
  gender: string | null;
  date_of_birth: string | null;
  weight_kg: string | number | null;
  height_cm: string | number | null;
  weekly_goal_km: string | number | null;
  is_onboarded: boolean;
  /** AC-2: the email stored on the users row. */
  email: string | null;
  created_at: string;
}

export interface ProfileResponse {
  user: ProfileApiUser;
  /** AC-5: SUM(delta) over ALL ledger rows (incl. expiry adjustments, D1). */
  balance: number;
  ledger: LedgerEntry[];
  expiring_soon: ExpiringSoon | null;
}

/**
 * Fetch the session owner's profile, balance, full ledger history
 * (newest first, D6) and expiring-soon info from the API.
 * Throws when the API is unreachable or the session is invalid — callers
 * must render truthful empty states (EC-2), never fabricated numbers.
 *
 * KAN-6 BUG FIX (rework 1): `credentials: 'include'` — the client/API are
 * cross-origin in every dev setup (Vite :5173 vs API :4000, Codespaces
 * <name>-5173 vs <name>-4000 ...app.github.dev), so the default
 * `credentials: 'same-origin'` never attached the httpOnly rr_session
 * cookie and this (first session-guarded) endpoint answered 401. SameSite
 * =Lax still permits it: both pairs share a registrable domain
 * (localhost / app.github.dev), i.e. same-site, cross-origin.
 */
export async function fetchProfile(): Promise<ProfileResponse> {
  const response = await fetch(`${API_BASE_URL}/api/profile`, { credentials: 'include' });
  if (!response.ok) {
    throw new Error(`Failed to load profile (HTTP ${response.status}).`);
  }
  return (await response.json()) as ProfileResponse;
}

/** AC-9: format a ledger date as YYYY-MM-DD (dates only in the MVP UI). */
export function formatDatePart(iso: string): string {
  return iso.slice(0, 10);
}

/** AC-7: signed delta label, e.g. "+250 PTS" / "-500 PTS". */
export function formatSignedDelta(delta: number): string {
  return `${delta >= 0 ? '+' : ''}${delta.toLocaleString('en-US')} PTS`;
}
