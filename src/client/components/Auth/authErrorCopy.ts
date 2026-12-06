import type { AuthErrorCode } from '../types';

/**
 * Fixed user-facing copy for auth errors. INVALID_CREDENTIALS always uses the
 * generic message (R1.8 enumeration safety) regardless of the server text.
 */
export const AUTH_ERROR_COPY: Partial<Record<AuthErrorCode, { title: string; body?: string }>> = {
  INVALID_CREDENTIALS: { title: 'Invalid email or password.' },
  EMAIL_TAKEN: { title: 'This email is already registered.', body: 'Sign in instead, or use a different email.' },
  NETWORK_ERROR: { title: "Can't reach the server.", body: 'Check your connection and try again.' },
  INTERNAL_ERROR: { title: 'Something went wrong on our side.', body: 'Please try again in a moment.' },
  MALFORMED_JSON: { title: 'Something went wrong on our side.', body: 'Please try again in a moment.' },
  VALIDATION_ERROR: { title: 'Please check the highlighted fields.' },
};
