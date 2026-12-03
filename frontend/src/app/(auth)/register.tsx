import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AuthShell, Field, FooterLink, FormBanner, PrimaryButton } from '@/components/AuthShell';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import {
  getPasswordChecks,
  getPasswordStrength,
  isValidEmail,
  PASSWORD_MIN_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@/lib/validation';
import { postJson, type AuthResponse, type Role } from '@/services/api';

const ROLES: Role[] = ['runner', 'admin', 'third_party'];
const ROLE_ICONS: Record<Role, 'walk-outline' | 'shield-outline' | 'storefront-outline'> = {
  runner: 'walk-outline',
  admin: 'shield-outline',
  third_party: 'storefront-outline',
};

type Errors = { username?: string; email?: string; password?: string };

export default function RegisterScreen() {
  const { t } = useI18n();
  const { colors } = useTheme();

  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('runner');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const checks = getPasswordChecks(password);
  const strength = getPasswordStrength(password);
  const strengthColors = [colors.border, colors.danger, '#d99a2b', '#2e9e5b'];
  const strengthLabels = ['', 'auth.strengthWeak', 'auth.strengthFair', 'auth.strengthStrong'];

  const validate = (): boolean => {
    const next: Errors = {};

    if (!username.trim()) {
      next.username = t('auth.usernameRequired');
    } else if (username.trim().length < USERNAME_MIN_LENGTH) {
      next.username = t('auth.usernameTooShort');
    }

    if (!email.trim()) {
      next.email = t('auth.emailRequired');
    } else if (!isValidEmail(email)) {
      next.email = t('auth.emailInvalid');
    }

    if (!password) {
      next.password = t('auth.passwordRequired');
    } else if (password.length < PASSWORD_MIN_LENGTH) {
      next.password = t('auth.passwordTooShort');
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
      await postJson<AuthResponse>('/api/auth/register', {
        username: username.trim(),
        email: email.trim(),
        password,
        role,
      });

      router.replace('/(auth)/login?registered=1');
    } catch (err) {
      setFormError(err instanceof Error && err.message ? err.message : t('auth.registerFailed'));
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell title={t('auth.createTitle')} subtitle={t('auth.createSubtitle')}>
      {formError ? <FormBanner type="error" message={formError} /> : null}

      <Field
        label={t('auth.username')}
        value={username}
        onChangeText={(value) => {
          setUsername(value);
          if (errors.username) setErrors((current) => ({ ...current, username: undefined }));
        }}
        placeholder={t('auth.usernamePlaceholder')}
        error={errors.username}
        autoCapitalize="words"
        autoComplete="name"
        returnKeyType="next"
        editable={!isSubmitting}
      />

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
        placeholder={t('auth.passwordPlaceholder')}
        error={errors.password}
        secure
        secureVisible={showPassword}
        onToggleSecure={() => setShowPassword((current) => !current)}
        autoCapitalize="none"
        autoComplete="new-password"
        editable={!isSubmitting}
        returnKeyType="done"
      />

      {password ? (
        <View style={styles.strengthBlock}>
          <View style={styles.strengthRow}>
            {[1, 2, 3].map((step) => (
              <View
                key={step}
                style={[
                  styles.strengthBar,
                  { backgroundColor: strength >= step ? strengthColors[strength] : colors.border },
                ]}
              />
            ))}
            <Text style={[styles.strengthLabel, { color: strengthColors[strength] }]}>
              {t(strengthLabels[strength])}
            </Text>
          </View>

          <Rule met={checks.length} label={t('auth.ruleLength')} colors={colors} />
          <Rule met={checks.number} label={t('auth.ruleNumber')} colors={colors} />
          <Rule met={checks.mixedCase} label={t('auth.ruleCase')} colors={colors} />
        </View>
      ) : null}

      <Text style={[styles.sectionLabel, { color: colors.muted }]}>{t('auth.role')}</Text>
      <View style={styles.roleRow}>
        {ROLES.map((option) => {
          const selected = role === option;

          return (
            <Pressable
              key={option}
              style={({ pressed }) => [
                styles.roleCard,
                {
                  borderColor: selected ? colors.accent : colors.border,
                  backgroundColor: selected ? colors.accentSoft : colors.cardMuted,
                },
                pressed && styles.pressed,
              ]}
              onPress={() => setRole(option)}
              disabled={isSubmitting}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
            >
              <Ionicons
                name={ROLE_ICONS[option]}
                size={18}
                color={selected ? colors.accent : colors.muted}
              />
              <Text
                style={[
                  styles.roleText,
                  { color: selected ? colors.accent : colors.muted },
                ]}
                numberOfLines={1}
              >
                {t(
                  option === 'admin'
                    ? 'auth.roleAdmin'
                    : option === 'runner'
                      ? 'auth.roleRunner'
                      : 'auth.roleThirdParty'
                )}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <PrimaryButton
        label={t('auth.createAccount')}
        busyLabel={t('auth.creatingAccount')}
        isBusy={isSubmitting}
        onPress={handleSubmit}
      />

      <FooterLink
        prompt={t('auth.haveAccount')}
        action={t('auth.signIn')}
        onPress={() => router.replace('/(auth)/login')}
      />
    </AuthShell>
  );
}

function Rule({
  met,
  label,
  colors,
}: {
  met: boolean;
  label: string;
  colors: { accent: string; muted: string };
}) {
  return (
    <View style={styles.ruleRow}>
      <Ionicons
        name={met ? 'checkmark-circle' : 'ellipse-outline'}
        size={13}
        color={met ? colors.accent : colors.muted}
      />
      <Text style={[styles.ruleText, { color: met ? colors.accent : colors.muted }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  strengthBlock: { marginTop: -6, marginBottom: 16 },
  strengthRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  strengthBar: { flex: 1, height: 5, borderRadius: 3 },
  strengthLabel: { fontSize: 11, fontWeight: '700', minWidth: 48, textAlign: 'right' },
  ruleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  ruleText: { fontSize: 12 },
  sectionLabel: { fontSize: 12, fontWeight: '600', marginBottom: 8 },
  roleRow: { flexDirection: 'row', gap: 8, marginBottom: 18 },
  roleCard: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 4,
  },
  roleText: { fontSize: 12, fontWeight: '700' },
  pressed: { opacity: 0.85 },
});
