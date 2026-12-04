import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { FadeIn, PressableScale } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { isValidNumberInRange } from '@/lib/validation';
import { ApiError, onboardUser, type HealthProfile } from '@/services/api';

const GENDERS: HealthProfile['gender'][] = ['female', 'male', 'other', 'unspecified'];

type FieldKey = 'age' | 'weightKg' | 'heightCm' | 'weeklyGoalKm';

const FIELDS: {
  key: FieldKey;
  labelKey: string;
  placeholderKey: string;
  icon: 'calendar-outline' | 'barbell-outline' | 'resize-outline' | 'flag-outline';
  min: number;
  max: number;
  unitKey?: string;
}[] = [
  { key: 'age', labelKey: 'onboarding.age', placeholderKey: 'onboarding.agePlaceholder', icon: 'calendar-outline', min: 10, max: 100 },
  { key: 'weightKg', labelKey: 'onboarding.weight', placeholderKey: 'onboarding.weightPlaceholder', icon: 'barbell-outline', min: 25, max: 300, unitKey: 'onboarding.kg' },
  { key: 'heightCm', labelKey: 'onboarding.height', placeholderKey: 'onboarding.heightPlaceholder', icon: 'resize-outline', min: 100, max: 250, unitKey: 'onboarding.cm' },
  { key: 'weeklyGoalKm', labelKey: 'onboarding.weeklyGoal', placeholderKey: 'onboarding.weeklyGoalPlaceholder', icon: 'flag-outline', min: 0, max: 500, unitKey: 'onboarding.km' },
];

export default function OnboardingScreen() {
  const { token, updateUser } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [values, setValues] = useState<Record<FieldKey, string>>({
    age: '',
    weightKg: '',
    heightCm: '',
    weeklyGoalKm: '',
  });
  const [gender, setGender] = useState<HealthProfile['gender']>('unspecified');
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const setField = (key: FieldKey, text: string) => {
    setValues((current) => ({ ...current, [key]: text }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const handleSubmit = async () => {
    const nextErrors: Partial<Record<FieldKey, string>> = {};
    const parsed = {} as Record<FieldKey, number>;

    for (const field of FIELDS) {
      const raw = values[field.key].replace(',', '.').trim();
      const value = Number(raw);

      if (raw === '' || !isValidNumberInRange(value, field.min, field.max)) {
        nextErrors[field.key] = t('onboarding.errorRange', {
          min: field.min,
          max: field.max,
        });
        continue;
      }

      parsed[field.key] = value;
    }

    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      setBanner(t('onboarding.fixErrors'));
      return;
    }

    setIsSaving(true);
    setBanner(null);

    try {
      const user = await onboardUser(token, { ...parsed, gender });
      await updateUser({ isOnboarded: true, healthProfile: user.healthProfile ?? null });
      router.replace('/(app)/(tabs)');
    } catch (err) {
      setBanner(
        err instanceof ApiError && err.status === 400
          ? t('onboarding.errorInvalid')
          : err instanceof Error && err.message
            ? err.message
            : t('onboarding.errorGeneric')
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <FadeIn>
            <View style={[styles.heroBadge, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="heart-half-outline" size={26} color={colors.accent} />
            </View>

            <Text style={[styles.title, { color: colors.text }]}>{t('onboarding.title')}</Text>
            <Text style={[styles.subtitle, { color: colors.muted }]}>
              {t('onboarding.subtitle')}
            </Text>

            {banner ? (
              <View style={[styles.banner, { backgroundColor: colors.dangerSoft }]}>
                <Ionicons name="alert-circle" size={16} color={colors.danger} />
                <Text style={[styles.bannerText, { color: colors.danger }]}>{banner}</Text>
              </View>
            ) : null}

            {FIELDS.map((field) => (
              <View key={field.key} style={styles.field}>
                <Text style={[styles.label, { color: colors.muted }]}>{t(field.labelKey)}</Text>
                <View
                  style={[
                    styles.inputWrap,
                    {
                      backgroundColor: colors.cardMuted,
                      borderColor: errors[field.key] ? colors.danger : colors.border,
                    },
                  ]}
                >
                  <Ionicons name={field.icon} size={17} color={colors.muted} />
                  <TextInput
                    style={[styles.input, { color: colors.text }]}
                    value={values[field.key]}
                    onChangeText={(text) => setField(field.key, text)}
                    placeholder={t(field.placeholderKey)}
                    placeholderTextColor={colors.muted}
                    keyboardType="decimal-pad"
                    returnKeyType="next"
                    accessibilityLabel={t(field.labelKey)}
                  />
                  {field.unitKey ? (
                    <Text style={[styles.unit, { color: colors.muted }]}>{t(field.unitKey)}</Text>
                  ) : null}
                </View>
                {errors[field.key] ? (
                  <Text style={[styles.errorText, { color: colors.danger }]}>
                    {errors[field.key]}
                  </Text>
                ) : null}
              </View>
            ))}

            <Text style={[styles.label, { color: colors.muted }]}>{t('onboarding.gender')}</Text>
            <View style={styles.genderRow}>
              {GENDERS.map((option) => {
                const selected = gender === option;

                return (
                  <PressableScale
                    key={option}
                    scaleTo={0.94}
                    style={[
                      styles.genderChip,
                      {
                        backgroundColor: selected ? colors.accentSoft : colors.cardMuted,
                        borderColor: selected ? colors.accent : colors.border,
                      },
                    ]}
                    onPress={() => setGender(option)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                  >
                    <Text
                      style={[
                        styles.genderText,
                        { color: selected ? colors.accent : colors.muted },
                      ]}
                    >
                      {t(`onboarding.genders.${option}`)}
                    </Text>
                  </PressableScale>
                );
              })}
            </View>

            <PressableScale
              scaleTo={0.97}
              style={[styles.button, { backgroundColor: colors.accent }, isSaving && styles.disabled]}
              onPress={handleSubmit}
              disabled={isSaving}
              accessibilityRole="button"
            >
              {isSaving ? (
                <ActivityIndicator size="small" color={colors.onAccent} />
              ) : (
                <Ionicons name="checkmark" size={19} color={colors.onAccent} />
              )}
              <Text style={[styles.buttonText, { color: colors.onAccent }]}>
                {isSaving ? t('onboarding.saving') : t('onboarding.submit')}
              </Text>
            </PressableScale>
          </FadeIn>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  content: {
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 40,
  },
  heroBadge: {
    width: 56,
    height: 56,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
    marginBottom: 20,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  field: { marginBottom: 16 },
  label: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  input: { flex: 1, fontSize: 16, paddingVertical: 13 },
  unit: { fontSize: 13, fontWeight: '600' },
  errorText: { fontSize: 12, marginTop: 6 },
  genderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 24,
  },
  genderChip: {
    borderRadius: 999,
    borderWidth: 1,
    paddingVertical: 9,
    paddingHorizontal: 14,
  },
  genderText: { fontSize: 13, fontWeight: '600' },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    paddingVertical: 15,
  },
  buttonText: { fontSize: 16, fontWeight: '700' },
  disabled: { opacity: 0.6 },
});
