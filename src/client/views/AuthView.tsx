import { useState } from 'react';
import {
  AuthScreen,
  LoginForm,
  RegisterForm,
  SessionExpiredNotice,
  type AuthError,
  type AuthTab,
  type LoginFormValues,
  type RegisterFormValues,
} from '../components';
import { api, toApiError } from '../api';
import type { Session } from '../App';

interface AuthViewProps {
  sessionExpired: boolean;
  onDismissExpired: () => void;
  onAuthenticated: (session: Session) => void;
}

export function AuthView({ sessionExpired, onDismissExpired, onAuthenticated }: AuthViewProps) {
  const [tab, setTab] = useState<AuthTab>('login');
  const [login, setLogin] = useState<LoginFormValues>({ email: '', password: '' });
  const [register, setRegister] = useState<RegisterFormValues>({ email: '', password: '', display_name: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AuthError | null>(null);

  const switchTab = (next: AuthTab) => {
    setTab(next);
    setError(null);
  };

  const submitLogin = async (values: LoginFormValues) => {
    setSubmitting(true);
    setError(null);
    try {
      // authOptional: a 401 here is INVALID_CREDENTIALS, not an expired session.
      const { data } = await api<Session>('/api/auth/login', { method: 'POST', body: values, authOptional: true });
      onAuthenticated(data);
    } catch (err) {
      // toApiError returns a NEW object every time, so each 423 restarts the lockout countdown.
      setError(toApiError<AuthError>(err));
      setLogin((v) => ({ ...v, password: '' }));
    } finally {
      setSubmitting(false);
    }
  };

  const submitRegister = async (values: RegisterFormValues) => {
    setSubmitting(true);
    setError(null);
    try {
      const { data } = await api<Session>('/api/auth/register', {
        method: 'POST',
        body: { email: values.email.trim(), password: values.password, display_name: values.display_name.trim() },
        authOptional: true,
      });
      onAuthenticated(data);
    } catch (err) {
      setError(toApiError<AuthError>(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthScreen
      tab={tab}
      onTabChange={switchTab}
      notice={sessionExpired ? <SessionExpiredNotice onDismiss={onDismissExpired} /> : undefined}
    >
      {tab === 'login' ? (
        <LoginForm
          values={login}
          onChange={setLogin}
          onSubmit={(v) => void submitLogin(v)}
          submitting={submitting}
          error={error}
          onLockExpired={() => setError(null)}
        />
      ) : (
        <RegisterForm
          values={register}
          onChange={setRegister}
          onSubmit={(v) => void submitRegister(v)}
          submitting={submitting}
          error={error}
          onSwitchToLogin={() => {
            setLogin({ email: register.email, password: '' });
            switchTab('login');
          }}
        />
      )}
    </AuthScreen>
  );
}
