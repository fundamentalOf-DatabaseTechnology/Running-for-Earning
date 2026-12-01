import { FormEvent, useState } from 'react';
import { loginRequest } from './api';

/**
 * US-01 (KAN-4) login form, styled per project-docs/ui-mockups/kan4-login.html
 * (reuses the KAN-5 form language: screen-head, form-wrap, form-card, field,
 * error-banner, btn btn-primary).
 *
 * AC-3: empty email/password are rejected client-side before any request.
 * Malformed email (no "@"/invalid pattern) is also rejected client-side with
 * a distinct validation error (never confused with server auth errors).
 * AC-2/AC-4/AC-5: server errors render in the shared error banner.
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
  const [validation, setValidation] = useState<{ field: 'email' | 'password'; message: string } | null>(
    null,
  );
  const [serverError, setServerError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) {
      return; // double-click guard: never submit twice concurrently
    }
    setServerError(null);
    const clientMessage = validateLoginInput(email, password);
    if (clientMessage !== null) {
      setValidation({
        field: password === '' && clientMessage === 'Password is required.' ? 'password' : 'email',
        message: clientMessage,
      });
      return; // no authentication request is made (AC-3)
    }
    setValidation(null);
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

  const emailInvalid = validation?.field === 'email';
  const passwordInvalid = validation?.field === 'password';

  return (
    <section className="screen" aria-label="Login">
      <div className="login-wrap">
        <div className="screen-head">
          <span className="eyebrow">Runner sign-in</span>
          <h1>Welcome back</h1>
          <p className="sub">Log in to track runs, earn points, and claim your rewards.</p>
        </div>

        <div className="card form-card login-card">
          {serverError !== null && (
            <div className="error-banner" role="alert" data-testid="login-server-error">
              <p>{serverError}</p>
            </div>
          )}

          <form className="login-form" data-testid="login-form" onSubmit={handleSubmit} noValidate>
            <div className={emailInvalid ? 'field is-invalid' : 'field'}>
              <label htmlFor="login-email">Email</label>
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                placeholder="you@example.com"
                aria-invalid={emailInvalid}
              />
              {emailInvalid && validation !== null && (
                <p className="field-error" data-testid="login-validation-error" role="alert">
                  {validation.message}
                </p>
              )}
            </div>

            <div className={passwordInvalid ? 'field is-invalid' : 'field'}>
              <label htmlFor="login-password">Password</label>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                placeholder="Your password"
                aria-invalid={passwordInvalid}
              />
              {passwordInvalid && validation !== null && (
                <p className="field-error" data-testid="login-validation-error" role="alert">
                  {validation.message}
                </p>
              )}
            </div>

            <button type="submit" className="btn btn-primary login-submit" disabled={pending} data-testid="login-submit">
              {pending ? 'Logging in…' : 'Log in'}
            </button>
            <p className="login-footnote">Sessions stay active for 24 hours of use.</p>
          </form>
        </div>
      </div>
    </section>
  );
}
