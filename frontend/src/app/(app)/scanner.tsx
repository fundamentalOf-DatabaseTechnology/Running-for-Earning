import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import type { ThemeColors } from '@/lib/theme';
import { ApiError, fetchEvents, scanUser, type EventSummary, type ScanResult } from '@/services/api';

const ID_PATTERN = /^[a-fA-F0-9]{24}$/;

export default function ScannerScreen() {
  const { token, user } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [permission, requestPermission] = useCameraPermissions();
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [isLoadingEvents, setIsLoadingEvents] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const [manualId, setManualId] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Scanning fires continuously; this guard keeps one scan in flight.
  const scanLock = useRef(false);

  const ownEvents = useMemo(() => {
    if (!user) return [];
    return user.role === 'admin'
      ? events
      : events.filter((event) => event.creatorUsername === user.username);
  }, [events, user]);

  const loadEvents = useCallback(async () => {
    try {
      const next = await fetchEvents(token);
      setEvents(next);
      setEventsError(null);
    } catch (err) {
      setEventsError(err instanceof Error && err.message ? err.message : t('scanner.eventsError'));
    } finally {
      setIsLoadingEvents(false);
    }
  }, [token, t]);

  useEffect(() => {
    let active = true;

    fetchEvents(token)
      .then((next) => {
        if (!active) return;
        setEvents(next);
        setEventsError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setEventsError(err instanceof Error && err.message ? err.message : t('scanner.eventsError'));
      })
      .finally(() => {
        if (!active) return;
        setIsLoadingEvents(false);
      });

    return () => {
      active = false;
    };
  }, [token, t]);

  // A single-event organizer gets that event preselected without an effect.
  const activeEventId = selectedEventId ?? (ownEvents.length === 1 ? ownEvents[0].id : null);

  const checkIn = useCallback(
    async (scannedUserId: string) => {
      const clean = scannedUserId.trim();

      if (!ID_PATTERN.test(clean)) {
        setError(t('scanner.invalidCode'));
        return;
      }

      if (!activeEventId) {
        setError(t('scanner.pickEvent'));
        return;
      }

      if (scanLock.current) return;

      scanLock.current = true;
      setIsScanning(true);
      setError(null);

      try {
        setResult(await scanUser(token, clean, activeEventId));
        setManualId('');
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setError(t('scanner.alreadyCheckedIn'));
        } else if (err instanceof ApiError && err.status === 403) {
          setError(t('scanner.notYourEvent'));
        } else if (err instanceof ApiError && err.status === 404) {
          setError(t('scanner.unknownUser'));
        } else {
          setError(err instanceof Error && err.message ? err.message : t('scanner.error'));
        }
      } finally {
        scanLock.current = false;
        setIsScanning(false);
      }
    },
    [activeEventId, t, token]
  );

  const canScan = Boolean(activeEventId) && !isScanning;

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {isLoadingEvents ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={[styles.loadingText, { color: colors.muted }]}>
            {t('scanner.loadingEvents')}
          </Text>
        </View>
      ) : ownEvents.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Ionicons name="calendar-outline" size={24} color={colors.muted} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>{t('scanner.noEvents')}</Text>
          <Text style={[styles.emptyBody, { color: colors.muted }]}>
            {eventsError ?? t('scanner.noEventsHint')}
          </Text>
          <Pressable onPress={() => loadEvents()} accessibilityRole="button">
            <Text style={[styles.linkText, { color: colors.accent }]}>{t('scanner.retry')}</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Text style={[styles.sectionTitle, { color: colors.muted }]}>
            {t('scanner.event')}
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
            {ownEvents.map((event) => {
              const selected = activeEventId === event.id;

              return (
                <PressableScale
                  key={event.id}
                  scaleTo={0.95}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: selected ? colors.accentSoft : colors.cardMuted,
                      borderColor: selected ? colors.accent : colors.border,
                    },
                  ]}
                  onPress={() => {
                    setSelectedEventId(event.id);
                    setError(null);
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                >
                  <Text
                    style={[styles.chipText, { color: selected ? colors.accent : colors.muted }]}
                    numberOfLines={1}
                  >
                    {event.title}
                  </Text>
                </PressableScale>
              );
            })}
          </ScrollView>

          <CameraPanel
            canScan={canScan}
            colors={colors}
            isScanning={isScanning}
            onScan={checkIn}
            permission={permission}
            requestPermission={requestPermission}
            t={t}
          />

          {error ? (
            <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
              <Ionicons name="alert-circle" size={16} color={colors.danger} />
              <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{error}</Text>
            </View>
          ) : null}

          <View style={[styles.manualCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.manualLabel, { color: colors.muted }]}>
              {t('scanner.manual')}
            </Text>
            <View style={styles.manualRow}>
              <TextInput
                style={[
                  styles.manualInput,
                  { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
                ]}
                value={manualId}
                onChangeText={setManualId}
                placeholder={t('scanner.manualPlaceholder')}
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={t('scanner.manual')}
              />
              <PressableScale
                scaleTo={0.95}
                style={[
                  styles.manualButton,
                  { backgroundColor: colors.accent },
                  (!canScan || manualId.trim().length === 0) && styles.disabled,
                ]}
                onPress={() => checkIn(manualId)}
                disabled={!canScan || manualId.trim().length === 0}
                accessibilityRole="button"
              >
                <Ionicons name="checkmark" size={18} color={colors.onAccent} />
              </PressableScale>
            </View>
          </View>
        </>
      )}

      {result ? (
        <FadeIn style={styles.resultWrap}>
          <View style={[styles.resultCard, { backgroundColor: colors.accentSoft, borderColor: colors.accent }]}>
            <Ionicons name="checkmark-circle" size={30} color={colors.accent} />
            <Text style={[styles.resultTitle, { color: colors.accent }]}>
              {t('scanner.checkedIn', { username: result.user.username })}
            </Text>
            <Text style={[styles.resultBadge, { color: colors.accent }]}>
              {t('scanner.awarded', { badge: result.badge.name })}
            </Text>
            <Text style={[styles.resultMeta, { color: colors.muted }]}>
              {result.event.title}
            </Text>
            <PressableScale
              scaleTo={0.96}
              style={[styles.resultButton, { backgroundColor: colors.accent }]}
              onPress={() => setResult(null)}
              accessibilityRole="button"
            >
              <Text style={[styles.resultButtonText, { color: colors.onAccent }]}>
                {t('scanner.scanNext')}
              </Text>
            </PressableScale>
          </View>
        </FadeIn>
      ) : null}
    </ScrollView>
  );
}

type CameraPanelProps = {
  canScan: boolean;
  colors: ThemeColors;
  isScanning: boolean;
  onScan: (data: string) => void;
  permission: ReturnType<typeof useCameraPermissions>[0];
  requestPermission: ReturnType<typeof useCameraPermissions>[1];
  t: (key: string, options?: Record<string, string | number>) => string;
};

/** Camera preview with permission + web fallbacks. */
function CameraPanel({
  canScan,
  colors,
  isScanning,
  onScan,
  permission,
  requestPermission,
  t,
}: CameraPanelProps) {
  const [cameraFailed, setCameraFailed] = useState(false);

  if (Platform.OS === 'web' || cameraFailed) {
    return (
      <View style={[styles.cameraFallback, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
        <Ionicons name="qr-code-outline" size={34} color={colors.muted} />
        <Text style={[styles.fallbackText, { color: colors.muted }]}>
          {t(cameraFailed ? 'scanner.cameraUnavailable' : 'scanner.webHint')}
        </Text>
      </View>
    );
  }

  if (!permission) {
    return (
      <View style={[styles.cameraFallback, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
        <ActivityIndicator size="small" color={colors.accent} />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={[styles.cameraFallback, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
        <Ionicons name="camera-outline" size={30} color={colors.muted} />
        <Text style={[styles.fallbackText, { color: colors.muted }]}>{t('scanner.permission')}</Text>
        <PressableScale
          scaleTo={0.96}
          style={[styles.permissionButton, { backgroundColor: colors.accent }]}
          onPress={requestPermission}
          accessibilityRole="button"
        >
          <Text style={[styles.permissionText, { color: colors.onAccent }]}>
            {t('scanner.grant')}
          </Text>
        </PressableScale>
      </View>
    );
  }

  return (
    <View style={[styles.cameraWrap, { borderColor: colors.border }]}>
      <CameraView
        style={styles.camera}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onMountError={() => setCameraFailed(true)}
        onBarcodeScanned={canScan ? ({ data }) => onScan(data) : undefined}
      />
      <View style={styles.scanOverlay} pointerEvents="none">
        <View style={[styles.scanFrame, { borderColor: colors.accent }]} />
      </View>

      {isScanning ? (
        <View style={styles.scanBusy}>
          <ActivityIndicator color="#ffffff" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 20,
    justifyContent: 'center',
  },
  loadingText: { fontSize: 13 },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  chipRow: {
    gap: 8,
    paddingBottom: 14,
  },
  chip: {
    borderRadius: 999,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 14,
    maxWidth: 220,
  },
  chipText: { fontSize: 13, fontWeight: '600' },
  cameraWrap: {
    borderRadius: 20,
    borderWidth: 1,
    overflow: 'hidden',
    height: 280,
    backgroundColor: '#000000',
  },
  camera: { flex: 1 },
  scanOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanFrame: {
    width: 180,
    height: 180,
    borderRadius: 18,
    borderWidth: 2,
  },
  scanBusy: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 14,
  },
  inlineErrorText: { flex: 1, fontSize: 13 },
  cameraFallback: {
    borderRadius: 20,
    borderWidth: 1,
    height: 200,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 24,
  },
  fallbackText: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
  permissionButton: {
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 18,
    marginTop: 4,
  },
  permissionText: { fontSize: 13, fontWeight: '700' },
  manualCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginTop: 16,
  },
  manualLabel: { fontSize: 12, fontWeight: '600', marginBottom: 8 },
  manualRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  manualInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 13,
  },
  manualButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.5 },
  resultWrap: { marginTop: 20 },
  resultCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
    gap: 6,
  },
  resultTitle: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
  resultBadge: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
  resultMeta: { fontSize: 12 },
  resultButton: {
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 24,
    marginTop: 10,
  },
  resultButtonText: { fontSize: 14, fontWeight: '700' },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 15, fontWeight: '700' },
  emptyBody: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
  linkText: { fontSize: 13, fontWeight: '700', marginTop: 4 },
});
