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
import { SafeAreaView } from 'react-native-safe-area-context';

import { PressableScale } from '@/components/animations';
import { GlassCard } from '@/components/GlassCard';
import RouteMap from '@/components/RouteMap';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { formatPace } from '@/lib/format';
import {
  computeSplits,
  currentPace,
  formatTimer,
  totalDistanceKm,
  type LatLng,
  type TrackedPoint,
} from '@/lib/geo';
import {
  getCurrentPosition,
  requestLocationPermission,
  watchPosition,
  type PositionWatcher,
} from '@/lib/location';
import { logActivity } from '@/services/api';

type Status = 'idle' | 'tracking' | 'paused' | 'finished';

const STATUS_KEY: Record<Status, string> = {
  idle: 'track.statusReady',
  tracking: 'track.statusTracking',
  paused: 'track.statusPaused',
  finished: 'track.statusFinished',
};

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
  const [currentPosition, setCurrentPosition] = useState<LatLng | null>(null);
  const [centerSignal, setCenterSignal] = useState(0);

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

  // Show where the runner is before (and without) pressing Start.
  useEffect(() => {
    let active = true;

    getCurrentPosition()
      .then((fix) => {
        if (!active || !fix) return;
        setCurrentPosition(fix);
        setCenterSignal((signal) => signal + 1);
      })
      .catch(() => {
        // Denied or unavailable — Start surfaces the permission banner.
      });

    return () => {
      active = false;
    };
  }, []);

  /**
   * Starts the GPS watcher and reports whether it is live. The caller owns the
   * status and the timer, so a refusal can never leave the clock running behind
   * a "Ready" pill.
   */
  const startWatching = async (): Promise<boolean> => {
    const granted = await requestLocationPermission();

    if (!granted) {
      setPermissionError(t('track.permissionDenied'));
      return false;
    }

    setPermissionError(null);
    stopWatching();

    try {
      subscription.current = await watchPosition((sample) => {
        setPoints((previous) => [...previous, sample]);
        setCurrentPosition({ latitude: sample.latitude, longitude: sample.longitude });
      });
      return true;
    } catch {
      setPermissionError(t('track.permissionDenied'));
      return false;
    }
  };

  const startTimer = () => {
    stopTimer();
    timer.current = setInterval(() => {
      elapsedRef.current += 1;
      setElapsed(elapsedRef.current);
    }, 1000);
  };

  /**
   * Shared by Start and Resume: the timer only keeps running while the watcher
   * is live. On refusal the clock is rewound and the previous status restored,
   * so a denied permission during Resume returns to Paused (not Ready, which
   * would hide the Stop/Save path for the samples already recorded).
   */
  const beginTracking = async (fallback: Status) => {
    const resumeFrom = elapsedRef.current;

    setStatus('tracking');
    startTimer();

    if (await startWatching()) return;

    stopTimer();
    elapsedRef.current = resumeFrom;
    setElapsed(resumeFrom);
    setStatus(fallback);
  };

  const handleStart = () => beginTracking('idle');

  const handlePause = () => {
    setStatus('paused');
    stopTimer();
    stopWatching();
  };

  const handleResume = () => beginTracking('paused');

  const handleStop = () => {
    stopTimer();
    stopWatching();
    setStatus('finished');
  };

  const handleLocate = async () => {
    const fix = await getCurrentPosition();

    if (!fix) {
      setPermissionError(t('track.permissionDenied'));
      return;
    }

    setPermissionError(null);
    setCurrentPosition(fix);
    setCenterSignal((signal) => signal + 1);
  };

  const distanceKm = totalDistanceKm(points);
  const pace = currentPace(points);
  const splits = computeSplits(points);
  const canSave = status === 'finished' && distanceKm > 0.01;

  // Pace over the whole run, not the 30-second live window: the server stores
  // whatever we send and the activity page shows it as this run's average.
  const averagePace =
    distanceKm > 0 && elapsed > 0 ? formatPace(elapsed / distanceKm) : undefined;

  const handleSave = async () => {
    if (!canSave || isSaving) return;

    setIsSaving(true);
    setSaveError(null);

    try {
      await logActivity(token, {
        distanceKm: Math.round(distanceKm * 100) / 100,
        // Fractional minutes: rounding 89 s up to "1 min" would claim a pace
        // faster than the distance-tiered anti-cheat floor allows.
        durationMinutes: Math.max(0.01, Math.round((elapsed / 60) * 100) / 100),
        averagePace,
        routeGeoJSON: {
          type: 'LineString',
          coordinates: points.map((point) => [point.longitude, point.latitude]),
        },
        splits,
      });
    } catch (err) {
      setSaveError(err instanceof Error && err.message ? err.message : t('track.genericError'));
      setIsSaving(false);
      return;
    }

    setIsSaving(false);

    // A deep link or a page reload has no history entry, and `back()` would be
    // a no-op that leaves the button stuck on "Saving…" after a successful save.
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(app)/(tabs)');
    }
  };

  const handleReset = () => {
    setPoints([]);
    elapsedRef.current = 0;
    setElapsed(0);
    setStatus('idle');
    setSaveError(null);
  };

  const isRunning = status === 'tracking' || status === 'paused';

  return (
    <View style={styles.screen}>
      <RouteMap
        points={points}
        accentColor={colors.accent}
        showMarkers={status === 'finished'}
        fill
        currentPosition={currentPosition}
        centerSignal={centerSignal}
        label={t('track.mapWeb')}
        sublabel={t('track.pointsTracked', { count: points.length })}
      />

      <SafeAreaView style={styles.overlay} edges={['top', 'bottom']} pointerEvents="box-none">
        <View style={styles.topRow} pointerEvents="box-none">
          <PressableScale
            scaleTo={0.92}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel={t('track.back')}
          >
            <GlassCard radius={999} style={styles.roundButton} contentStyle={styles.roundContent}>
              <Ionicons name="chevron-back" size={22} color={colors.text} />
            </GlassCard>
          </PressableScale>

          <GlassCard radius={999} contentStyle={styles.statusPill}>
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor:
                    status === 'tracking'
                      ? colors.danger
                      : status === 'finished'
                        ? colors.accent
                        : colors.muted,
                },
              ]}
            />
            <Text style={[styles.statusText, { color: colors.text }]}>
              {t(STATUS_KEY[status])}
            </Text>
          </GlassCard>
        </View>

        <View style={styles.spacer} pointerEvents="none" />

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

        <GlassCard style={styles.statsCard} contentStyle={styles.statsContent}>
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
              <Text style={[styles.statLabel, { color: colors.muted }]}>
                {t('track.currentPace')}
              </Text>
            </View>
          </View>

          <View style={[styles.locationRow, { borderTopColor: colors.border }]}>
            <Ionicons name="navigate" size={14} color={colors.accent} />
            <View style={styles.locationBody}>
              <Text style={[styles.locationLabel, { color: colors.muted }]}>
                {t('track.currentLocation')}
              </Text>
              <Text style={[styles.locationValue, { color: colors.text }]} numberOfLines={1}>
                {currentPosition
                  ? `${currentPosition.latitude.toFixed(5)}, ${currentPosition.longitude.toFixed(5)}`
                  : t('track.waitingGps')}
              </Text>
            </View>
            <Pressable
              onPress={handleLocate}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('track.locate')}
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <Ionicons name="locate-outline" size={17} color={colors.accent} />
            </Pressable>
          </View>
        </GlassCard>

        {status === 'idle' ? (
          <>
            <Pressable
              style={({ pressed }) => [
                styles.primaryButton,
                { backgroundColor: colors.accent },
                pressed && styles.pressed,
              ]}
              onPress={handleStart}
              accessibilityRole="button"
            >
              <Ionicons name="play" size={20} color={colors.onAccent} />
              <Text style={[styles.primaryText, { color: colors.onAccent }]}>
                {t('track.start')}
              </Text>
            </Pressable>
            <Text style={[styles.hint, { color: colors.muted }]}>{t('track.hint')}</Text>
          </>
        ) : null}

        {isRunning ? (
          <View style={styles.splitControls}>
            <Pressable
              style={({ pressed }) => [
                styles.secondaryButton,
                { backgroundColor: colors.card, borderColor: colors.border },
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
              <Text style={[styles.secondaryText, { color: colors.text }]}>
                {status === 'tracking' ? t('track.pause') : t('track.resume')}
              </Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.stopButton,
                { backgroundColor: colors.danger, shadowColor: colors.shadow },
                pressed && styles.pressed,
              ]}
              onPress={handleStop}
              accessibilityRole="button"
            >
              <Ionicons name="stop" size={18} color={colors.onAccent} />
              <Text style={[styles.secondaryText, { color: colors.onAccent }]}>
                {t('track.stop')}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {status === 'finished' ? (
          <>
            {splits.length > 0 ? (
              <GlassCard style={styles.splitsCard} contentStyle={styles.splitsContent}>
                <Text style={[styles.splitsTitle, { color: colors.text }]}>
                  {t('track.splits')}
                </Text>
                <ScrollView style={styles.splitsScroll} nestedScrollEnabled>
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
                </ScrollView>
              </GlassCard>
            ) : null}

            {canSave && distanceKm < 1 ? (
              <Text style={[styles.hint, { color: colors.muted }]}>{t('track.sprintDetected')}</Text>
            ) : null}

            {!canSave ? (
              <Text style={[styles.hint, { color: colors.muted }]}>{t('track.tooShort')}</Text>
            ) : null}

            <View style={styles.splitControls}>
              <Pressable
                style={({ pressed }) => [
                  styles.secondaryButton,
                  { backgroundColor: colors.card, borderColor: colors.border },
                  pressed && styles.pressed,
                ]}
                onPress={handleReset}
                accessibilityRole="button"
              >
                <Ionicons name="refresh" size={18} color={colors.text} />
                <Text style={[styles.secondaryText, { color: colors.text }]}>
                  {t('track.reset')}
                </Text>
              </Pressable>

              <Pressable
                style={({ pressed }) => [
                  styles.primaryButton,
                  styles.saveButton,
                  { backgroundColor: colors.accent, shadowColor: colors.shadow },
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
                <Text style={[styles.primaryText, { color: colors.onAccent }]}>
                  {isSaving ? t('track.saving') : t('track.save')}
                </Text>
              </Pressable>
            </View>
          </>
        ) : null}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  overlay: { flex: 1, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  roundButton: { width: 44, height: 44 },
  roundContent: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { fontSize: 12, fontWeight: '700' },
  spacer: { flex: 1 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  statsCard: { marginBottom: 12 },
  statsContent: { padding: 16, alignItems: 'center' },
  timer: { fontSize: 40, fontWeight: '700', letterSpacing: 1 },
  statsRow: { flexDirection: 'row', alignItems: 'center', marginTop: 12, alignSelf: 'stretch' },
  statItem: { flex: 1, alignItems: 'center' },
  statValue: { fontSize: 20, fontWeight: '700' },
  statLabel: { fontSize: 12, marginTop: 3, textAlign: 'center' },
  statDivider: { width: 1, height: 34 },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'stretch',
    marginTop: 14,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  locationBody: { flex: 1 },
  locationLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  locationValue: { fontSize: 13, marginTop: 1, fontVariant: ['tabular-nums'] },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    paddingVertical: 16,
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
    elevation: 4,
  },
  primaryText: { fontSize: 16, fontWeight: '700' },
  secondaryButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 16,
  },
  secondaryText: { fontSize: 15, fontWeight: '700' },
  stopButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    paddingVertical: 16,
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
    elevation: 4,
  },
  splitControls: { flexDirection: 'row', gap: 12 },
  saveButton: { flex: 1, paddingVertical: 16 },
  splitsCard: { marginBottom: 12 },
  splitsContent: { padding: 14 },
  splitsTitle: { fontSize: 15, fontWeight: '700', marginBottom: 6 },
  splitsScroll: { maxHeight: 132 },
  splitRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  splitKm: { fontSize: 13 },
  splitPace: { fontSize: 13, fontWeight: '600' },
  hint: { fontSize: 12, textAlign: 'center', marginVertical: 10, lineHeight: 17 },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.5 },
});
