import { useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { TextField } from '../shared/TextField';
import { hasErrors, validateLogin } from '../shared/validation';
import type { AuthError, FieldErrors, LoginFormValues } from '../types';
import { AUTH_ERROR_COPY } from './authErrorCopy';
import { LockoutBanner } from './LockoutBanner';
import { PasswordField } from './PasswordField';

export interface LoginFormProps {
  values: LoginFormValues;
  onChange: (values: LoginFormValues) => void;
  /** Called only after client validation passes. POST /api/auth/login with these values. */
  onSubmit: (values: LoginFormValues) => void;
  /** True while the request is in flight: disables the button (no double submit). */
  submitting?: boolean;
  /**
   * Last error from POST /auth/login, or a client NETWORK_ERROR.
   * - INVALID_CREDENTIALS → generic "Invalid email or password." (never says which was wrong)
   * - ACCOUNT_LOCKED (423) → lockout banner counting down `retry_after_seconds`; submit disabled
   * - VALIDATION_ERROR → `fields.email` / `fields.password` inline
   * - NETWORK_ERROR / INTERNAL_ERROR / MALFORMED_JSON → retryable banner
   */
  error?: AuthError | null;
  /** Called when the lockout countdown reaches 0 (typically: clear `error`). */
  onLockExpired?: () => void;
}

export function LoginForm({ values, onChange, onSubmit, submitting = false, error, onLockExpired }: LoginFormProps) {
  const [localErrors, setLocalErrors] = useState<FieldErrors>({});
  const [lockExpired, setLockExpired] = useState(false);
  // Each new error object restarts the countdown (remounts LockoutBanner).
  const [errorVersion, setErrorVersion] = useState(0);
  useEffect(() => {
    setLockExpired(false);
    setErrorVersion((v) => v + 1);
  }, [error]);

  const locked = error?.code === 'ACCOUNT_LOCKED' && !lockExpired;
  const serverFields = error?.code === 'VALIDATION_ERROR' ? error.fields ?? {} : {};
  const fieldError = (k: keyof LoginFormValues) => localErrors[k] ?? serverFields[k];

  const update = (k: keyof LoginFormValues, v: string) => {
    if (localErrors[k]) setLocalErrors({ ...localErrors, [k]: undefined });
    onChange({ ...values, [k]: v });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (submitting || locked) return;
    const errs = validateLogin(values);
    setLocalErrors(errs);
    if (!hasErrors(errs)) onSubmit(values);
  };

  const copy = error && error.code !== 'ACCOUNT_LOCKED' && !(error.code === 'VALIDATION_ERROR' && error.fields) ? AUTH_ERROR_COPY[error.code] : undefined;

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4" aria-label="Sign in">
      {locked ? (
        <LockoutBanner
          key={errorVersion}
          retrySeconds={error?.retry_after_seconds ?? 900}
          onExpire={() => {
            setLockExpired(true);
            onLockExpired?.();
          }}
        />
      ) : null}
      {copy ? (
        <Alert tone="error" title={copy.title}>
          {copy.body}
        </Alert>
      ) : null}

      <TextField
        label="Email address"
        type="email"
        inputMode="email"
        autoComplete="username"
        placeholder="runner@example.com"
        required
        value={values.email}
        onChange={(e) => update('email', e.target.value)}
        error={fieldError('email')}
        disabled={submitting}
      />
      <PasswordField
        label="Password"
        autoComplete="current-password"
        placeholder="Enter your password"
        required
        value={values.password}
        onChange={(e) => update('password', e.target.value)}
        error={fieldError('password')}
        disabled={submitting}
      />

      <Button type="submit" size="lg" fullWidth loading={submitting} loadingText="Signing in…" disabled={locked}>
        {locked ? 'Temporarily locked' : 'Sign In'}
      </Button>
    </form>
  );
}
