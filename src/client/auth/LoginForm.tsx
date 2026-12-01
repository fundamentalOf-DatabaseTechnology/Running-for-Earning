import { FormEvent, useEffect, useState } from 'react';
import { loginRequest } from './api';

/**
 * US-01 (KAN-4) login — split-screen auth per
 * project-docs/running_rewards_web_application_mvp.html (VIEW 1).
 * Left: dark brand hero (desktop only). Right: white auth card.
 *
 * Behavior preserved from the first implementation:
 * - AC-3: empty email/password rejected client-side before any request.
 * - Malformed email rejected client-side with a distinct message.
 * - AC-2/AC-4: generic server error message in the rose error banner.
 * - AC-5: 423 renders the FR-1.2 lockout banner with a live mm:ss countdown
 *   (client-side, derived from the documented fixed 15-minute lockout — the
 *   API does not return a retry-after timestamp; no server changes made).
 * - Masked password by default; eye toggle is additive.
 * - Double-submit guard.
 * The doc's demo helpers (Simulate Failed Login, One-Click BRD Demo Logins,
 * Unlock Account QA Reset) are mockup-only and intentionally NOT rendered.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Documented FR-1.2 lockout window, used for the client-side countdown. */
const LOCKOUT_SECONDS = 15 * 60;
/** Documented FR-1.2 consecutive-failure threshold. */
const MAX_FAILED_ATTEMPTS = 5;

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

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || lockoutActive) {
      return; // double-click guard + locked accounts cannot retry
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
      if (result.status === 423) {
        setLockoutSeconds(LOCKOUT_SECONDS);
      } else {
        setFailedAttempts((count) => Math.min(count + 1, MAX_FAILED_ATTEMPTS));
        setServerError(result.error ?? 'Login failed.');
      }
    } catch {
      setFailedAttempts((count) => Math.min(count + 1, MAX_FAILED_ATTEMPTS));
      setServerError('Login failed.');
    } finally {
      setPending(false);
    }
  };

  const emailInvalid = validation?.field === 'email';
  const passwordInvalid = validation?.field === 'password';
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
            <span className="auth-hero-name">StrideRewards</span>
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
              <button type="button" className="auth-tab is-active" data-testid="auth-tab-signin">
                Sign In
              </button>
              {/* Registration is out of scope for KAN-4 (coordinator decision 1). */}
              <button
                type="button"
                className="auth-tab"
                disabled
                title="Coming soon"
                aria-label="Create Account (coming soon)"
                data-testid="auth-tab-register"
              >
                Create Account
              </button>
            </div>
            <h2 className="auth-heading">Welcome back, runner</h2>
            <p className="auth-subheading">
              Sign in with your email and password to access your rewards.
            </p>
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
              {emailInvalid && validation !== null && (
                <p className="field-error" data-testid="login-validation-error" role="alert">
                  {validation.message}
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
                  autoComplete="current-password"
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
              {passwordInvalid && validation !== null && (
                <p className="field-error" data-testid="login-validation-error" role="alert">
                  {validation.message}
                </p>
              )}

              {/* FR-1.2 live checklist — informational on login; enforcement
                  belongs to the future registration story. */}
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
              {pending ? 'Signing in…' : 'Sign In & Open Dashboard'}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
