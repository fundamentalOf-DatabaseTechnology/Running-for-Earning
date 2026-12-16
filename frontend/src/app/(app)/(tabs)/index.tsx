import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react';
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
import Svg, { Circle } from 'react-native-svg';

import { FadeIn, PageFadeIn, PressableScale } from '@/components/animations';
import { AlertModal } from '@/components/AlertModal';
import { GlassCard } from '@/components/GlassCard';
import { useNotifications } from '@/context/NotificationContext';
import { useRunStatus } from '@/context/RunStatusContext';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import {
  formatActivityDistance,
  formatDistance,
  formatDuration,
  formatPace,
  formatRunDate,
  formatSprintSeconds,
  formatSprintSpeed,
} from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import {
  fetchRecentActivities,
  fetchRunnerStats,
  type RecentActivity,
  type RunnerStats,
  type WeekProgress,
} from '@/services/api';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const EMPTY_STATS: RunnerStats = {
  totalRuns: 0,
  totalDistanceKm: 0,
  totalTimeMinutes: 0,
};

const RING_SIZE = 84;
const RING_STROKE = 8;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export default function RunnerDashboardScreen() {
  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();
  const { unreadCount } = useNotifications();
  const { pending: pendingRuns, outcome, dismissOutcome, revision } = useRunStatus();

  const [stats, setStats] = useState<RunnerStats | null>(null);
  const [week, setWeek] = useState<WeekProgress | null>(null);
  const [points, setPoints] = useState(0);
  const [activities, setActivities] = useState<RecentActivity[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchDashboard = useCallback(
    () => Promise.all([fetchRunnerStats(token), fetchRecentActivities(token)]),
    [token]
  );

  const applySnapshot = useCallback(
    (statsResponse: Awaited<ReturnType<typeof fetchRunnerStats>>, recent: RecentActivity[]) => {
      setStats(statsResponse.stats);
      setWeek(statsResponse.week ?? null);
      setPoints(statsResponse.points);
      setActivities(recent);
      setError(null);
    },
    []
  );

  // Refetching on focus keeps the dashboard current after logging a run
  // (the modal closes back to this screen) or switching tabs.
  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchDashboard()
        .then(([statsResponse, recent]) => {
          if (!active) return;
          applySnapshot(statsResponse, recent);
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
    }, [fetchDashboard, applySnapshot])
  );

  // A queued run can settle while the user is already looking at this screen, so
  // focus alone is not enough: refetch whenever the tracker reports a verdict.
  // Quiet on purpose — pulling the full spinner in would be a jarring flicker.
  useEffect(() => {
    if (revision === 0) return;

    let active = true;

    fetchDashboard()
      .then(([statsResponse, recent]) => {
        if (active) applySnapshot(statsResponse, recent);
      })
      .catch(() => {
        // The next focus/refresh retries; a settled run should never surface as
        // a dashboard error.
      });

    return () => {
      active = false;
    };
  }, [revision, fetchDashboard, applySnapshot]);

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
        setWeek(statsResponse.week ?? null);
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
            : '-',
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

  const quickActions: { key: string; label: string; icon: IoniconName; href: string }[] = [
    { key: 'events', label: t('events.title'), icon: 'calendar-outline', href: '/(app)/events' },
    { key: 'heatmap', label: t('heatmap.title'), icon: 'flame-outline', href: '/(app)/heatmap' },
    { key: 'clubs', label: t('clubs.title'), icon: 'people-outline', href: '/(app)/clubs' },
    { key: 'redeem', label: t('redeem.title'), icon: 'gift-outline', href: '/(app)/redeem' },
    {
      key: 'achievements',
      label: t('achievements.title'),
      icon: 'ribbon-outline',
      href: '/(app)/achievements',
    },
    {
      key: 'redemptions',
      label: t('dashboard.vouchers'),
      icon: 'receipt-outline',
      href: '/(app)/redemptions',
    },
    { key: 'qr', label: t('myQr.button'), icon: 'qr-code-outline', href: '/(app)/my-qr' },
  ];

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
          {pendingRuns.length > 0 ? (
            <FadeIn>
              <View
                style={[
                  styles.validatingBanner,
                  { backgroundColor: colors.warningSoft, borderColor: colors.warning },
                ]}
                accessibilityRole="alert"
              >
                <ActivityIndicator size="small" color={colors.warning} />
                <Text style={[styles.validatingText, { color: colors.warning }]}>
                  {t('runStatus.validating')}
                </Text>
              </View>
            </FadeIn>
          ) : null}

          <View style={styles.headerRow}>
            <View style={styles.headerText}>
              <Text style={[styles.greeting, { color: colors.text }]} numberOfLines={1}>
                {t('dashboard.greeting', { name: user?.username ?? '' })}
              </Text>
              <Text style={[styles.subtitle, { color: colors.muted }]} numberOfLines={1}>
                {t('dashboard.subtitle')}
              </Text>
            </View>

            <PressableScale
              scaleTo={0.92}
              style={[
                styles.circleButton,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
              onPress={() => router.push('/(app)/notifications')}
              accessibilityRole="button"
              accessibilityLabel={
                unreadCount > 0
                  ? t('notifications.bellWithCount', { count: unreadCount })
                  : t('notifications.title')
              }
            >
              <Ionicons name="notifications-outline" size={19} color={colors.text} />
              {unreadCount > 0 ? (
                <View style={[styles.bellBadge, { backgroundColor: colors.danger }]}>
                  <Text style={styles.bellBadgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                </View>
              ) : null}
            </PressableScale>

            <PressableScale
              scaleTo={0.92}
              style={[
                styles.circleButton,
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
          </View>

          <FadeIn delay={40}>
            <WeekHero
              week={week}
              points={points}
              colors={colors}
              onSetGoal={() => router.push('/(app)/profile/edit')}
            />
          </FadeIn>

          {error ? (
            <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
              <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
              <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{error}</Text>
            </View>
          ) : null}

          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            {t('dashboard.allTime')}
          </Text>

          <View style={styles.grid}>
            {statCards.map((stat, index) => (
              <FadeIn key={stat.key} delay={80 + index * 45} style={styles.gridCell}>
                <View
                  style={[
                    styles.metricCard,
                    { backgroundColor: colors.card, borderColor: colors.border },
                  ]}
                >
                  <View style={[styles.metricIcon, { backgroundColor: colors.accentSoft }]}>
                    <Ionicons name={stat.icon} size={17} color={colors.accent} />
                  </View>
                  <View style={styles.metricText}>
                    <Text style={[styles.metricValue, { color: colors.text }]} numberOfLines={1}>
                      {stat.value}
                    </Text>
                    <Text style={[styles.metricLabel, { color: colors.muted }]} numberOfLines={1}>
                      {stat.label}
                    </Text>
                  </View>
                </View>
              </FadeIn>
            ))}
          </View>

          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            {t('dashboard.quickActions')}
          </Text>

          <View style={styles.grid}>
            {quickActions.map((action, index) => (
              <FadeIn key={action.key} delay={120 + index * 45} style={styles.gridCell}>
                <PressableScale
                  scaleTo={0.96}
                  style={({ pressed }) => [
                    styles.actionCard,
                    { backgroundColor: colors.card, borderColor: colors.border },
                    pressed && styles.pressed,
                  ]}
                  onPress={() => router.push(action.href as never)}
                  accessibilityRole="button"
                >
                  <View style={[styles.actionIcon, { backgroundColor: colors.accentSoft }]}>
                    <Ionicons name={action.icon} size={19} color={colors.accent} />
                  </View>
                  <Text style={[styles.actionLabel, { color: colors.text }]} numberOfLines={1}>
                    {action.label}
                  </Text>
                  <Ionicons name="chevron-forward" size={15} color={colors.muted} />
                </PressableScale>
              </FadeIn>
            ))}
          </View>

          <Text style={[styles.sectionTitle, { color: colors.text }]}>
            {t('dashboard.recentRuns')}
          </Text>

          {activities.length === 0 ? (
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <View style={[styles.emptyIcon, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name="walk-outline" size={22} color={colors.accent} />
              </View>
              <Text style={[styles.emptyText, { color: colors.muted }]}>
                {t('dashboard.emptyRuns')}
              </Text>
            </View>
          ) : (
            activities.map((activity, index) => (
              <FadeIn key={activity._id} delay={index * 45}>
                <RunRow activity={activity} colors={colors} />
              </FadeIn>
            ))
          )}
        </ScrollView>
      </PageFadeIn>

      {/* The verdict for a submitted run, shown wherever the user ended up. */}
      <AlertModal
        visible={outcome !== null}
        title={
          outcome?.status === 'completed'
            ? outcome.capped
              ? t('runStatus.sprintCappedTitle')
              : outcome.activityType === 'sprint'
                ? t('runStatus.sprintValidatedTitle')
                : t('runStatus.validatedTitle')
            : outcome?.activityType === 'sprint'
              ? t('runStatus.sprintRejectedTitle')
              : t('runStatus.rejectedTitle')
        }
        message={
          outcome?.status === 'completed'
            ? outcome.capped
              ? t('runStatus.sprintCappedBody')
              : outcome.activityType === 'sprint'
                ? t('runStatus.sprintValidatedBody', { points: outcome.earnedPoints })
                : t('runStatus.validatedBody', { points: outcome?.earnedPoints ?? 0 })
            : outcome?.rejectionReason ||
              (outcome?.activityType === 'sprint'
                ? t('runStatus.sprintRejectedBody')
                : t('runStatus.rejectedBody'))
        }
        dismissLabel={t('runStatus.dismiss')}
        onClose={dismissOutcome}
        icon={
          outcome?.status === 'completed'
            ? outcome.capped
              ? 'information-circle'
              : 'checkmark-circle'
            : 'alert-circle'
        }
        tone={outcome?.status === 'completed' ? 'accent' : 'danger'}
      />
    </SafeAreaView>
  );
}

type WeekHeroProps = {
  week: WeekProgress | null;
  points: number;
  colors: ThemeColors;
  onSetGoal: () => void;
};

/** Frosted "this week" card: distance, goal ring and the points balance. */
function WeekHero({ week, points, colors, onSetGoal }: WeekHeroProps) {
  const { t } = useI18n();

  const distanceKm = week?.distanceKm ?? 0;
  const runs = week?.runs ?? 0;
  const goalKm = week?.goalKm ?? 0;
  const progress = week?.progress ?? null;
  const goalReached = progress !== null && progress >= 1;

  return (
    <GlassCard style={styles.hero} contentStyle={styles.heroContent}>
      <View style={styles.heroTop}>
        <View style={styles.heroText}>
          <Text style={[styles.overline, { color: colors.accent }]}>
            {t('dashboard.weekLabel')}
          </Text>
          <View style={styles.heroValueRow}>
            <Text style={[styles.heroValue, { color: colors.text }]}>
              {formatDistance(distanceKm)}
            </Text>
            <Text style={[styles.heroUnit, { color: colors.muted }]}>
              {t('dashboard.units.km')}
            </Text>
          </View>
          <Text style={[styles.heroMeta, { color: colors.muted }]}>
            {t('dashboard.weekMeta', {
              count: runs,
              time: formatDuration((week?.timeMinutes ?? 0) * 60),
            })}
          </Text>
        </View>

        {progress !== null ? (
          <ProgressRing progress={progress} colors={colors} />
        ) : (
          <View style={[styles.ringEmpty, { borderColor: colors.glassBorder }]}>
            <Ionicons name="flag-outline" size={22} color={colors.accent} />
          </View>
        )}
      </View>

      <View style={[styles.heroDivider, { backgroundColor: colors.glassBorder }]} />

      <View style={styles.heroFooter}>
        {goalKm > 0 ? (
          <Text
            style={[styles.heroGoal, { color: goalReached ? colors.accent : colors.muted }]}
            numberOfLines={2}
          >
            {goalReached
              ? t('dashboard.weekGoalReached')
              : t('dashboard.weekGoalLine', {
                  done: formatDistance(distanceKm),
                  goal: formatDistance(goalKm),
                })}
          </Text>
        ) : (
          <Pressable onPress={onSetGoal} accessibilityRole="button" style={styles.heroGoalLink}>
            <Ionicons name="add-circle-outline" size={15} color={colors.accent} />
            <Text style={[styles.heroGoal, { color: colors.accent }]}>
              {t('dashboard.weekNoGoal')}
            </Text>
          </Pressable>
        )}

        <View style={[styles.pointsChip, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name="star" size={13} color={colors.accent} />
          <Text style={[styles.pointsValue, { color: colors.accent }]}>{points}</Text>
          <Text style={[styles.pointsLabel, { color: colors.accent }]}>
            {t('dashboard.points')}
          </Text>
        </View>
      </View>
    </GlassCard>
  );
}

function ProgressRing({ progress, colors }: { progress: number; colors: ThemeColors }) {
  const clamped = Math.max(0, Math.min(1, progress));

  return (
    <View style={styles.ringWrap}>
      <Svg width={RING_SIZE} height={RING_SIZE}>
        <Circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          stroke={colors.glassBorder}
          strokeWidth={RING_STROKE}
          fill="none"
        />
        <Circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          stroke={colors.accent}
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          strokeDasharray={`${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - clamped)}
          transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
          fill="none"
        />
      </Svg>
      <View style={styles.ringCenter} pointerEvents="none">
        <Text style={[styles.ringValue, { color: colors.text }]}>
          {Math.round(clamped * 100)}%
        </Text>
      </View>
    </View>
  );
}

type RunRowProps = {
  activity: RecentActivity;
  colors: ThemeColors;
};

/**
 * Badge for the run's processing state.
 *
 * `completed` is the approved/paid state — the async pipeline's vocabulary, which
 * the whole codebase uses (feed filters, stats aggregation, both Spark jobs).
 * `processing` is the brief moment a worker has claimed the row.
 */
function runStatusBadge(
  status: RecentActivity['status'],
  colors: ThemeColors,
  t: (key: string) => string
): { label: string; color: string; soft: string } | null {
  // Absent on runs created before the async pipeline, which are all settled.
  if (!status) return null;

  if (status === 'completed') {
    return { label: t('runStatus.approved'), color: colors.success, soft: colors.successSoft };
  }

  if (status === 'rejected' || status === 'failed') {
    return { label: t('runStatus.rejected'), color: colors.danger, soft: colors.dangerSoft };
  }

  return { label: t('runStatus.pending'), color: colors.warning, soft: colors.warningSoft };
}

function RunRow({ activity, colors }: RunRowProps) {
  const { t, language } = useI18n();

  const isSprint = activity.activityType === 'sprint';
  const pace =
    activity.averagePace ||
    (activity.distanceKm > 0
      ? formatPace((activity.durationMinutes * 60) / activity.distanceKm)
      : '-');

  const badge = runStatusBadge(activity.status, colors, t);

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
        <Ionicons name={isSprint ? 'flash-outline' : 'walk-outline'} size={20} color={colors.accent} />
      </View>

      <View style={styles.runInfo}>
        <Text style={[styles.runDate, { color: colors.text }]} numberOfLines={1}>
          {formatRunDate(activity.createdAt, language)}
        </Text>
        <View style={styles.runMetaRow}>
          <Text style={[styles.runMeta, { color: colors.muted }]}>
            {isSprint
              ? `${formatSprintSeconds(activity.durationMinutes * 60)} ${t('dashboard.units.s')}`
              : formatDuration(activity.durationMinutes * 60)}
          </Text>
          {isSprint ? (
            <View
              style={[styles.runBadge, { backgroundColor: colors.accentSoft }]}
              accessibilityLabel={t('activity.types.sprint')}
            >
              <Ionicons name="flash" size={10} color={colors.accent} />
              <Text style={[styles.runBadgeText, { color: colors.accent }]}>
                {t('activity.types.sprint')}
              </Text>
            </View>
          ) : null}
          {badge ? (
            <View
              style={[styles.runBadge, { backgroundColor: badge.soft }]}
              accessibilityLabel={badge.label}
            >
              <View style={[styles.runBadgeDot, { backgroundColor: badge.color }]} />
              <Text style={[styles.runBadgeText, { color: badge.color }]}>{badge.label}</Text>
            </View>
          ) : null}
        </View>
      </View>

      <View style={styles.runRight}>
        <Text style={[styles.runDistance, { color: colors.text }]}>
          {`${formatActivityDistance(activity.distanceKm, isSprint)} ${t(
            isSprint ? 'dashboard.units.m' : 'dashboard.units.km'
          )}`}
        </Text>
        <Text style={[styles.runPace, { color: colors.muted }]}>
          {isSprint
            ? `${formatSprintSpeed(activity.distanceKm, activity.durationMinutes)} ${t('dashboard.units.kmh')}`
            : `${pace} ${t('dashboard.units.minPerKm')}`}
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
    borderRadius: 13,
    paddingVertical: 12,
    paddingHorizontal: 28,
    marginTop: 20,
  },
  retryText: {
    fontSize: 15,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.85,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 32,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 20,
  },
  headerText: {
    flex: 1,
    paddingRight: 4,
  },
  greeting: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 14,
    marginTop: 2,
  },
  circleButton: {
    width: 40,
    height: 40,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
  },
  avatarInitial: {
    fontSize: 16,
    fontWeight: '800',
  },
  bellBadge: {
    position: 'absolute',
    top: -2,
    right: -2,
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
  hero: {
    marginBottom: 8,
  },
  heroContent: {
    padding: 18,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  heroText: {
    flex: 1,
  },
  overline: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  heroValueRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
    marginTop: 6,
  },
  heroValue: {
    fontSize: 34,
    fontWeight: '700',
    lineHeight: 38,
    letterSpacing: -0.8,
  },
  heroUnit: {
    fontSize: 15,
    fontWeight: '600',
    paddingBottom: 6,
  },
  heroMeta: {
    fontSize: 13,
    marginTop: 4,
    lineHeight: 18,
  },
  ringWrap: {
    width: RING_SIZE,
    height: RING_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringCenter: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringValue: {
    fontSize: 17,
    fontWeight: '700',
  },
  ringEmpty: {
    width: RING_SIZE,
    height: RING_SIZE,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroDivider: {
    height: 1,
    marginVertical: 14,
  },
  heroFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  heroGoal: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
    lineHeight: 18,
  },
  heroGoalLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  pointsChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  pointsValue: {
    fontSize: 14,
    fontWeight: '700',
  },
  pointsLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 12,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 13,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginTop: 24,
    marginBottom: 12,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  gridCell: {
    flexGrow: 1,
    flexBasis: '45%',
  },
  metricCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 18,
    borderWidth: 1,
    padding: 12,
  },
  metricIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metricText: {
    flex: 1,
  },
  metricValue: {
    fontSize: 16,
    fontWeight: '700',
  },
  metricLabel: {
    fontSize: 12,
    marginTop: 1,
  },
  actionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 18,
    borderWidth: 1,
    padding: 12,
  },
  actionIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
  },
  runCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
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
    fontSize: 12,
    marginTop: 2,
  },
  runMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  runBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  runBadgeDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
  },
  runBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  validatingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  validatingText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  runRight: {
    alignItems: 'flex-end',
  },
  runDistance: {
    fontSize: 15,
    fontWeight: '700',
  },
  runPace: {
    fontSize: 11,
    marginTop: 2,
  },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
    gap: 10,
  },
  emptyIcon: {
    width: 44,
    height: 44,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
});
