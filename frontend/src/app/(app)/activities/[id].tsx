import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, StyleSheet, Text, View } from 'react-native';

import RouteMap from '@/components/RouteMap';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { formatDuration, formatPace, formatRunDate } from '@/lib/format';
import { ApiError, fetchActivity, fetchActivityRoute, type ActivityDetailData } from '@/services/api';

export default function ActivityDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const activityId = Array.isArray(params.id) ? params.id[0] : params.id;

  const { token } = useAuth();
  const { colors } = useTheme();
  const { t, language } = useI18n();

  const [activity, setActivity] = useState<ActivityDetailData | null>(null);
  const [points, setPoints] = useState<{ latitude: number; longitude: number }[]>([]);
  const [splits, setSplits] = useState<{ km: number; pace: string }[]>([]);
  const [routePrivate, setRoutePrivate] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const detail = await fetchActivity(token, activityId);
        if (!active) return;
        setActivity(detail);

        try {
          const route = await fetchActivityRoute(token, activityId);
          if (!active) return;
          setPoints(
            (route.routeGeoJSON?.coordinates ?? []).map(([longitude, latitude]) => ({
              latitude,
              longitude,
            }))
          );
          setSplits(route.splits);
        } catch (err) {
          if (err instanceof ApiError && err.status === 403) {
            setRoutePrivate(true);
          }
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error && err.message ? err.message : 'Request failed');
        }
      } finally {
        if (active) setIsLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [token, activityId]);

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
      </View>
    );
  }

  if (!activity) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <Text style={[styles.errorTitle, { color: colors.text }]}>{t('activity.errorTitle')}</Text>
        <Text style={[styles.errorBody, { color: colors.muted }]}>{error ?? ''}</Text>
      </View>
    );
  }

  const pace =
    activity.averagePace ??
    (activity.distanceKm > 0
      ? formatPace((activity.durationMinutes * 60) / activity.distanceKm)
      : '–');

  // Points are not stored per activity; the app awards 20 per kilometre.
  const earnedPoints = Math.floor(activity.distanceKm * 20);

  return (
    <PageFadeIn>
      <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      <Stack.Screen options={{ title: t('activity.title') }} />

      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.headerRow}>
          {activity.avatarUrl ? (
            <Image source={{ uri: activity.avatarUrl }} style={styles.avatar} />
          ) : (
            <View
              style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}
            >
              <Text style={[styles.avatarInitial, { color: colors.accent }]}>
                {activity.username.slice(0, 1).toUpperCase()}
              </Text>
            </View>
          )}
          <View style={styles.headerText}>
            <Text style={[styles.username, { color: colors.text }]} numberOfLines={1}>
              {activity.username}
            </Text>
            <Text style={[styles.date, { color: colors.muted }]}>
              {formatRunDate(activity.createdAt, language)}
            </Text>
          </View>
          <View style={[styles.pointsChip, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="star" size={13} color={colors.accent} />
            <Text style={[styles.pointsText, { color: colors.accent }]}>+{earnedPoints}</Text>
          </View>
        </View>

        <View style={styles.statsRow}>
          <View style={styles.statItem}>
            <Text style={[styles.statValue, { color: colors.text }]}>
              {activity.distanceKm.toFixed(2)}
            </Text>
            <Text style={[styles.statLabel, { color: colors.muted }]}>
              {t('dashboard.units.km')}
            </Text>
          </View>
          <View style={styles.statItem}>
            <Text style={[styles.statValue, { color: colors.text }]}>
              {formatDuration(activity.durationMinutes * 60)}
            </Text>
            <Text style={[styles.statLabel, { color: colors.muted }]}>{t('activity.duration')}</Text>
          </View>
          <View style={styles.statItem}>
            <Text style={[styles.statValue, { color: colors.text }]}>{pace}</Text>
            <Text style={[styles.statLabel, { color: colors.muted }]}>
              {t('dashboard.units.minPerKm')}
            </Text>
          </View>
        </View>
      </View>

      <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('activity.route')}</Text>

      {routePrivate ? (
        <View style={[styles.notice, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
          <Ionicons name="lock-closed-outline" size={16} color={colors.muted} />
          <Text style={[styles.noticeText, { color: colors.muted }]}>
            {t('activity.routePrivate')}
          </Text>
        </View>
      ) : points.length === 0 ? (
        <View style={[styles.notice, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
          <Ionicons name="map-outline" size={16} color={colors.muted} />
          <Text style={[styles.noticeText, { color: colors.muted }]}>
            {t('activity.noRoute')}
          </Text>
        </View>
      ) : (
        <RouteMap
          points={points}
          accentColor={colors.accent}
          showMarkers
          label={t('track.mapWeb')}
          sublabel={t('track.pointsTracked', { count: points.length })}
        />
      )}

      <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('activity.splits')}</Text>

      {splits.length === 0 ? (
        <Text style={[styles.emptyText, { color: colors.muted }]}>{t('activity.noSplits')}</Text>
      ) : (
        splits.map((split) => (
          <View key={split.km} style={[styles.splitRow, { borderBottomColor: colors.border }]}>
            <Text style={[styles.splitKm, { color: colors.muted }]}>
              {t('track.km')} {split.km}
            </Text>
            <Text style={[styles.splitPace, { color: colors.text }]}>
              {split.pace} {t('dashboard.units.minPerKm')}
            </Text>
          </View>
        ))
      )}
    </ScrollView>
      </PageFadeIn>
  );
}

const styles = StyleSheet.create({
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  errorTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  errorBody: { fontSize: 13, textAlign: 'center', marginTop: 8 },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 },
  card: { borderRadius: 18, borderWidth: 1, padding: 16 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 40, height: 40, borderRadius: 20 },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 16, fontWeight: '700' },
  headerText: { flex: 1 },
  username: { fontSize: 15, fontWeight: '700' },
  date: { fontSize: 12, marginTop: 2 },
  pointsChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  pointsText: { fontSize: 12, fontWeight: '700' },
  statsRow: { flexDirection: 'row', marginTop: 18 },
  statItem: { flex: 1, alignItems: 'center' },
  statValue: { fontSize: 18, fontWeight: '700' },
  statLabel: { fontSize: 11, marginTop: 3 },
  sectionTitle: { fontSize: 16, fontWeight: '700', marginTop: 24, marginBottom: 10 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    padding: 14,
  },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  splitRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  splitKm: { fontSize: 14 },
  splitPace: { fontSize: 14, fontWeight: '600' },
  emptyText: { fontSize: 13 },
});
