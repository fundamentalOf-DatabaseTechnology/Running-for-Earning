import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { FadeIn, PressableScale } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { pickImageFromLibrary, uploadImage } from '@/lib/media';
import { isValidNumberInRange } from '@/lib/validation';
import {
  ApiError,
  deleteMyAvatar,
  fetchUserProfile,
  updateMyProfile,
  type HealthProfile,
} from '@/services/api';

const GENDERS: HealthProfile['gender'][] = ['female', 'male', 'other', 'unspecified'];

type NumericField = 'age' | 'weightKg' | 'heightCm' | 'weeklyGoalKm';

const NUMERIC_FIELDS: {
  key: NumericField;
  labelKey: string;
  icon: 'calendar-outline' | 'barbell-outline' | 'resize-outline' | 'flag-outline';
  min: number;
  max: number;
  unitKey: string;
}[] = [
  { key: 'age', labelKey: 'onboarding.age', icon: 'calendar-outline', min: 10, max: 100, unitKey: 'onboarding.years' },
  { key: 'weightKg', labelKey: 'onboarding.weight', icon: 'barbell-outline', min: 25, max: 300, unitKey: 'onboarding.kg' },
  { key: 'heightCm', labelKey: 'onboarding.height', icon: 'resize-outline', min: 100, max: 250, unitKey: 'onboarding.cm' },
  { key: 'weeklyGoalKm', labelKey: 'onboarding.weeklyGoal', icon: 'flag-outline', min: 0, max: 500, unitKey: 'onboarding.km' },
];

export default function EditProfileScreen() {
  const { token, user, updateUser } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [bio, setBio] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [gender, setGender] = useState<HealthProfile['gender']>('unspecified');
  const [values, setValues] = useState<Record<NumericField, string>>({
    age: '',
    weightKg: '',
    heightCm: '',
    weeklyGoalKm: '',
  });

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<NumericField, string>>>({});
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // The saved values are needed for the PUT (it expects the merged profile).
  const loadedRef = useRef<HealthProfile | null>(null);

  const userId = user?.id ?? user?._id ?? '';

  // Prefill from the profile endpoint; state is only touched in the callbacks.
  useEffect(() => {
    if (!userId) return undefined;

    let active = true;

    fetchUserProfile(token, userId)
      .then((profile) => {
        if (!active) return;

        setBio(profile.bio);
        setAvatarUrl(profile.avatarUrl ?? '');
        setBanner(null);

        if (profile.healthProfile) {
          loadedRef.current = profile.healthProfile;
          setGender(profile.healthProfile.gender);
          setValues({
            age: String(profile.healthProfile.age || ''),
            weightKg: String(profile.healthProfile.weightKg || ''),
            heightCm: String(profile.healthProfile.heightCm || ''),
            weeklyGoalKm: String(profile.healthProfile.weeklyGoalKm ?? ''),
          });
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setBanner({
          type: 'error',
          message: err instanceof Error && err.message ? err.message : t('profile.editErrorTitle'),
        });
      })
      .finally(() => {
        if (!active) return;
        setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [t, token, userId]);

  const setField = (key: NumericField, text: string) => {
    setValues((current) => ({ ...current, [key]: text }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const handlePickAvatar = async () => {
    if (isUploadingAvatar) return;

    setBanner(null);

    try {
      const picked = await pickImageFromLibrary();

      if (picked.status === 'cancelled') return;
      if (picked.status === 'denied') {
        setBanner({ type: 'error', message: t('profile.photoPermission') });
        return;
      }

      setIsUploadingAvatar(true);
      const fileUrl = await uploadImage(token, 'avatars', picked.image);
      setAvatarUrl(fileUrl);
    } catch (err) {
      const message =
        err instanceof ApiError && err.status === 503
          ? t('profile.photoUnavailable')
          : err instanceof Error && err.message
            ? err.message
            : t('profile.photoFailed');
      setBanner({ type: 'error', message });
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (isUploadingAvatar || !avatarUrl) return;

    setBanner(null);
    setIsUploadingAvatar(true);

    try {
      // Cleared on the server right away so the file is not orphaned, then
      // mirrored into local state for the rest of the form.
      await deleteMyAvatar(token);
      setAvatarUrl('');
      await updateUser({ avatarUrl: null });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('profile.photoFailed'),
      });
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleSave = async () => {
    if (isSaving) return;

    // Health values are optional: only send what the user filled in, merged
    // onto the saved profile so the API validation ranges still hold.
    const nextErrors: Partial<Record<NumericField, string>> = {};
    const health: Partial<HealthProfile> = { gender };
    const previous = loadedRef.current;

    for (const field of NUMERIC_FIELDS) {
      const raw = values[field.key].replace(',', '.').trim();

      if (raw === '') {
        const fallback = previous?.[field.key];
        if (typeof fallback === 'number') health[field.key] = fallback;
        continue;
      }

      const parsed = Number(raw);
      if (!isValidNumberInRange(parsed, field.min, field.max)) {
        nextErrors[field.key] = t('onboarding.errorRange', { min: field.min, max: field.max });
        continue;
      }

      health[field.key] = parsed;
    }

    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      setBanner({ type: 'error', message: t('onboarding.fixErrors') });
      return;
    }

    setIsSaving(true);
    setBanner(null);

    try {
      const saved = await updateMyProfile(token, {
        bio,
        avatarUrl: avatarUrl.trim() ? avatarUrl.trim() : null,
        // Null means "no health data yet"; the API rejects partial objects.
        healthProfile: previous || Object.keys(health).length > 1 ? health : undefined,
      });

      await updateUser({
        bio: saved.bio,
        avatarUrl: saved.avatarUrl ?? null,
        healthProfile: saved.healthProfile ?? null,
      });

      setBanner({ type: 'success', message: t('profile.saved') });

      // Give the success banner a beat before returning to the profile.
      setTimeout(() => router.back(), 900);
    } catch (err) {
      setBanner({
        type: 'error',
        message:
          err instanceof ApiError && err.status === 400
            ? t('profile.editInvalid')
            : err instanceof Error && err.message
              ? err.message
              : t('profile.editError'),
      });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>
          {t('profile.loading')}
        </Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <FadeIn>
          {banner ? (
            <View
              style={[
                styles.banner,
                {
                  backgroundColor:
                    banner.type === 'success' ? colors.accentSoft : colors.dangerSoft,
                },
              ]}
            >
              <Ionicons
                name={banner.type === 'success' ? 'checkmark-circle' : 'alert-circle'}
                size={16}
                color={banner.type === 'success' ? colors.accent : colors.danger}
              />
              <Text
                style={[
                  styles.bannerText,
                  { color: banner.type === 'success' ? colors.accent : colors.danger },
                ]}
              >
                {banner.message}
              </Text>
            </View>
          ) : null}

          <Text style={[styles.sectionTitle, { color: colors.muted }]}>
            {t('profile.sectionGeneral')}
          </Text>

          <View style={styles.field}>
            <Text style={[styles.label, { color: colors.muted }]}>{t('profile.bio')}</Text>
            <TextInput
              style={[
                styles.textArea,
                { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
              ]}
              value={bio}
              onChangeText={setBio}
              placeholder={t('profile.bioPlaceholder')}
              placeholderTextColor={colors.muted}
              multiline
              maxLength={280}
              accessibilityLabel={t('profile.bio')}
            />
            <Text style={[styles.counter, { color: colors.muted }]}>{bio.length}/280</Text>
          </View>

          <View style={styles.field}>
            <Text style={[styles.label, { color: colors.muted }]}>{t('profile.photo')}</Text>
            <View style={styles.photoRow}>
              <View
                style={[
                  styles.avatarPreview,
                  { backgroundColor: colors.cardMuted, borderColor: colors.border },
                ]}
              >
                {avatarUrl ? (
                  <Image source={{ uri: avatarUrl }} style={styles.avatarImage} resizeMode="cover" />
                ) : (
                  <Ionicons name="person-outline" size={26} color={colors.muted} />
                )}
                {isUploadingAvatar ? (
                  <View style={styles.avatarBusy}>
                    <ActivityIndicator size="small" color={colors.accent} />
                  </View>
                ) : null}
              </View>

              <View style={styles.photoActions}>
                <PressableScale
                  scaleTo={0.96}
                  style={[
                    styles.photoButton,
                    { backgroundColor: colors.accentSoft, borderColor: colors.accent },
                    isUploadingAvatar && styles.disabled,
                  ]}
                  onPress={handlePickAvatar}
                  disabled={isUploadingAvatar}
                  accessibilityRole="button"
                  accessibilityLabel={avatarUrl ? t('profile.changePhoto') : t('profile.addPhoto')}
                >
                  <Ionicons name="camera-outline" size={16} color={colors.accent} />
                  <Text style={[styles.photoButtonText, { color: colors.accent }]}>
                    {avatarUrl ? t('profile.changePhoto') : t('profile.addPhoto')}
                  </Text>
                </PressableScale>

                {avatarUrl ? (
                  <Pressable
                    onPress={handleRemoveAvatar}
                    disabled={isUploadingAvatar}
                    hitSlop={8}
                    style={({ pressed }) => [styles.removeButton, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityLabel={t('profile.removePhoto')}
                  >
                    <Ionicons name="trash-outline" size={15} color={colors.danger} />
                    <Text style={[styles.removeText, { color: colors.danger }]}>
                      {t('profile.removePhoto')}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          </View>

          <Text style={[styles.sectionTitle, { color: colors.muted }]}>
            {t('profile.health')}
          </Text>

          {NUMERIC_FIELDS.map((field) => (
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
                  placeholder={t('profile.optionalPlaceholder')}
                  placeholderTextColor={colors.muted}
                  keyboardType="decimal-pad"
                  accessibilityLabel={t(field.labelKey)}
                />
                <Text style={[styles.unit, { color: colors.muted }]}>{t(field.unitKey)}</Text>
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
                    style={[styles.genderText, { color: selected ? colors.accent : colors.muted }]}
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
            onPress={handleSave}
            disabled={isSaving}
            accessibilityRole="button"
          >
            {isSaving ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Ionicons name="save-outline" size={18} color={colors.onAccent} />
            )}
            <Text style={[styles.buttonText, { color: colors.onAccent }]}>
              {isSaving ? t('profile.saving') : t('profile.save')}
            </Text>
          </PressableScale>
        </FadeIn>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  centeredText: { fontSize: 14, textAlign: 'center', marginTop: 12 },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 40,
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
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 8,
    marginTop: 4,
  },
  field: { marginBottom: 16 },
  label: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
  textArea: {
    minHeight: 88,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 15,
    textAlignVertical: 'top',
  },
  counter: { fontSize: 11, textAlign: 'right', marginTop: 4 },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
  },
  input: { flex: 1, fontSize: 15, paddingVertical: 12 },
  photoRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  avatarPreview: {
    width: 76,
    height: 76,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImage: { width: '100%', height: '100%' },
  avatarBusy: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  photoActions: { flex: 1, gap: 10 },
  photoButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignSelf: 'flex-start',
  },
  photoButtonText: { fontSize: 13, fontWeight: '700' },
  removeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  removeText: { fontSize: 12, fontWeight: '600' },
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
  pressed: { opacity: 0.7 },
});
