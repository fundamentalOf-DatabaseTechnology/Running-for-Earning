import { FormEvent, useEffect, useState } from 'react';
import { loginRequest, registerRequest } from './api';

/**
 * US-01 (KAN-4) login + registration — split-screen auth per
 * project-docs/running_rewards_web_application_mvp.html (VIEW 1).
 * Left: dark brand hero (desktop only). Right: white auth card with the
 * Sign In / Create Account switcher (AC-7).
 *
 * Login behavior (AC-1..AC-6): generic error banner, FR-1.2 lockout banner
 * with live countdown, masked-by-default password, double-submit guard.
 * Registration (AC-8..AC-10): FR-1.2 password policy enforced live
 * (checklist chips + submit blocked until satisfied); duplicate emails
 * (409) render as an inline email-field error, never the generic banner.
 * The doc's demo helpers are mockup-only and intentionally NOT rendered.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Documented FR-1.2 lockout window, used for the client-side countdown. */
const LOCKOUT_SECONDS = 15 * 60;
/** Documented FR-1.2 consecutive-failure threshold. */
const MAX_FAILED_ATTEMPTS = 5;
/** FR-1.2 password policy message (mirrors the server's register 400). */
export const PASSWORD_POLICY_MESSAGE =
  'Password must have 8+ characters, 1 uppercase letter, and 1 number.';
export const DUPLICATE_EMAIL_MESSAGE = 'An account with this email already exists';

/** FR-1.2 password policy: >=8 chars, >=1 uppercase, >=1 digit. */
export function isPasswordPolicyCompliant(password: string): boolean {
  return password.length >= 8 && /[A-Z]/.test(password) && /[0-9]/.test(password);
}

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

/** Per-field registration validation (AC-8). Returns null when all pass. */
export function validateRegistrationInput(
  email: string,
  password: string,
): { email?: string; password?: string } | null {
  const errors: { email?: string; password?: string } = {};
  if (email.trim() === '') {
    errors.email = 'Email is required.';
  } else if (!EMAIL_PATTERN.test(email.trim())) {
    errors.email = 'Enter a valid email address.';
  }
  if (password === '') {
    errors.password = 'Password is required.';
  } else if (!isPasswordPolicyCompliant(password)) {
    errors.password = PASSWORD_POLICY_MESSAGE;
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

function formatCountdown(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface PasswordRule {
  label: string;
  met: boolean;
}

function passwordRules(password: string): PasswordRule[] {
  return [
    { label: '8+ chars', met: password.length >= 8 },
    { label: '1 uppercase', met: /[A-Z]/.test(password) },
    { label: '1 number', met: /[0-9]/.test(password) },
  ];
}

type AuthMode = 'login' | 'register';

const MODE_COPY: Record<AuthMode, { heading: string; sub: string; submit: string }> = {
  login: {
    heading: 'Welcome back, runner',
    sub: 'Sign in with your email and password to access your rewards.',
    submit: 'Sign In & Open Dashboard',
  },
  register: {
    heading: 'Create your runner account',
    sub: 'Register now to start earning points and complete your guided setup.',
    submit: 'Create Account & Start Onboarding',
  },
};

interface LoginFormProps {
  onSuccess: (user: { id: number; is_onboarded: boolean }) => void;
}

export default function LoginForm({ onSuccess }: LoginFormProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [validation, setValidation] = useState<{ field: 'email' | 'password'; message: string } | null>(
    null,
  );
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverFieldErrors, setServerFieldErrors] = useState<Record<string, string> | null>(null);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutSeconds, setLockoutSeconds] = useState<number | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);

  // Live mm:ss countdown for the FR-1.2 lockout banner. The API currently
  // returns only a 423 status; the countdown derives from the documented
  // fixed 15-minute lockout until the API exposes a retry-after timestamp.
  useEffect(() => {
    if (lockoutSeconds === null) {
      return;
    }
    if (lockoutSeconds <= 0) {
      setLockoutSeconds(null);
      return;
    }
    const timer = setTimeout(() => {
      setLockoutSeconds((current) => (current === null ? null : current - 1));
    }, 1000);
    return () => clearTimeout(timer);
  }, [lockoutSeconds]);

  const lockoutActive = lockoutSeconds !== null;
  const copy = MODE_COPY[mode];

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setValidation(null);
    setServerError(null);
    setServerFieldErrors(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || lockoutActive) {
      return; // double-submit guard + locked accounts cannot retry
    }
    setServerError(null);
    setServerFieldErrors(null);

    if (mode === 'login') {
      const clientMessage = validateLoginInput(email, password);
      if (clientMessage !== null) {
        setValidation({
          field: password === '' && clientMessage === 'Password is required.' ? 'password' : 'email',
          message: clientMessage,
        });
        return; // no authentication request is made (AC-3)
      }
      setValidation(null);
    } else {
      // AC-8: registration validates client-side first, FR-1.2 included.
      const clientErrors = validateRegistrationInput(email, password);
      if (clientErrors !== null) {
        setValidation(
          clientErrors.email !== undefined
            ? { field: 'email', message: clientErrors.email }
            : { field: 'password', message: clientErrors.password ?? PASSWORD_POLICY_MESSAGE },
        );
        return; // no request is made until every rule passes
      }
      setValidation(null);
    }

    setPending(true);
    try {
      const result =
        mode === 'login'
          ? await loginRequest(email.trim(), password)
          : await registerRequest(email.trim(), password);

      if (result.ok && result.user !== null) {
        onSuccess(result.user);
        return;
      }

      if (result.status === 423) {
        setLockoutSeconds(LOCKOUT_SECONDS);
        return;
      }

      if (mode === 'register') {
        // AC-10: duplicate email (409) and 400s render inline, never in the
        // generic login banner.
        const inlineErrors: Record<string, string> = { ...(result.fieldErrors ?? {}) };
        if (result.status === 409) {
          inlineErrors.email = result.error ?? DUPLICATE_EMAIL_MESSAGE;
        }
        setServerFieldErrors(Object.keys(inlineErrors).length > 0 ? inlineErrors : null);
        if (Object.keys(inlineErrors).length === 0) {
          setServerError(result.error ?? 'Registration failed.');
        }
      } else {
        setFailedAttempts((count) => Math.min(count + 1, MAX_FAILED_ATTEMPTS));
        setServerError(result.error ?? 'Login failed.');
      }
    } catch {
      if (mode === 'register') {
        setServerError('Registration failed.');
      } else {
        setFailedAttempts((count) => Math.min(count + 1, MAX_FAILED_ATTEMPTS));
        setServerError('Login failed.');
      }
    } finally {
      setPending(false);
    }
  };

  const emailInvalid = validation?.field === 'email' || serverFieldErrors?.email !== undefined;
  const passwordInvalid = validation?.field === 'password' || serverFieldErrors?.password !== undefined;
  const rules = passwordRules(password);

  return (
    <div className="auth-view" data-testid="auth-view">
      {/* Left hero panel — hidden below 1024px (doc: lg:block) */}
      <aside className="auth-hero" data-testid="auth-hero">
        <div className="auth-hero-brand">
          <div className="auth-hero-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <div>
            <span className="auth-hero-name">Running &amp; Earning</span>
            <span className="auth-hero-badge">MVP v1.0</span>
          </div>
        </div>

        <div className="auth-hero-copy">
          <div className="auth-hero-pill">
            <span className="dot" aria-hidden="true" />
            <span>Every Kilometer Earns Real Gear</span>
          </div>
          <h1>Turn your daily miles into tangible rewards.</h1>
          <p className="auth-hero-body">
            Sync runs seamlessly, monitor your real-time running point ledger, and redeem
            points atomically for performance running socks, hydration flasks, and race
            passes.
          </p>
          <div className="auth-hero-pills">
            <div className="auth-stat">
              <p className="value is-volt">+20 PTS</p>
              <p className="caption">Per Kilometer</p>
            </div>
            <div className="auth-stat">
              <p className="value is-white">12 Mos</p>
              <p className="caption">Point Validity</p>
            </div>
            <div className="auth-stat">
              <p className="value is-indigo">Instant</p>
              <p className="caption">Digital Vouchers</p>
            </div>
          </div>
        </div>

        <div className="auth-hero-footer">
          <span>BRD v1.0 Compliant Web Application</span>
          <span className="mono">JWT + Atomic Ledger</span>
        </div>
      </aside>

      {/* Right auth panel */}
      <main className="auth-panel">
        <div className="auth-card">
          <div>
            <div className="auth-tabs">
              <button
                type="button"
                className={mode === 'login' ? 'auth-tab is-active' : 'auth-tab'}
                onClick={() => switchMode('login')}
                data-testid="auth-tab-signin"
              >
                Sign In
              </button>
              {/* KAN-4 scope expansion: registration is now functional (AC-7). */}
              <button
                type="button"
                className={mode === 'register' ? 'auth-tab is-active' : 'auth-tab'}
                onClick={() => switchMode('register')}
                data-testid="auth-tab-register"
              >
                Create Account
              </button>
            </div>
            <h2 className="auth-heading">{copy.heading}</h2>
            <p className="auth-subheading">{copy.sub}</p>
          </div>

          {lockoutActive && (
            <div className="auth-lockout" role="alert" data-testid="lockout-banner">
              <div className="auth-lockout-row">
                <svg className="auth-lockout-icon" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
                  />
                </svg>
                <div>
                  <p className="auth-lockout-title">Account Temporarily Locked (FR-1.2)</p>
                  <p className="auth-lockout-body">
                    5 consecutive failed login attempts detected. Please wait{' '}
                    <span className="auth-lockout-countdown" data-testid="lockout-countdown">
                      {formatCountdown(lockoutSeconds)}
                    </span>{' '}
                    before retrying.
                  </p>
                </div>
              </div>
            </div>
          )}

          {serverError !== null && !lockoutActive && (
            <div className="auth-error" role="alert" data-testid="login-server-error">
              {serverError}
            </div>
          )}

          <form className="login-form" data-testid="login-form" onSubmit={handleSubmit} noValidate>
            <div className={emailInvalid ? 'auth-field is-invalid' : 'auth-field'}>
              <label htmlFor="login-email" className="auth-label">
                Email Address
              </label>
              <input
                id="login-email"
                className="auth-input"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                placeholder="runner@example.com"
                aria-invalid={emailInvalid}
              />
              {validation?.field === 'email' && (
                <p className="field-error" data-testid="login-validation-error" role="alert">
                  {validation.message}
                </p>
              )}
              {serverFieldErrors?.email !== undefined && (
                <p className="field-error" data-testid="register-error" role="alert">
                  {serverFieldErrors.email}
                </p>
              )}
            </div>

            <div className={passwordInvalid ? 'auth-field is-invalid' : 'auth-field'}>
              <div className="auth-label-row">
                <label htmlFor="login-password" className="auth-label">
                  Password
                </label>
                {failedAttempts > 0 && (
                  <span className="auth-attempts-pill" data-testid="failed-attempts-pill">
                    Failed Attempts: {failedAttempts}/{MAX_FAILED_ATTEMPTS}
                  </span>
                )}
              </div>
              <div className="auth-input-wrap">
                <input
                  id="login-password"
                  className="auth-input has-trailing"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  placeholder="Enter your password"
                  aria-invalid={passwordInvalid}
                />
                <button
                  type="button"
                  className="auth-eye"
                  aria-label="Toggle password visibility"
                  aria-pressed={showPassword}
                  data-testid="toggle-password-visibility"
                  onClick={() => setShowPassword((visible) => !visible)}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                    />
                  </svg>
                </button>
              </div>
              {validation?.field === 'password' && (
                <p className="field-error" data-testid="login-validation-error" role="alert">
                  {validation.message}
                </p>
              )}
              {serverFieldErrors?.password !== undefined && (
                <p className="field-error" data-testid="register-error" role="alert">
                  {serverFieldErrors.password}
                </p>
              )}

              {/* FR-1.2 live checklist — enforced for registration (AC-8);
                  informational on login. Server-side registration validates
                  the same policy. */}
              <div className="auth-rules" data-testid="password-rules">
                <p className="auth-rules-title">Password Security Rules (FR-1.2)</p>
                <ul className="auth-rules-list">
                  {rules.map((rule) => (
                    <li
                      key={rule.label}
                      className={rule.met ? 'auth-rule is-met' : 'auth-rule'}
                      data-met={rule.met}
                    >
                      <span className="chip" aria-hidden="true">
                        {rule.met ? '✓' : '•'}
                      </span>
                      <span>{rule.label}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <button
              type="submit"
              className="auth-submit"
              disabled={pending || lockoutActive}
              data-testid="login-submit"
            >
              {pending ? (mode === 'login' ? 'Signing in…' : 'Creating account…') : copy.submit}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
