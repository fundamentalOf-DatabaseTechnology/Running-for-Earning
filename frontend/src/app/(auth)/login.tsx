import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { AuthShell, Field, FooterLink, FormBanner, PrimaryButton } from '@/components/AuthShell';
import { useI18n } from '@/i18n';
import { ROLE_HOME, useAuth } from '@/lib/auth';
import { isValidEmail } from '@/lib/validation';
import { postJson, type AuthResponse } from '@/services/api';

type Errors = { email?: string; password?: string };

export default function LoginScreen() {
  const { signIn } = useAuth();
  const { t } = useI18n();
  const params = useLocalSearchParams<{ registered?: string }>();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const justRegistered = params.registered === '1';

  const validate = (): boolean => {
    const next: Errors = {};

    if (!email.trim()) {
      next.email = t('auth.emailRequired');
    } else if (!isValidEmail(email)) {
      next.email = t('auth.emailInvalid');
    }

    if (!password) {
      next.password = t('auth.passwordRequired');
    }

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async () => {
    if (isSubmitting || !validate()) {
      return;
    }

    setFormError(null);
    setIsSubmitting(true);

    try {
      const data = await postJson<AuthResponse>('/api/auth/login', {
        email: email.trim(),
        password,
      });

      const role = data.user?.role ?? data.role;

      if (!role || !ROLE_HOME[role]) {
        throw new Error(t('auth.loginFailed'));
      }

      await signIn(data.token, data.user);
      router.replace(ROLE_HOME[role]);
    } catch (err) {
      setFormError(err instanceof Error && err.message ? err.message : t('auth.loginFailed'));
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell title={t('auth.welcomeBack')} subtitle={t('auth.signInSubtitle')}>
      {justRegistered ? <FormBanner type="success" message={t('auth.accountCreated')} /> : null}
      {formError ? <FormBanner type="error" message={formError} /> : null}

      <Field
        label={t('auth.email')}
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          if (errors.email) setErrors((current) => ({ ...current, email: undefined }));
        }}
        placeholder={t('auth.emailPlaceholder')}
        error={errors.email}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        returnKeyType="next"
        editable={!isSubmitting}
      />

      <Field
        label={t('auth.password')}
        value={password}
        onChangeText={(value) => {
          setPassword(value);
          if (errors.password) setErrors((current) => ({ ...current, password: undefined }));
        }}
        placeholder="••••••••"
        error={errors.password}
        secure
        secureVisible={showPassword}
        onToggleSecure={() => setShowPassword((current) => !current)}
        autoCapitalize="none"
        autoComplete="current-password"
        editable={!isSubmitting}
        returnKeyType="go"
        onSubmitEditing={handleSubmit}
      />

      <PrimaryButton
        label={t('auth.signIn')}
        busyLabel={t('auth.signingIn')}
        isBusy={isSubmitting}
        onPress={handleSubmit}
      />

      <FooterLink
        prompt={t('auth.newHere')}
        action={t('auth.createOne')}
        onPress={() => router.push('/(auth)/register')}
      />
    </AuthShell>
  );
}
