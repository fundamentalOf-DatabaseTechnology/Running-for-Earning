import { FormEvent, useState } from 'react';
import { loginRequest } from './api';

/**
 * US-01 (KAN-4) login form.
 *
 * AC-3: empty email/password are rejected client-side before any request.
 * Malformed email (no "@"/invalid pattern) is also rejected client-side with
 * a distinct validation error (never confused with server auth errors).
 * AC-2/AC-4/AC-5: server errors render as a single message area.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateLoginInput(email: string, password: string): string | null {
  if (email.trim() === '') {
    return 'Email is required.';
  }
  if (!EMAIL_PATTERN.test(email.trim())) {
    return 'Enter a valid email address.';
  }
  if (password === '') {
    return 'Password is required.';
  }
  return null;
}

interface LoginFormProps {
  onSuccess: (user: { id: number; is_onboarded: boolean }) => void;
}

export default function LoginForm({ onSuccess }: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) {
      return; // double-click guard: never submit twice concurrently
    }
    setServerError(null);
    const clientError = validateLoginInput(email, password);
    if (clientError !== null) {
      setValidationError(clientError);
      return; // no authentication request is made (AC-3)
    }
    setValidationError(null);
    setPending(true);
    try {
      const result = await loginRequest(email.trim(), password);
      if (result.ok && result.user !== null) {
        onSuccess(result.user);
        return;
      }
      setServerError(result.error ?? 'Login failed.');
    } catch {
      setServerError('Login failed.');
    } finally {
      setPending(false);
    }
  };

  return (
    <form className="login-form" data-testid="login-form" onSubmit={handleSubmit} noValidate>
      <h1 className="login-title">Log in</h1>
      <div className="login-field">
        <label htmlFor="login-email">Email</label>
        <input
          id="login-email"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="email"
          placeholder="you@example.com"
        />
      </div>
      <div className="login-field">
        <label htmlFor="login-password">Password</label>
        <input
          id="login-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          placeholder="Your password"
        />
      </div>
      {validationError !== null && (
        <p className="login-error" data-testid="login-validation-error" role="alert">
          {validationError}
        </p>
      )}
      {serverError !== null && (
        <p className="login-error" data-testid="login-server-error" role="alert">
          {serverError}
        </p>
      )}
      <button type="submit" className="login-submit" disabled={pending} data-testid="login-submit">
        {pending ? 'Logging in…' : 'Log in'}
      </button>
    </form>
  );
}
