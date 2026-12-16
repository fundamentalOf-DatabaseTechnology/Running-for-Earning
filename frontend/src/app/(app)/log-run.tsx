import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useState } from 'react';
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
import { useRunStatus } from '@/context/RunStatusContext';
import { useI18n } from '@/i18n';
import { AlertModal } from '@/components/AlertModal';
import { useAuth } from '@/lib/auth';
import { ApiError, logActivity } from '@/services/api';

type Translate = (key: string, options?: Record<string, string | number>) => string;

/** Prefers the translated reason for codes we know, otherwise the API's own text. */
function describeRejection(err: ApiError, t: Translate): string {
  if (err.code === 'impossible_pace') {
    return t('logRun.antiCheat.pace');
  }

  if (err.code === 'invalid_data') {
    return t('logRun.antiCheat.invalid');
  }

  return err.message || t('logRun.genericError');
}

type RejectionAlert = {
  title: string;
  message: string;
};

export default function LogRunScreen() {
  const { token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [mode, setMode] = useState<'run' | 'sprint'>('run');
  const [distanceInput, setDistanceInput] = useState('');
  const [durationInput, setDurationInput] = useState('');
  const [averagePace, setAveragePace] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejection, setRejection] = useState<RejectionAlert | null>(null);

  const { trackRun } = useRunStatus();
  const isSprint = mode === 'sprint';

  const selectMode = (next: 'run' | 'sprint') => {
    if (next === mode || isSubmitting) return;
    setMode(next);
    setDistanceInput('');
    setDurationInput('');
    setError(null);
    setRejection(null);
  };

  const handleSubmit = async () => {
    const rawDistance = Number(distanceInput.replace(',', '.'));
    const rawDuration = Number(durationInput.replace(',', '.'));

    if (!Number.isFinite(rawDistance) || rawDistance <= 0) {
      setError(t('logRun.errorDistance'));
      return;
    }

    if (!Number.isFinite(rawDuration) || rawDuration <= 0) {
      setError(t('logRun.errorDuration'));
      return;
    }

    // Sprint inputs are metres + seconds; the API contract stays km + minutes.
    const distance = isSprint ? rawDistance / 1000 : rawDistance;
    const duration = isSprint ? rawDuration / 60 : rawDuration;

    setIsSubmitting(true);
    setError(null);
    setRejection(null);

    try {
      const result = await logActivity(token, {
        distanceKm: distance,
        durationMinutes: duration,
        averagePace: isSprint ? undefined : averagePace.trim() || undefined,
      });

      // Points arrive later, so there is nothing to wait for here: register the
      // run with the tracker (it polls and reports on the dashboard) and close
      // the form at once. Sitting on a spinner until a background worker
      // finishes would be the only thing this screen could do with the wait.
      trackRun(result.activityId);

      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/(app)/(tabs)');
      }
    } catch (err) {
      setIsSubmitting(false);

      // A rejected run is a 400 with the reason in the body: show it in a modal
      // and keep the entered values so the runner can correct them.
      if (err instanceof ApiError && err.status === 400) {
        setRejection({
          title: t('logRun.antiCheat.title'),
          message: describeRejection(err, t),
        });
        return;
      }

      setError(
        err instanceof ApiError && err.status === 401
          ? t('redeem.sessionExpired')
          : err instanceof Error && err.message
            ? err.message
            : t('logRun.genericError')
      );
    }
  };

  const isBusy = isSubmitting;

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
        {error ? (
          <View style={[styles.errorCard, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle" size={18} color={colors.danger} />
            <Text style={[styles.errorText, { color: colors.danger }]}>{error}</Text>
          </View>
        ) : null}

        <View style={[styles.modeRow, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
          {(['run', 'sprint'] as const).map((value) => {
            const active = mode === value;
            return (
              <Pressable
                key={value}
                onPress={() => selectMode(value)}
                disabled={isBusy}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.modeButton,
                  active && { backgroundColor: colors.accentSoft },
                  isBusy && styles.disabled,
                ]}
              >
                <Ionicons
                  name={value === 'sprint' ? 'flash-outline' : 'walk-outline'}
                  size={16}
                  color={active ? colors.accent : colors.muted}
                />
                <Text style={[styles.modeText, { color: active ? colors.accent : colors.muted }]}>
                  {t(`activity.types.${value}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.muted }]}>{t('logRun.distance')}</Text>
          <View style={styles.inputRow}>
            <TextInput
              value={distanceInput}
              onChangeText={setDistanceInput}
              placeholder={isSprint ? '100' : '5.0'}
              placeholderTextColor={colors.muted}
              keyboardType="decimal-pad"
              editable={!isBusy}
              style={[
                styles.input,
                styles.inputFlex,
                {
                  backgroundColor: colors.cardMuted,
                  borderColor: colors.border,
                  color: colors.text,
                },
              ]}
            />
            <Text style={[styles.unit, { color: colors.muted }]}>
              {isSprint ? t('logRun.metersShort') : t('dashboard.units.km')}
            </Text>
          </View>

          <Text style={[styles.label, { color: colors.muted }]}>{t('logRun.duration')}</Text>
          <View style={styles.inputRow}>
            <TextInput
              value={durationInput}
              onChangeText={setDurationInput}
              placeholder={isSprint ? '12' : '30'}
              placeholderTextColor={colors.muted}
              keyboardType={isSprint ? 'decimal-pad' : 'number-pad'}
              editable={!isBusy}
              style={[
                styles.input,
                styles.inputFlex,
                {
                  backgroundColor: colors.cardMuted,
                  borderColor: colors.border,
                  color: colors.text,
                },
              ]}
            />
            <Text style={[styles.unit, { color: colors.muted }]}>
              {isSprint ? t('logRun.secondsShort') : t('logRun.minutesShort')}
            </Text>
          </View>

          {isSprint ? (
            <Text style={[styles.hint, { color: colors.muted }]}>{t('logRun.sprintHint')}</Text>
          ) : (
            <>
              <Text style={[styles.label, { color: colors.muted }]}>{t('logRun.pace')}</Text>
              <TextInput
                value={averagePace}
                onChangeText={setAveragePace}
                placeholder={t('logRun.pacePlaceholder')}
                placeholderTextColor={colors.muted}
                editable={!isBusy}
                style={[
                  styles.input,
                  { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
                ]}
              />
              <Text style={[styles.hint, { color: colors.muted }]}>{t('logRun.paceHint')}</Text>
              <Text style={[styles.hint, { color: colors.muted }]}>{t('logRun.runHint')}</Text>
            </>
          )}

          <Pressable
            style={({ pressed }) => [
              styles.submitButton,
              { backgroundColor: colors.accent },
              (pressed || isBusy) && styles.pressed,
              isBusy && styles.disabled,
            ]}
            onPress={handleSubmit}
            disabled={isBusy}
            accessibilityRole="button"
          >
            {isSubmitting ? (
              <>
                <ActivityIndicator size="small" color={colors.onAccent} />
                <Text style={[styles.submitText, { color: colors.onAccent }]}>
                  {t('logRun.submitting')}
                </Text>
              </>
            ) : (
              <Text style={[styles.submitText, { color: colors.onAccent }]}>
                {t('logRun.submit')}
              </Text>
            )}
          </Pressable>
        </View>
      </ScrollView>

      <AlertModal
        visible={rejection !== null}
        title={rejection?.title ?? ''}
        message={rejection?.message ?? ''}
        dismissLabel={t('logRun.antiCheat.dismiss')}
        onClose={() => setRejection(null)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 40,
  },
  errorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  modeRow: {
    flexDirection: 'row',
    gap: 4,
    borderWidth: 1,
    borderRadius: 12,
    padding: 4,
    marginBottom: 16,
  },
  modeButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 9,
    paddingVertical: 10,
  },
  modeText: {
    fontSize: 14,
    fontWeight: '700',
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
  },
  input: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  inputFlex: {
    flex: 1,
  },
  unit: {
    fontSize: 14,
    fontWeight: '600',
    minWidth: 34,
  },
  hint: {
    fontSize: 11,
    marginTop: -8,
    marginBottom: 12,
  },
  submitButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 4,
  },
  submitText: {
    fontSize: 15,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.6,
  },
});
