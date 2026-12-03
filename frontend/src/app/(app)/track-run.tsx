import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import RouteMap from '@/components/RouteMap';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import {
  computeSplits,
  currentPace,
  formatTimer,
  totalDistanceKm,
  type TrackedPoint,
} from '@/lib/geo';
import {
  requestLocationPermission,
  watchPosition,
  type PositionWatcher,
} from '@/lib/location';
import { logActivity } from '@/services/api';

type Status = 'idle' | 'tracking' | 'paused' | 'finished';

export default function TrackRunScreen() {
  const { token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [status, setStatus] = useState<Status>('idle');
  const [points, setPoints] = useState<TrackedPoint[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const subscription = useRef<PositionWatcher | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // Elapsed is tracked in a ref too: the interval closure must not go stale.
  const elapsedRef = useRef(0);

  const stopWatching = () => {
    subscription.current?.remove();
    subscription.current = null;
  };

  const stopTimer = () => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  };

  useEffect(
    () => () => {
      stopWatching();
      stopTimer();
    },
    []
  );

  const startWatching = async () => {
    const granted = await requestLocationPermission();

    if (!granted) {
      setPermissionError(t('track.permissionDenied'));
      setStatus('idle');
      return;
    }

    setPermissionError(null);
    stopWatching();

    try {
      subscription.current = await watchPosition((sample) => {
        setPoints((previous) => [...previous, sample]);
      });
    } catch {
      setPermissionError(t('track.permissionDenied'));
      setStatus('idle');
    }
  };

  const startTimer = () => {
    stopTimer();
    timer.current = setInterval(() => {
      elapsedRef.current += 1;
      setElapsed(elapsedRef.current);
    }, 1000);
  };

  const handleStart = async () => {
    setStatus('tracking');
    startTimer();
    await startWatching();
  };

  const handlePause = () => {
    setStatus('paused');
    stopTimer();
    stopWatching();
  };

  const handleResume = async () => {
    setStatus('tracking');
    startTimer();
    await startWatching();
  };

  const handleStop = () => {
    stopTimer();
    stopWatching();
    setStatus('finished');
  };

  const distanceKm = totalDistanceKm(points);
  const pace = currentPace(points);
  const splits = computeSplits(points);
  const canSave = status === 'finished' && distanceKm > 0.01;

  const handleSave = async () => {
    if (!canSave || isSaving) return;

    setIsSaving(true);
    setSaveError(null);

    try {
      await logActivity(token, {
        distanceKm: Math.round(distanceKm * 100) / 100,
        durationMinutes: Math.max(1, Math.round(elapsed / 60)),
        averagePace: pace ?? undefined,
        routeGeoJSON: {
          type: 'LineString',
          coordinates: points.map((point) => [point.longitude, point.latitude]),
        },
        splits,
      });

      router.back();
    } catch (err) {
      setSaveError(err instanceof Error && err.message ? err.message : t('track.genericError'));
      setIsSaving(false);
    }
  };

  const handleReset = () => {
    setPoints([]);
    elapsedRef.current = 0;
    setElapsed(0);
    setStatus('idle');
    setSaveError(null);
  };

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <View style={[styles.timerCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.timer, { color: colors.text }]}>{formatTimer(elapsed)}</Text>

        <View style={styles.statsRow}>
          <View style={styles.statItem}>
            <Text style={[styles.statValue, { color: colors.text }]}>
              {distanceKm.toFixed(2)}
            </Text>
            <Text style={[styles.statLabel, { color: colors.muted }]}>
              {t('track.distance')} ({t('dashboard.units.km')})
            </Text>
          </View>
          <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
          <View style={styles.statItem}>
            <Text style={[styles.statValue, { color: colors.text }]}>{pace ?? '–'}</Text>
            <Text style={[styles.statLabel, { color: colors.muted }]}>{t('track.currentPace')}</Text>
          </View>
        </View>
      </View>

      {permissionError ? (
        <View style={[styles.banner, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="location-outline" size={18} color={colors.danger} />
          <Text style={[styles.bannerText, { color: colors.danger }]}>{permissionError}</Text>
        </View>
      ) : null}

      {saveError ? (
        <View style={[styles.banner, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="alert-circle" size={18} color={colors.danger} />
          <Text style={[styles.bannerText, { color: colors.danger }]}>{saveError}</Text>
        </View>
      ) : null}

      <View style={styles.mapWrap}>
        <RouteMap
          points={points}
          accentColor={colors.accent}
          showMarkers={status === 'finished'}
          label={t('track.mapWeb')}
          sublabel={t('track.pointsTracked', { count: points.length })}
        />
      </View>

      <View style={styles.controls}>
        {status === 'idle' || status === 'finished' ? (
          <Pressable
            style={({ pressed }) => [
              styles.mainButton,
              { backgroundColor: colors.accent },
              pressed && styles.pressed,
            ]}
            onPress={status === 'finished' ? handleReset : handleStart}
            accessibilityRole="button"
          >
            <Ionicons
              name={status === 'finished' ? 'refresh' : 'play'}
              size={20}
              color={colors.onAccent}
            />
            <Text style={[styles.mainButtonText, { color: colors.onAccent }]}>
              {status === 'finished' ? t('track.reset') : t('track.start')}
            </Text>
          </Pressable>
        ) : (
          <View style={styles.splitControls}>
            <Pressable
              style={({ pressed }) => [
                styles.secondaryButton,
                { borderColor: colors.border },
                pressed && styles.pressed,
              ]}
              onPress={status === 'tracking' ? handlePause : handleResume}
              accessibilityRole="button"
            >
              <Ionicons
                name={status === 'tracking' ? 'pause' : 'play'}
                size={18}
                color={colors.text}
              />
              <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
                {status === 'tracking' ? t('track.pause') : t('track.resume')}
              </Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.stopButton,
                { backgroundColor: colors.danger },
                pressed && styles.pressed,
              ]}
              onPress={handleStop}
              accessibilityRole="button"
            >
              <Ionicons name="stop" size={18} color="#ffffff" />
              <Text style={styles.stopButtonText}>{t('track.stop')}</Text>
            </Pressable>
          </View>
        )}
      </View>

      {status === 'finished' ? (
        <View style={styles.saveArea}>
          {!canSave ? (
            <Text style={[styles.hint, { color: colors.muted }]}>{t('track.tooShort')}</Text>
          ) : null}

          <Pressable
            style={({ pressed }) => [
              styles.saveButton,
              { backgroundColor: colors.accent },
              (!canSave || isSaving) && styles.disabled,
              pressed && styles.pressed,
            ]}
            onPress={handleSave}
            disabled={!canSave || isSaving}
            accessibilityRole="button"
          >
            {isSaving ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Ionicons name="checkmark" size={19} color={colors.onAccent} />
            )}
            <Text style={[styles.mainButtonText, { color: colors.onAccent }]}>
              {isSaving ? t('track.saving') : t('track.save')}
            </Text>
          </Pressable>

          {splits.length > 0 ? (
            <>
              <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('track.splits')}</Text>
              {splits.map((split) => (
                <View
                  key={split.km}
                  style={[styles.splitRow, { borderBottomColor: colors.border }]}
                >
                  <Text style={[styles.splitKm, { color: colors.muted }]}>
                    {t('track.km')} {split.km}
                  </Text>
                  <Text style={[styles.splitPace, { color: colors.text }]}>{split.pace}</Text>
                </View>
              ))}
            </>
          ) : null}
        </View>
      ) : (
        <Text style={[styles.hint, { color: colors.muted }]}>{t('track.hint')}</Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 },
  timerCard: { borderRadius: 20, borderWidth: 1, padding: 20, alignItems: 'center' },
  timer: { fontSize: 44, fontWeight: '700', letterSpacing: 1 },
  statsRow: { flexDirection: 'row', alignItems: 'center', marginTop: 16, width: '100%' },
  statItem: { flex: 1, alignItems: 'center' },
  statValue: { fontSize: 20, fontWeight: '700' },
  statLabel: { fontSize: 12, marginTop: 3, textAlign: 'center' },
  statDivider: { width: 1, height: 34 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 14,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  mapWrap: { marginTop: 16 },
  controls: { marginTop: 18 },
  mainButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    paddingVertical: 16,
  },
  mainButtonText: { fontSize: 16, fontWeight: '700' },
  splitControls: { flexDirection: 'row', gap: 12 },
  secondaryButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 16,
  },
  secondaryButtonText: { fontSize: 15, fontWeight: '700' },
  stopButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    paddingVertical: 16,
  },
  stopButtonText: { fontSize: 15, fontWeight: '700', color: '#ffffff' },
  saveArea: { marginTop: 18 },
  saveButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    paddingVertical: 16,
  },
  hint: { fontSize: 12, textAlign: 'center', marginTop: 14, lineHeight: 17 },
  sectionTitle: { fontSize: 16, fontWeight: '700', marginTop: 22, marginBottom: 8 },
  splitRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  splitKm: { fontSize: 14 },
  splitPace: { fontSize: 14, fontWeight: '600' },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.5 },
});
