import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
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

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { pickImageFromLibrary, uploadEventPhoto, type PickedImage } from '@/lib/eventPhotos';
import { getCurrentPosition } from '@/lib/location';
import {
  ApiError,
  createEvent,
  fetchOrganizations,
  updateEventLocation,
  type OrganizationSummary,
} from '@/services/api';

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
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [coverImage, setCoverImage] = useState<PickedImage | null>(null);
  const [distanceKm, setDistanceKm] = useState('');
  const [maxParticipants, setMaxParticipants] = useState('');
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  // Errors render above the form, so bring them into view however far the
  // user has scrolled.
  const showError = (message: string) => {
    setError(message);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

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

  const isRunner = user?.role === 'runner';

  const handleUseMyLocation = async () => {
    if (isLocating) return;

    setIsLocating(true);
    setError(null);

    try {
      const position = await getCurrentPosition();
      if (!position) {
        showError(t('events.locationUnavailable'));
        return;
      }
      setLatitude(position.latitude.toFixed(6));
      setLongitude(position.longitude.toFixed(6));
    } catch {
      showError(t('events.locationUnavailable'));
    } finally {
      setIsLocating(false);
    }
  };

  const handlePickCover = async () => {
    try {
      const picked = await pickImageFromLibrary();
      if (picked.status === 'picked') setCoverImage(picked.image);
      else if (picked.status === 'denied') showError(t('events.photoPermission'));
    } catch {
      showError(t('events.photoFailed'));
    }
  };

  const handleSubmit = async () => {
    const distance = Number(distanceKm.replace(',', '.'));
    const capacity = maxParticipants.trim() === '' ? 0 : Number(maxParticipants);
    const parsedDate = new Date(`${date}T12:00:00`);
    const hasLatitude = latitude.trim() !== '';
    const hasLongitude = longitude.trim() !== '';
    const parsedLatitude = Number(latitude.replace(',', '.'));
    const parsedLongitude = Number(longitude.replace(',', '.'));

    if (!title.trim()) return showError(t('events.errorTitleRequired'));
    if (!location.trim()) return showError(t('events.errorLocation'));
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= Date.now()) {
      return showError(t('events.errorDate'));
    }
    if (!Number.isFinite(distance) || distance <= 0) return showError(t('events.errorDistance'));
    if (!Number.isInteger(capacity) || capacity < 0) return showError(t('events.errorCapacity'));
    if (isRunner && !organizationId) return showError(t('events.errorClubRequired'));
    if (hasLatitude !== hasLongitude) return showError(t('events.errorCoordinates'));
    if (hasLatitude && (!Number.isFinite(parsedLatitude) || Math.abs(parsedLatitude) > 90)) {
      return showError(t('events.errorCoordinates'));
    }
    if (hasLongitude && (!Number.isFinite(parsedLongitude) || Math.abs(parsedLongitude) > 180)) {
      return showError(t('events.errorCoordinates'));
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const created = await createEvent(token, {
        title: title.trim(),
        description: description.trim() || undefined,
        date: parsedDate.toISOString(),
        location: location.trim(),
        distanceKm: distance,
        maxParticipants: capacity,
        organizationId: organizationId ?? undefined,
      });

      // The event must exist before it can carry a map pin or a cover photo.
      let mediaFailed = false;

      if (hasLatitude && hasLongitude) {
        try {
          await updateEventLocation(token, created.id, {
            latitude: parsedLatitude,
            longitude: parsedLongitude,
          });
        } catch {
          mediaFailed = true;
        }
      }

      if (coverImage) {
        try {
          await uploadEventPhoto(token, created.id, coverImage);
        } catch {
          mediaFailed = true;
        }
      }

      if (hasLatitude || coverImage) {
        router.replace(
          mediaFailed
            ? `/(app)/events/${created.id}?notice=mediaFailed`
            : `/(app)/events/${created.id}`
        );
        return;
      }

      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/(app)/events');
      }
    } catch (err) {
      const message =
        err instanceof ApiError && err.status === 403
          ? t('events.errorClubPermission')
          : err instanceof Error && err.message
            ? err.message
            : t('events.genericError');
      showError(message);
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
        ref={scrollRef}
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
              <Text style={[styles.label, { color: colors.muted }]}>{t('events.fLatitude')}</Text>
              <TextInput
                value={latitude}
                onChangeText={setLatitude}
                placeholder="49.4875"
                placeholderTextColor={colors.muted}
                editable={!isSubmitting}
                keyboardType="numbers-and-punctuation"
                style={[
                  styles.input,
                  { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
                ]}
              />
            </View>
            <View style={styles.inputHalf}>
              <Text style={[styles.label, { color: colors.muted }]}>{t('events.fLongitude')}</Text>
              <TextInput
                value={longitude}
                onChangeText={setLongitude}
                placeholder="8.466"
                placeholderTextColor={colors.muted}
                editable={!isSubmitting}
                keyboardType="numbers-and-punctuation"
                style={[
                  styles.input,
                  { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
                ]}
              />
            </View>
          </View>
          <View style={styles.locateRow}>
            <Pressable
              style={({ pressed }) => [
                styles.locateChip,
                { borderColor: colors.accent },
                (pressed || isLocating) && styles.pressed,
              ]}
              onPress={handleUseMyLocation}
              disabled={isSubmitting || isLocating}
              accessibilityRole="button"
            >
              {isLocating ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Ionicons name="locate-outline" size={13} color={colors.accent} />
              )}
              <Text style={[styles.presetText, { color: colors.accent }]}>
                {isLocating ? t('events.locating') : t('events.useMyLocation')}
              </Text>
            </Pressable>
          </View>
          <Text style={[styles.hint, { color: colors.muted }]}>{t('events.fCoordinatesHint')}</Text>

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
                {isRunner ? t('events.fOrganizationRequired') : t('events.fOrganization')}
              </Text>
              <View style={styles.chipWrap}>
                {isRunner ? null : (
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
                )}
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
              {isRunner ? (
                <Text style={[styles.hint, { color: colors.muted, marginTop: -8, marginBottom: 12 }]}>
                  {t('events.fOrganizationHint')}
                </Text>
              ) : null}
            </>
          ) : null}

          <Text style={[styles.label, { color: colors.muted }]}>{t('events.fCoverPhoto')}</Text>
          {coverImage ? (
            <View style={styles.coverWrap}>
              <Image source={{ uri: coverImage.uri }} style={styles.coverPreview} resizeMode="cover" />
              <View style={styles.coverActions}>
                <Pressable
                  style={({ pressed }) => [
                    styles.coverAction,
                    { borderColor: colors.border },
                    pressed && styles.pressed,
                  ]}
                  onPress={handlePickCover}
                  disabled={isSubmitting}
                  accessibilityRole="button"
                >
                  <Ionicons name="refresh-outline" size={14} color={colors.text} />
                  <Text style={[styles.coverActionText, { color: colors.text }]}>
                    {t('events.changePhoto')}
                  </Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [
                    styles.coverAction,
                    { borderColor: colors.border },
                    pressed && styles.pressed,
                  ]}
                  onPress={() => setCoverImage(null)}
                  disabled={isSubmitting}
                  accessibilityRole="button"
                >
                  <Ionicons name="trash-outline" size={14} color={colors.danger} />
                  <Text style={[styles.coverActionText, { color: colors.danger }]}>
                    {t('events.removePhoto')}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              style={({ pressed }) => [
                styles.coverPicker,
                { borderColor: colors.border, backgroundColor: colors.cardMuted },
                pressed && styles.pressed,
              ]}
              onPress={handlePickCover}
              disabled={isSubmitting}
              accessibilityRole="button"
            >
              <Ionicons name="image-outline" size={22} color={colors.accent} />
              <Text style={[styles.coverPickerText, { color: colors.accent }]}>
                {t('events.choosePhoto')}
              </Text>
              <Text style={[styles.coverPickerHint, { color: colors.muted }]}>
                {t('events.fCoverPhotoHint')}
              </Text>
            </Pressable>
          )}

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
  locateRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: -6, marginBottom: 10 },
  presetChip: { borderRadius: 999, borderWidth: 1, paddingVertical: 5, paddingHorizontal: 10 },
  presetText: { fontSize: 11, fontWeight: '600' },
  locateChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    borderWidth: 1,
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  coverWrap: { gap: 10, marginBottom: 16 },
  coverPreview: { width: '100%', height: 168, borderRadius: 14 },
  coverActions: { flexDirection: 'row', gap: 10 },
  coverAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 9,
    paddingHorizontal: 12,
  },
  coverActionText: { fontSize: 12, fontWeight: '600' },
  coverPicker: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: 'dashed',
    paddingVertical: 22,
    marginBottom: 16,
  },
  coverPickerText: { fontSize: 13, fontWeight: '700' },
  coverPickerHint: { fontSize: 11, textAlign: 'center', paddingHorizontal: 20 },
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
