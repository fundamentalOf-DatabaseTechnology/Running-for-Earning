import { Ionicons } from '@expo/vector-icons';
import { Redirect, router } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { createEvent, fetchOrganizations, type OrganizationSummary } from '@/services/api';

/** yyyy-mm-dd in local time (toISOString would shift across timezones). */
const toDateInput = (date: Date) => {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
};

const shiftDays = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return toDateInput(date);
};

export default function CreateEventScreen() {
  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(shiftDays(7));
  const [location, setLocation] = useState('');
  const [distanceKm, setDistanceKm] = useState('');
  const [maxParticipants, setMaxParticipants] = useState('');
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    fetchOrganizations(token)
      .then((next) => {
        if (active) setOrganizations(next);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [token]);

  if (user?.role !== 'admin' && user?.role !== 'third_party') {
    return <Redirect href="/(app)/events" />;
  }

  const handleSubmit = async () => {
    const distance = Number(distanceKm.replace(',', '.'));
    const capacity = maxParticipants.trim() === '' ? 0 : Number(maxParticipants);
    const parsedDate = new Date(`${date}T12:00:00`);

    if (!title.trim()) return setError(t('events.errorTitleRequired'));
    if (!location.trim()) return setError(t('events.errorLocation'));
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= Date.now()) {
      return setError(t('events.errorDate'));
    }
    if (!Number.isFinite(distance) || distance <= 0) return setError(t('events.errorDistance'));
    if (!Number.isInteger(capacity) || capacity < 0) return setError(t('events.errorCapacity'));

    setIsSubmitting(true);
    setError(null);

    try {
      await createEvent(token, {
        title: title.trim(),
        description: description.trim() || undefined,
        date: parsedDate.toISOString(),
        location: location.trim(),
        distanceKm: distance,
        maxParticipants: capacity,
        organizationId: organizationId ?? undefined,
      });

      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/(app)/events');
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('events.genericError'));
      setIsSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <PageFadeIn>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {error ? (
          <View style={[styles.errorCard, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.errorText, { color: colors.danger }]}>{error}</Text>
          </View>
        ) : null}

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.muted }]}>{t('events.fTitle')}</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder={t('events.fTitlePlaceholder')}
            placeholderTextColor={colors.muted}
            editable={!isSubmitting}
            style={[
              styles.input,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />

          <Text style={[styles.label, { color: colors.muted }]}>{t('events.fDescription')}</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder={t('events.fDescriptionPlaceholder')}
            placeholderTextColor={colors.muted}
            editable={!isSubmitting}
            multiline
            style={[
              styles.input,
              styles.multiline,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />

          <Text style={[styles.label, { color: colors.muted }]}>{t('events.fDate')}</Text>
          <TextInput
            value={date}
            onChangeText={setDate}
            placeholder="2026-12-24"
            placeholderTextColor={colors.muted}
            editable={!isSubmitting}
            autoCapitalize="none"
            style={[
              styles.input,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />
          <View style={styles.presetRow}>
            {[
              { days: 1, label: '+1' },
              { days: 7, label: '+7' },
              { days: 14, label: '+14' },
              { days: 30, label: '+30' },
            ].map((preset) => (
              <Pressable
                key={preset.days}
                style={({ pressed }) => [
                  styles.presetChip,
                  { borderColor: colors.border },
                  pressed && styles.pressed,
                ]}
                onPress={() => setDate(shiftDays(preset.days))}
                disabled={isSubmitting}
                accessibilityRole="button"
              >
                <Text style={[styles.presetText, { color: colors.accent }]}>{preset.label}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.label, { color: colors.muted }]}>{t('events.fLocation')}</Text>
          <TextInput
            value={location}
            onChangeText={setLocation}
            placeholder={t('events.fLocationPlaceholder')}
            placeholderTextColor={colors.muted}
            editable={!isSubmitting}
            style={[
              styles.input,
              { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
            ]}
          />

          <View style={styles.inputRow}>
            <View style={styles.inputHalf}>
              <Text style={[styles.label, { color: colors.muted }]}>{t('events.fDistance')}</Text>
              <TextInput
                value={distanceKm}
                onChangeText={setDistanceKm}
                placeholder="10"
                placeholderTextColor={colors.muted}
                editable={!isSubmitting}
                keyboardType="decimal-pad"
                style={[
                  styles.input,
                  { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
                ]}
              />
            </View>
            <View style={styles.inputHalf}>
              <Text style={[styles.label, { color: colors.muted }]}>{t('events.fCapacity')}</Text>
              <TextInput
                value={maxParticipants}
                onChangeText={setMaxParticipants}
                placeholder="0"
                placeholderTextColor={colors.muted}
                editable={!isSubmitting}
                keyboardType="number-pad"
                style={[
                  styles.input,
                  { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
                ]}
              />
            </View>
          </View>
          <Text style={[styles.hint, { color: colors.muted }]}>{t('events.fCapacityHint')}</Text>

          {organizations.length > 0 ? (
            <>
              <Text style={[styles.label, { color: colors.muted }]}>
                {t('events.fOrganization')}
              </Text>
              <View style={styles.chipWrap}>
                <Pressable
                  style={({ pressed }) => [
                    styles.choiceChip,
                    {
                      borderColor: organizationId === null ? colors.accent : colors.border,
                      backgroundColor: organizationId === null ? colors.accentSoft : 'transparent',
                    },
                    pressed && styles.pressed,
                  ]}
                  onPress={() => setOrganizationId(null)}
                  disabled={isSubmitting}
                  accessibilityRole="button"
                >
                  <Text
                    style={[
                      styles.choiceText,
                      { color: organizationId === null ? colors.accent : colors.muted },
                    ]}
                  >
                    {t('events.fNoOrganization')}
                  </Text>
                </Pressable>
                {organizations.map((organization) => {
                  const selected = organizationId === organization.id;

                  return (
                    <Pressable
                      key={organization.id}
                      style={({ pressed }) => [
                        styles.choiceChip,
                        {
                          borderColor: selected ? colors.accent : colors.border,
                          backgroundColor: selected ? colors.accentSoft : 'transparent',
                        },
                        pressed && styles.pressed,
                      ]}
                      onPress={() => setOrganizationId(organization.id)}
                      disabled={isSubmitting}
                      accessibilityRole="button"
                    >
                      <Text
                        style={[styles.choiceText, { color: selected ? colors.accent : colors.muted }]}
                        numberOfLines={1}
                      >
                        {organization.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}

          <Pressable
            style={({ pressed }) => [
              styles.submitButton,
              { backgroundColor: colors.accent },
              (pressed || isSubmitting) && styles.pressed,
              isSubmitting && styles.disabled,
            ]}
            onPress={handleSubmit}
            disabled={isSubmitting}
            accessibilityRole="button"
          >
            {isSubmitting ? (
              <>
                <ActivityIndicator size="small" color={colors.onAccent} />
                <Text style={[styles.submitText, { color: colors.onAccent }]}>
                  {t('events.submitting')}
                </Text>
              </>
            ) : (
              <Text style={[styles.submitText, { color: colors.onAccent }]}>
                {t('events.submit')}
              </Text>
            )}
          </Pressable>
        </View>
      </ScrollView>
      </PageFadeIn>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 40 },
  errorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  errorText: { flex: 1, fontSize: 13, lineHeight: 18 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16 },
  label: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
  input: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    marginBottom: 14,
  },
  multiline: { minHeight: 76, textAlignVertical: 'top' },
  inputRow: { flexDirection: 'row', gap: 12 },
  inputHalf: { flex: 1 },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: -6, marginBottom: 14 },
  presetChip: { borderRadius: 999, borderWidth: 1, paddingVertical: 5, paddingHorizontal: 10 },
  presetText: { fontSize: 11, fontWeight: '600' },
  hint: { fontSize: 11, marginTop: -8, marginBottom: 12 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  choiceChip: {
    borderRadius: 999,
    borderWidth: 1,
    paddingVertical: 7,
    paddingHorizontal: 12,
    maxWidth: '100%',
  },
  choiceText: { fontSize: 12, fontWeight: '600' },
  submitButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 4,
  },
  submitText: { fontSize: 15, fontWeight: '700' },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.6 },
});
