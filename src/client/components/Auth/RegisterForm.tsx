import { useId, useState, type FormEvent } from 'react';
import { LIMITS } from '../constants';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { TextField } from '../shared/TextField';
import { hasErrors, validateRegister } from '../shared/validation';
import type { AuthError, FieldErrors, RegisterFormValues } from '../types';
import { AUTH_ERROR_COPY } from './authErrorCopy';
import { PasswordField } from './PasswordField';
import { PasswordPolicyChecklist } from './PasswordPolicyChecklist';

export interface RegisterFormProps {
  values: RegisterFormValues;
  onChange: (values: RegisterFormValues) => void;
  /** Called only after client validation passes. POST /api/auth/register with these values. */
  onSubmit: (values: RegisterFormValues) => void;
  submitting?: boolean;
  /**
   * Last error from POST /auth/register, or a client NETWORK_ERROR.
   * - EMAIL_TAKEN (409) → "This email is already registered." inline on the email field + "Sign in instead"
   * - VALIDATION_ERROR → `fields.email` / `fields.password` / `fields.display_name` inline
   * - NETWORK_ERROR / INTERNAL_ERROR / MALFORMED_JSON → retryable banner
   */
  error?: AuthError | null;
  /** "Sign in instead" link on EMAIL_TAKEN. */
  onSwitchToLogin?: () => void;
}

export function RegisterForm({ values, onChange, onSubmit, submitting = false, error, onSwitchToLogin }: RegisterFormProps) {
  const [localErrors, setLocalErrors] = useState<FieldErrors>({});
  const checklistId = useId();

  const serverFields: FieldErrors =
    error?.code === 'VALIDATION_ERROR'
      ? error.fields ?? {}
      : error?.code === 'EMAIL_TAKEN'
        ? { email: 'This email is already registered.' }
        : {};
  const fieldError = (k: keyof RegisterFormValues) => localErrors[k] ?? serverFields[k];

  const update = (k: keyof RegisterFormValues, v: string) => {
    if (localErrors[k]) setLocalErrors({ ...localErrors, [k]: undefined });
    onChange({ ...values, [k]: v });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const errs = validateRegister(values);
    setLocalErrors(errs);
    if (!hasErrors(errs)) onSubmit(values);
  };

  const bannerCopy =
    error && (error.code === 'NETWORK_ERROR' || error.code === 'INTERNAL_ERROR' || error.code === 'MALFORMED_JSON' || (error.code === 'VALIDATION_ERROR' && !error.fields))
      ? AUTH_ERROR_COPY[error.code]
      : undefined;

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4" aria-label="Create account">
      {bannerCopy ? (
        <Alert tone="error" title={bannerCopy.title}>
          {bannerCopy.body}
        </Alert>
      ) : null}
      {error?.code === 'EMAIL_TAKEN' ? (
        <Alert
          tone="warning"
          title="Email already registered"
          action={
            onSwitchToLogin ? (
              <Button variant="secondary" size="sm" onClick={onSwitchToLogin}>
                Sign in instead
              </Button>
            ) : undefined
          }
        >
          An account with this email already exists.
        </Alert>
      ) : null}

      <TextField
        label="Display name"
        autoComplete="nickname"
        placeholder="e.g. Alex Rivera"
        required
        maxLength={LIMITS.display_name_max}
        value={values.display_name}
        onChange={(e) => update('display_name', e.target.value)}
        error={fieldError('display_name')}
        disabled={submitting}
      />
      <TextField
        label="Email address"
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="runner@example.com"
        required
        value={values.email}
        onChange={(e) => update('email', e.target.value)}
        error={fieldError('email')}
        disabled={submitting}
      />
      <div>
        <PasswordField
          label="Password"
          autoComplete="new-password"
          placeholder="Create a password"
          required
          value={values.password}
          onChange={(e) => update('password', e.target.value)}
          error={fieldError('password')}
          describedBy={checklistId}
          disabled={submitting}
        />
        <PasswordPolicyChecklist id={checklistId} password={values.password} />
      </div>

      <Button type="submit" size="lg" fullWidth loading={submitting} loadingText="Creating account…">
        Create Account
      </Button>
    </form>
  );
}
