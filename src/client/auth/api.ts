/**
 * API client for US-01 authentication (KAN-4).
 * Sessions are server-side; the httpOnly cookie is managed by the browser.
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
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return parseAuthResponse(response);
}

/** KAN-4 scope expansion (AC-9): create the account and start a session. */
export async function registerRequest(email: string, password: string): Promise<AuthResult> {
  const response = await fetch(`${API_BASE_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return parseAuthResponse(response);
}

export async function logoutRequest(): Promise<void> {
  await fetch(`${API_BASE_URL}/api/auth/logout`, { method: 'POST' });
}

/** Returns the authenticated user, or null when the session is invalid/expired. */
export async function fetchCurrentUser(): Promise<AuthUser | null> {
  const response = await fetch(`${API_BASE_URL}/api/auth/me`);
  if (!response.ok) return null;
  const data = (await response.json()) as { user: AuthUser };
  return data.user;
}
