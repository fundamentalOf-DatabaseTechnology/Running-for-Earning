import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { useNotifications } from '@/context/NotificationContext';
import { PageFadeIn, PressableScale } from '@/components/animations';
import { formatDistance, formatDuration, formatPace, formatRunDate } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import {
  fetchRecentActivities,
  fetchRunnerStats,
  type RecentActivity,
  type RunnerStats,
} from '@/services/api';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const EMPTY_STATS: RunnerStats = {
  totalRuns: 0,
  totalDistanceKm: 0,
  totalTimeMinutes: 0,
};

export default function RunnerDashboardScreen() {
  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();
  const { unreadCount } = useNotifications();

  const [stats, setStats] = useState<RunnerStats | null>(null);
  const [points, setPoints] = useState(0);
  const [activities, setActivities] = useState<RecentActivity[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchDashboard = useCallback(
    () =>
      Promise.all([fetchRunnerStats(token), fetchRecentActivities(token)]),
    [token]
  );

  // Refetching on focus keeps the dashboard current after logging a run
  // (the modal closes back to this screen) or switching tabs.
  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchDashboard()
        .then(([statsResponse, recent]) => {
          if (!active) return;
          setStats(statsResponse.stats);
          setPoints(statsResponse.points);
          setActivities(recent);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setError(err instanceof Error && err.message ? err.message : 'Request failed');
        })
        .finally(() => {
          if (!active) return;
          setIsLoading(false);
        });

      return () => {
        active = false;
      };
    }, [fetchDashboard])
  );

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      setError(null);

      try {
        const [statsResponse, recent] = await fetchDashboard();
        setStats(statsResponse.stats);
        setPoints(statsResponse.points);
        setActivities(recent);
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Request failed');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [fetchDashboard]
  );

  const summary = stats ?? EMPTY_STATS;
  const hasDistance = summary.totalDistanceKm > 0;

  const statCards: { key: string; label: string; value: string; icon: IoniconName }[] =
    useMemo(
      () => [
        {
          key: 'distance',
          label: t('dashboard.stats.totalDistance'),
          value: `${formatDistance(summary.totalDistanceKm)} ${t('dashboard.units.km')}`,
          icon: 'map-outline',
        },
        {
          key: 'runs',
          label: t('dashboard.stats.totalRuns'),
          value: String(summary.totalRuns),
          icon: 'repeat-outline',
        },
        {
          key: 'pace',
          label: t('dashboard.stats.avgPace'),
          value: hasDistance
            ? formatPace((summary.totalTimeMinutes * 60) / summary.totalDistanceKm)
            : '–',
          icon: 'speedometer-outline',
        },
        {
          key: 'time',
          label: t('dashboard.stats.totalTime'),
          value: formatDuration(summary.totalTimeMinutes * 60),
          icon: 'time-outline',
        },
      ],
      [t, summary, hasDistance]
    );

  if (isLoading) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.centeredText, { color: colors.muted }]}>
            {t('dashboard.loading')}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error && !stats) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <View style={styles.centered}>
          <View style={[styles.errorIcon, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
          </View>
          <Text style={[styles.errorTitle, { color: colors.text }]}>
            {t('dashboard.errorTitle')}
          </Text>
          <Text style={[styles.centeredText, { color: colors.muted }]}>{error}</Text>
          <Pressable
            style={({ pressed }) => [
              styles.retryButton,
              { backgroundColor: colors.accent },
              pressed && styles.pressed,
            ]}
            onPress={() => load()}
            accessibilityRole="button"
          >
            <Text style={[styles.retryText, { color: colors.onAccent }]}>
              {t('dashboard.retry')}
            </Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <PageFadeIn>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => load('refresh')}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
          <View style={styles.headerRow}>
          <Text style={[styles.greeting, styles.greetingFlex, { color: colors.text }]} numberOfLines={1}>
            {t('dashboard.greeting', { name: user?.username ?? '' })}
          </Text>
          <PressableScale
            scaleTo={0.92}
            style={[
              styles.bellButton,
              { backgroundColor: colors.accentSoft, borderColor: colors.border },
            ]}
            onPress={() => router.push('/(app)/notifications')}
            accessibilityRole="button"
            accessibilityLabel={
              unreadCount > 0
                ? t('notifications.bellWithCount', { count: unreadCount })
                : t('notifications.title')
            }
          >
            <Ionicons name="notifications-outline" size={19} color={colors.accent} />
            {unreadCount > 0 ? (
              <View style={[styles.bellBadge, { backgroundColor: colors.danger }]}>
                <Text style={styles.bellBadgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
              </View>
            ) : null}
          </PressableScale>
          <PressableScale
            scaleTo={0.92}
            style={[
              styles.avatarButton,
              { backgroundColor: colors.accentSoft, borderColor: colors.border },
            ]}
            onPress={() => router.push(`/(app)/profile/${user?.id ?? user?._id ?? ''}`)}
            accessibilityRole="button"
            accessibilityLabel={t('dashboard.myProfile')}
          >
            {user?.avatarUrl ? (
              <Image source={{ uri: user.avatarUrl }} style={styles.avatarImage} />
            ) : (
              <Text style={[styles.avatarInitial, { color: colors.accent }]}>
                {(user?.username ?? '?').slice(0, 1).toUpperCase()}
              </Text>
            )}
          </PressableScale>
          <View
            style={[styles.pointsBadge, { backgroundColor: colors.accentSoft }]}
            accessibilityLabel={`${points} ${t('dashboard.points')}`}
          >
            <Ionicons name="star" size={16} color={colors.accent} />
            <View>
              <Text style={[styles.pointsValue, { color: colors.accent }]}>{points}</Text>
              <Text style={[styles.pointsLabel, { color: colors.accent }]}>
                {t('dashboard.points')}
              </Text>
            </View>
          </View>
        </View>
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          {t('dashboard.subtitle')}
        </Text>

        <View style={styles.statGrid}>
          {statCards.map((stat) => (
            <View
              key={stat.key}
              style={[styles.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              <View style={[styles.statIcon, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name={stat.icon} size={18} color={colors.accent} />
              </View>
              <Text style={[styles.statValue, { color: colors.text }]}>{stat.value}</Text>
              <Text style={[styles.statLabel, { color: colors.muted }]}>{stat.label}</Text>
            </View>
          ))}
        </View>

        {error ? (
          <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
            <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{error}</Text>
          </View>
        ) : null}

        <PressableScale
          style={({ pressed }) => [
            styles.clubsCard,
            { backgroundColor: colors.card, borderColor: colors.border },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/events')}
          accessibilityRole="button"
        >
          <View style={[styles.clubsIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="calendar-outline" size={20} color={colors.accent} />
          </View>
          <View style={styles.clubsText}>
            <Text style={[styles.clubsTitle, { color: colors.text }]}>{t('events.title')}</Text>
            <Text style={[styles.clubsSubtitle, { color: colors.muted }]}>
              {t('events.emptyHint')}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        </PressableScale>

        <PressableScale
          style={({ pressed }) => [
            styles.clubsCard,
            { backgroundColor: colors.card, borderColor: colors.border },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/clubs')}
          accessibilityRole="button"
        >
          <View style={[styles.clubsIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="people-outline" size={20} color={colors.accent} />
          </View>
          <View style={styles.clubsText}>
            <Text style={[styles.clubsTitle, { color: colors.text }]}>{t('clubs.title')}</Text>
            <Text style={[styles.clubsSubtitle, { color: colors.muted }]}>{t('clubs.discover')}</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.muted} />
        </PressableScale>

        <View style={styles.actionRow}>
          <PressableScale
            scaleTo={0.95}
            style={({ pressed }) => [
              styles.actionTile,
              { backgroundColor: colors.card, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
            onPress={() => router.push('/(app)/achievements')}
            accessibilityRole="button"
          >
            <View style={[styles.actionIcon, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="ribbon-outline" size={19} color={colors.accent} />
            </View>
            <Text style={[styles.actionText, { color: colors.text }]} numberOfLines={1}>
              {t('achievements.title')}
            </Text>
          </PressableScale>

          <PressableScale
            scaleTo={0.95}
            style={({ pressed }) => [
              styles.actionTile,
              { backgroundColor: colors.card, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
            onPress={() => router.push('/(app)/my-qr')}
            accessibilityRole="button"
          >
            <View style={[styles.actionIcon, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="qr-code-outline" size={19} color={colors.accent} />
            </View>
            <Text style={[styles.actionText, { color: colors.text }]} numberOfLines={1}>
              {t('myQr.button')}
            </Text>
          </PressableScale>
        </View>

        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          {t('dashboard.recentRuns')}
        </Text>

        {activities.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              {t('dashboard.emptyRuns')}
            </Text>
          </View>
        ) : (
          activities.map((activity) => (
            <RunRow key={activity._id} activity={activity} colors={colors} />
          ))
        )}
      </ScrollView>
      </PageFadeIn>

      <View style={styles.fabColumn}>
        <PressableScale
          style={({ pressed }) => [
            styles.fabSecondary,
            { backgroundColor: colors.card, borderColor: colors.border },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/track-run')}
          accessibilityRole="button"
          accessibilityLabel={t('track.title')}
        >
          <Ionicons name="navigate" size={18} color={colors.accent} />
          <Text style={[styles.fabSecondaryText, { color: colors.accent }]}>
            {t('track.start')}
          </Text>
        </PressableScale>

        <PressableScale
          style={({ pressed }) => [
            styles.fab,
            { backgroundColor: colors.accent, shadowColor: colors.shadow },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/log-run')}
          accessibilityRole="button"
          accessibilityLabel={t('dashboard.logRun')}
        >
          <Ionicons name="add" size={22} color={colors.onAccent} />
          <Text style={[styles.fabText, { color: colors.onAccent }]}>{t('dashboard.logRun')}</Text>
        </PressableScale>
      </View>
    </SafeAreaView>
  );
}

type RunRowProps = {
  activity: RecentActivity;
  colors: ThemeColors;
};

function RunRow({ activity, colors }: RunRowProps) {
  const { t, language } = useI18n();

  const pace =
    activity.averagePace ||
    (activity.distanceKm > 0
      ? formatPace((activity.durationMinutes * 60) / activity.distanceKm)
      : '–');

  return (
    <PressableScale
      style={({ pressed }) => [
        styles.runCard,
        { backgroundColor: colors.card, borderColor: colors.border },
        pressed && styles.pressed,
      ]}
      onPress={() => router.push(`/(app)/activities/${activity._id}`)}
      accessibilityRole="button"
    >
      <View style={[styles.runIcon, { backgroundColor: colors.accentSoft }]}>
        <Ionicons name="walk-outline" size={20} color={colors.accent} />
      </View>

      <View style={styles.runInfo}>
        <Text style={[styles.runDate, { color: colors.text }]}>
          {formatRunDate(activity.createdAt, language)}
        </Text>
        <Text style={[styles.runMeta, { color: colors.muted }]}>
          {`${formatDistance(activity.distanceKm)} km · ${formatDuration(
            activity.durationMinutes * 60
          )}`}
        </Text>
      </View>

      <View style={styles.runPace}>
        <Text style={[styles.runPaceValue, { color: colors.text }]}>{pace}</Text>
        <Text style={[styles.runPaceUnit, { color: colors.muted }]}>
          {t('dashboard.units.minPerKm')}
        </Text>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  centeredText: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: 12,
    lineHeight: 20,
  },
  errorIcon: {
    width: 64,
    height: 64,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  errorTitle: {
    fontSize: 20,
    fontWeight: '700',
  },
  retryButton: {
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 28,
    marginTop: 20,
  },
  retryText: {
    fontSize: 15,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.8,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 108,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  greetingFlex: {
    flex: 1,
  },
  avatarButton: {
    width: 38,
    height: 38,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  bellButton: {
    width: 38,
    height: 38,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellBadge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 17,
    height: 17,
    borderRadius: 999,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellBadgeText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#ffffff',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
  },
  avatarInitial: {
    fontSize: 16,
    fontWeight: '800',
  },  pointsBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  pointsValue: {
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 20,
  },
  pointsLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  fabColumn: {
    position: 'absolute',
    right: 20,
    bottom: 20,
    alignItems: 'flex-end',
    gap: 10,
  },
  fab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingVertical: 14,
    paddingHorizontal: 18,
    shadowOpacity: 0.3,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  fabSecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    borderWidth: 1,
    paddingVertical: 11,
    paddingHorizontal: 16,
  },
  fabSecondaryText: {
    fontSize: 14,
    fontWeight: '700',
  },
  fabText: {
    fontSize: 15,
    fontWeight: '700',
  },
  greeting: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 14,
    marginTop: 4,
    marginBottom: 20,
  },
  statGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  statCard: {
    flexGrow: 1,
    flexBasis: '46%',
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
  },
  statIcon: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  statValue: {
    fontSize: 20,
    fontWeight: '700',
  },
  statLabel: {
    fontSize: 12,
    marginTop: 2,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 16,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 13,
  },
  clubsCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginTop: 20,
  },
  clubsIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clubsText: {
    flex: 1,
  },
  clubsTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  clubsSubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 4,
  },
  actionTile: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  actionIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginTop: 28,
    marginBottom: 12,
  },
  runCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginBottom: 10,
    gap: 12,
  },
  runIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  runInfo: {
    flex: 1,
  },
  runDate: {
    fontSize: 15,
    fontWeight: '600',
  },
  runMeta: {
    fontSize: 13,
    marginTop: 2,
  },
  runPace: {
    alignItems: 'flex-end',
  },
  runPaceValue: {
    fontSize: 15,
    fontWeight: '700',
  },
  runPaceUnit: {
    fontSize: 11,
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
  },
});
