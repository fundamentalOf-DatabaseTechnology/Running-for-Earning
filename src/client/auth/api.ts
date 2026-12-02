/**
 * API client for US-01 authentication (KAN-4).
 * Sessions are server-side; the httpOnly cookie is managed by the browser.
 *
 * KAN-6 BUG FIX (rework 1): every fetch below sends `credentials: 'include'`.
 * Client and API run CROSS-ORIGIN in every dev setup (Vite :5173 vs API
 * :4000; Codespaces <name>-5173 vs <name>-4000 ...app.github.dev), and the
 * default `credentials: 'same-origin'` never attached the httpOnly session
 * cookie (rr_session) to cross-origin requests. That was latent while the
 * KAN-4/KAN-5 endpoints took the user id from the body/URL, but KAN-6's
 * GET /api/profile is session-guarded and returned 401 (em-dash balance
 * fallback, "Could not load your point history", missing email).
 *
 * SameSite=Lax stays correct: a cookie's "site" is the registrable domain,
 * ignoring ports, so localhost:5173 -> localhost:4000 and
 * <x>-5173.app.github.dev -> <x>-4000.app.github.dev are both SAME-SITE
 * (cross-origin) pairs — Lax permits those requests; `credentials:
 * 'include'` + the server's `cors({ origin: true, credentials: true })`
 * make the browser actually attach and accept them.
 */

const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

export interface AuthUser {
  id: number;
  display_name: string;
  email: string;
  is_onboarded: boolean;
}

export interface AuthResult {
  ok: boolean;
  status: number;
  error: string | null;
  /** Per-field server validation errors (registration 400s). */
  fieldErrors: Record<string, string> | null;
  user: AuthUser | null;
}

async function parseAuthResponse(response: Response): Promise<AuthResult> {
  const body = (await response.json().catch(() => null)) as
    | { error?: string; errors?: Record<string, string>; user?: AuthUser }
    | null;
  return {
    ok: response.ok,
    status: response.status,
    error: response.ok ? null : (body?.error ?? 'Authentication failed.'),
    fieldErrors: response.ok ? null : (body?.errors ?? null),
    user: response.ok ? (body?.user ?? null) : null,
  };
}

export async function loginRequest(email: string, password: string): Promise<AuthResult> {
  const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return parseAuthResponse(response);
}

/** KAN-4 scope expansion (AC-9): create the account and start a session. */
export async function registerRequest(email: string, password: string): Promise<AuthResult> {
  const response = await fetch(`${API_BASE_URL}/api/auth/register`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return parseAuthResponse(response);
}

export async function logoutRequest(): Promise<void> {
  await fetch(`${API_BASE_URL}/api/auth/logout`, { method: 'POST', credentials: 'include' });
}

/** Returns the authenticated user, or null when the session is invalid/expired. */
export async function fetchCurrentUser(): Promise<AuthUser | null> {
  const response = await fetch(`${API_BASE_URL}/api/auth/me`, { credentials: 'include' });
  if (!response.ok) return null;
  const data = (await response.json()) as { user: AuthUser };
  return data.user;
}
