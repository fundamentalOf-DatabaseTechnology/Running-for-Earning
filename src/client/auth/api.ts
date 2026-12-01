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

export interface LoginResult {
  ok: boolean;
  status: number;
  error: string | null;
  user: AuthUser | null;
}

export async function loginRequest(email: string, password: string): Promise<LoginResult> {
  const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return {
    ok: response.ok,
    status: response.status,
    error: response.ok ? null : ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? 'Login failed.',
    user: response.ok ? ((await response.json().catch(() => null)) as AuthUser | null) : null,
  };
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
