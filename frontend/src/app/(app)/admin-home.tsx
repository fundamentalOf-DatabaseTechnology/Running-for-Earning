import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState, type ComponentProps } from 'react';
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

import { FadeIn, PageFadeIn, PressableScale } from '@/components/animations';
import { GlassCard } from '@/components/GlassCard';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import {
  formatActivityDistance,
  formatDistance,
  formatSprintSeconds,
  getTimeAgo,
} from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import { fetchAdminStats, type AdminStats, type Role } from '@/services/api';

type IoniconName = ComponentProps<typeof Ionicons>['name'];
type StreamTab = 'users' | 'runs' | 'redemptions';

const ROLE_TONE: Record<Role, { icon: IoniconName; labelKey: string }> = {
  admin: { icon: 'shield-checkmark-outline', labelKey: 'admin.roleAdmin' },
  runner: { icon: 'walk-outline', labelKey: 'admin.roleRunner' },
  third_party: { icon: 'briefcase-outline', labelKey: 'admin.roleThirdParty' },
};

/** Weekday label for a `YYYY-MM-DD` bucket, read in UTC like the API does. */
function weekdayLabel(isoDate: string, language: string): string {
  const date = new Date(`${isoDate}T12:00:00Z`);

  return date.toLocaleDateString(language === 'de' ? 'de-DE' : 'en-US', {
    weekday: 'short',
    timeZone: 'UTC',
  });
}

/** "5m ago" style label shared by the three recent streams. */
type Translate = ReturnType<typeof useI18n>['t'];

function relativeLabel(isoDate: string, t: Translate): string {
  const when = getTimeAgo(isoDate);
  const suffix = `${when.key.charAt(0).toUpperCase()}${when.key.slice(1)}`;

  return t(`feed.time${suffix}`, { count: when.count });
}

export default function AdminHomeScreen() {
  const { token, signOut, user } = useAuth();
  const { colors } = useTheme();
  const { t, language } = useI18n();

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<StreamTab>('users');

  const load = useCallback(async () => {
    try {
      setStats(await fetchAdminStats(token));
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Request failed');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [token]);

  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchAdminStats(token)
        .then((next) => {
          if (!active) return;
          setStats(next);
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
    }, [token])
  );

  const handleLogout = async () => {
    await signOut();
    router.replace('/(auth)/login');
  };

  if (isLoading) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.centeredText, { color: colors.muted }]}>{t('admin.loading')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!stats) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
        <View style={styles.centered}>
          <Text style={[styles.errorTitle, { color: colors.text }]}>{t('admin.errorTitle')}</Text>
          <Text style={[styles.centeredText, { color: colors.muted }]}>{error ?? ''}</Text>
          <Pressable
            style={({ pressed }) => [
              styles.retryButton,
              { backgroundColor: colors.accent },
              pressed && styles.pressed,
            ]}
            onPress={() => {
              setIsLoading(true);
              load();
            }}
            accessibilityRole="button"
          >
            <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('admin.retry')}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const weekRuns = stats.trend.reduce((sum, point) => sum + point.runs, 0);
  const weekDistance = stats.trend.reduce((sum, point) => sum + point.distanceKm, 0);
  const peak = Math.max(1, ...stats.trend.map((point) => point.runs));
  const todayKey = stats.trend[stats.trend.length - 1]?.date;

  const attention: {
    key: string;
    icon: IoniconName;
    label: string;
    href?: string;
    tone: 'warning' | 'danger';
  }[] = [];

  if (stats.pendingClubRequests > 0) {
    attention.push({
      key: 'requests',
      icon: 'hourglass-outline',
      label: t('admin.pendingRequests', { count: stats.pendingClubRequests }),
      href: '/(app)/clubs',
      tone: 'warning',
    });
  }

  if (stats.lowStockProducts > 0) {
    // Informational: rewards are edited by their vendor, so there is no admin
    // screen to jump to.
    attention.push({
      key: 'stock',
      icon: 'cube-outline',
      label: t('admin.lowStock', { count: stats.lowStockProducts }),
      tone: 'warning',
    });
  }

  if (stats.bannedUsers > 0) {
    attention.push({
      key: 'banned',
      icon: 'ban-outline',
      label: t('admin.bannedAccounts', { count: stats.bannedUsers }),
      href: '/(app)/admin/users',
      tone: 'danger',
    });
  }

  const sections: {
    key: string;
    title: string;
    icon: IoniconName;
    tiles: { key: string; label: string; value: string; icon: IoniconName; hint?: string }[];
  }[] = [
    {
      key: 'community',
      title: t('admin.sectionCommunity'),
      icon: 'people-outline',
      tiles: [
        {
          key: 'users',
          label: t('admin.metricUsers'),
          value: String(stats.totalUsers),
          icon: 'people-outline',
          hint: t('admin.newUsers7d', { count: stats.newUsers7d }),
        },
        {
          key: 'runners',
          label: t('admin.metricRunners'),
          value: String(stats.usersByRole.runner),
          icon: 'walk-outline',
        },
        {
          key: 'partners',
          label: t('admin.metricPartners'),
          value: String(stats.usersByRole.third_party),
          icon: 'briefcase-outline',
        },
        {
          key: 'clubs',
          label: t('admin.metricClubs'),
          value: String(stats.totalOrganizations),
          icon: 'business-outline',
        },
      ],
    },
    {
      key: 'activity',
      title: t('admin.sectionActivity'),
      icon: 'pulse-outline',
      tiles: [
        {
          key: 'runs',
          label: t('admin.metricRuns'),
          value: String(stats.totalActivities),
          icon: 'walk-outline',
        },
        {
          key: 'distance',
          label: t('admin.metricDistance'),
          value: `${formatDistance(stats.totalDistanceKm)} ${t('dashboard.units.km')}`,
          icon: 'map-outline',
        },
        {
          key: 'events',
          label: t('admin.metricEvents'),
          value: String(stats.totalEvents),
          icon: 'calendar-outline',
          hint: t('admin.metricUpcoming', { count: stats.upcomingEvents }),
        },
        {
          key: 'redemptions',
          label: t('admin.metricRedemptions'),
          value: String(stats.totalRedemptions),
          icon: 'gift-outline',
        },
      ],
    },
    {
      key: 'economy',
      title: t('admin.sectionEconomy'),
      icon: 'star-outline',
      tiles: [
        {
          key: 'issued',
          label: t('admin.pointsIssued'),
          value: String(stats.points.issued),
          icon: 'add-circle-outline',
        },
        {
          key: 'redeemed',
          label: t('admin.pointsRedeemed'),
          value: String(stats.points.redeemed),
          icon: 'remove-circle-outline',
        },
        {
          key: 'outstanding',
          label: t('admin.pointsOutstanding'),
          value: String(stats.points.outstanding),
          icon: 'wallet-outline',
        },
        {
          key: 'vouchers',
          label: t('admin.metricVouchers'),
          value: String(stats.activeVouchers),
          icon: 'ticket-outline',
          hint: t('admin.metricProducts', { count: stats.totalProducts }),
        },
      ],
    },
  ];

  const quickActions: { key: string; label: string; icon: IoniconName; href: string }[] = [
    { key: 'clubs', label: t('clubs.title'), icon: 'business-outline', href: '/(app)/clubs' },
    { key: 'events', label: t('events.title'), icon: 'calendar-outline', href: '/(app)/events' },
    { key: 'scanner', label: t('scanner.title'), icon: 'qr-code-outline', href: '/(app)/scanner' },
  ];

  const streamTabs: { key: StreamTab; label: string }[] = [
    { key: 'users', label: t('admin.tabUsers') },
    { key: 'runs', label: t('admin.tabRuns') },
    { key: 'redemptions', label: t('admin.tabRedemptions') },
  ];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <PageFadeIn>
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={() => {
                setIsRefreshing(true);
                load();
              }}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          }
        >
          <View style={styles.header}>
            <View style={styles.headerText}>
              <Text style={[styles.screenTitle, { color: colors.text }]}>
                {t('admin.hello', { name: user?.username ?? '' })}
              </Text>
              <Text style={[styles.subtitle, { color: colors.muted }]}>{t('admin.subtitle')}</Text>
            </View>
            <View style={[styles.adminBadge, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="shield-checkmark" size={20} color={colors.accent} />
            </View>
          </View>

          <GlassCard radius={22} contentStyle={styles.heroContent}>
            <View style={styles.heroTop}>
              <Text style={[styles.heroOverline, { color: colors.muted }]}>
                {t('admin.overviewLast7d')}
              </Text>
              <View style={[styles.heroChip, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name="trending-up" size={12} color={colors.accent} />
                <Text style={[styles.heroChipText, { color: colors.accent }]}>
                  {t('admin.newUsers7d', { count: stats.newUsers7d })}
                </Text>
              </View>
            </View>

            <View style={styles.heroMetrics}>
              <View style={styles.heroMetric}>
                <Text style={[styles.heroValue, { color: colors.text }]}>{weekRuns}</Text>
                <Text style={[styles.heroLabel, { color: colors.muted }]}>
                  {t('admin.metricRuns')}
                </Text>
              </View>
              <View style={[styles.heroDivider, { backgroundColor: colors.glassBorder }]} />
              <View style={styles.heroMetric}>
                <Text style={[styles.heroValue, { color: colors.text }]}>
                  {formatDistance(weekDistance)}
                </Text>
                <Text style={[styles.heroLabel, { color: colors.muted }]}>
                  {t('dashboard.units.km')}
                </Text>
              </View>
            </View>

            <View style={styles.chart} accessibilityLabel={t('admin.overviewLast7d')}>
              {stats.trend.map((point) => {
                const isToday = point.date === todayKey;

                return (
                  <View key={point.date} style={styles.chartColumn}>
                    <View style={styles.chartTrack}>
                      <View
                        style={[
                          styles.chartBar,
                          {
                            backgroundColor: colors.accent,
                            opacity: isToday ? 1 : 0.45,
                            height: Math.max(3, Math.round((point.runs / peak) * 44)),
                          },
                        ]}
                      />
                    </View>
                    <Text
                      style={[
                        styles.chartLabel,
                        { color: isToday ? colors.accent : colors.muted },
                      ]}
                      numberOfLines={1}
                    >
                      {weekdayLabel(point.date, language)}
                    </Text>
                  </View>
                );
              })}
            </View>
          </GlassCard>

          <View style={styles.sectionHeader}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.muted} />
            <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('admin.attention')}</Text>
          </View>

          {attention.length === 0 ? (
            <View
              style={[
                styles.clearCard,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Ionicons name="checkmark-circle-outline" size={18} color={colors.accent} />
              <Text style={[styles.clearText, { color: colors.muted }]}>
                {t('admin.attentionClear')}
              </Text>
            </View>
          ) : (
            <View
              style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              {attention.map((row, index) => {
                const tone = row.tone === 'danger' ? colors.danger : colors.accent;
                const toneSoft = row.tone === 'danger' ? colors.dangerSoft : colors.accentSoft;
                const content = (
                  <>
                    <View style={[styles.attentionIcon, { backgroundColor: toneSoft }]}>
                      <Ionicons name={row.icon} size={16} color={tone} />
                    </View>
                    <Text style={[styles.attentionLabel, { color: colors.text }]}>{row.label}</Text>
                    {row.href ? (
                      <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                    ) : null}
                  </>
                );

                if (!row.href) {
                  return (
                    <View
                      key={row.key}
                      style={[
                        styles.attentionRow,
                        index > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: colors.border,
                        },
                      ]}
                    >
                      {content}
                    </View>
                  );
                }

                return (
                  <PressableScale
                    key={row.key}
                    scaleTo={0.98}
                    style={({ pressed }) => [
                      styles.attentionRow,
                      index > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border,
                      },
                      pressed && styles.pressed,
                    ]}
                    onPress={() => router.push(row.href as never)}
                    accessibilityRole="button"
                    accessibilityLabel={row.label}
                  >
                    {content}
                  </PressableScale>
                );
              })}
            </View>
          )}

          {sections.map((section, sectionIndex) => (
            <FadeIn key={section.key} delay={sectionIndex * 45}>
              <View style={styles.sectionHeader}>
                <Ionicons name={section.icon} size={16} color={colors.muted} />
                <Text style={[styles.sectionTitle, { color: colors.text }]}>{section.title}</Text>
              </View>

              <View style={styles.grid}>
                {section.tiles.map((tile) => (
                  <MetricTile key={tile.key} tile={tile} colors={colors} />
                ))}
              </View>
            </FadeIn>
          ))}

          <View style={styles.sectionHeader}>
            <Ionicons name="flash-outline" size={16} color={colors.muted} />
            <Text style={[styles.sectionTitle, { color: colors.text }]}>
              {t('admin.quickActions')}
            </Text>
          </View>

          <PressableScale
            style={({ pressed }) => [
              styles.primaryAction,
              { backgroundColor: colors.accent },
              pressed && styles.pressed,
            ]}
            onPress={() => router.push('/(app)/admin/users')}
            accessibilityRole="button"
            accessibilityLabel={t('admin.manageUsers')}
          >
            <Ionicons name="people" size={19} color={colors.onAccent} />
            <Text style={[styles.primaryActionText, { color: colors.onAccent }]}>
              {t('admin.manageUsers')}
            </Text>
            <Ionicons name="arrow-forward" size={17} color={colors.onAccent} />
          </PressableScale>

          <View style={styles.grid}>
            {quickActions.map((action) => (
              <PressableScale
                key={action.key}
                scaleTo={0.97}
                style={({ pressed }) => [
                  styles.quickAction,
                  { backgroundColor: colors.card, borderColor: colors.border },
                  pressed && styles.pressed,
                ]}
                onPress={() => router.push(action.href as never)}
                accessibilityRole="button"
                accessibilityLabel={action.label}
              >
                <View style={[styles.quickIcon, { backgroundColor: colors.accentSoft }]}>
                  <Ionicons name={action.icon} size={17} color={colors.accent} />
                </View>
                <Text
                  style={[styles.quickLabel, { color: colors.text }]}
                  numberOfLines={2}
                  adjustsFontSizeToFit={false}
                >
                  {action.label}
                </Text>
              </PressableScale>
            ))}
          </View>

          <View style={styles.sectionHeader}>
            <Ionicons name="time-outline" size={16} color={colors.muted} />
            <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('admin.recent')}</Text>
          </View>

          <View
            style={[
              styles.segmented,
              { backgroundColor: colors.cardMuted, borderColor: colors.border },
            ]}
          >
            {streamTabs.map((entry) => {
              const selected = entry.key === tab;

              return (
                <Pressable
                  key={entry.key}
                  onPress={() => setTab(entry.key)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  aria-selected={selected}
                  style={[
                    styles.segment,
                    selected && { backgroundColor: colors.card, borderColor: colors.border },
                  ]}
                >
                  <Text
                    style={[styles.segmentText, { color: selected ? colors.text : colors.muted }]}
                    numberOfLines={1}
                  >
                    {entry.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View
            style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            {tab === 'users'
              ? stats.recentUsers.map((entry, index) => (
                  <View
                    key={entry.id}
                    style={[
                      styles.streamRow,
                      index > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border,
                      },
                    ]}
                  >
                    {entry.avatarUrl ? (
                      <Image
                        source={{ uri: entry.avatarUrl }}
                        style={styles.streamAvatar}
                        resizeMode="cover"
                      />
                    ) : (
                      <View
                        style={[
                          styles.streamAvatar,
                          styles.streamAvatarFallback,
                          { backgroundColor: colors.accentSoft },
                        ]}
                      >
                        <Text style={[styles.streamInitial, { color: colors.accent }]}>
                          {entry.username.charAt(0).toUpperCase()}
                        </Text>
                      </View>
                    )}
                    <View style={styles.streamBody}>
                      <Text style={[styles.streamTitle, { color: colors.text }]} numberOfLines={1}>
                        {entry.username}
                      </Text>
                      <Text style={[styles.streamMeta, { color: colors.muted }]}>
                        {t(ROLE_TONE[entry.role].labelKey)} · {relativeLabel(entry.createdAt, t)}
                      </Text>
                    </View>
                    {entry.isBanned ? (
                      <View style={[styles.badge, { backgroundColor: colors.dangerSoft }]}>
                        <Text style={[styles.badgeText, { color: colors.danger }]}>
                          {t('admin.banned')}
                        </Text>
                      </View>
                    ) : (
                      <Ionicons name={ROLE_TONE[entry.role].icon} size={16} color={colors.muted} />
                    )}
                  </View>
                ))
              : null}

            {tab === 'runs'
              ? stats.recentActivities.map((entry, index) => {
                  const isSprint = entry.activityType === 'sprint';
                  return (
                    <View
                      key={entry.id}
                      style={[
                        styles.streamRow,
                        index > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: colors.border,
                        },
                      ]}
                    >
                      <View style={[styles.streamIcon, { backgroundColor: colors.accentSoft }]}>
                        <Ionicons
                          name={isSprint ? 'flash-outline' : 'walk-outline'}
                          size={16}
                          color={colors.accent}
                        />
                      </View>
                      <View style={styles.streamBody}>
                        <Text style={[styles.streamTitle, { color: colors.text }]} numberOfLines={1}>
                          {entry.username}
                          {isSprint ? ` · ${t('activity.types.sprint')}` : ''}
                        </Text>
                        <Text style={[styles.streamMeta, { color: colors.muted }]}>
                          {isSprint
                            ? `${formatActivityDistance(entry.distanceKm, true)} ${t(
                                'dashboard.units.m'
                              )} · ${formatSprintSeconds(entry.durationMinutes * 60)} ${t(
                                'dashboard.units.s'
                              )}`
                            : `${formatDistance(entry.distanceKm)} ${t('dashboard.units.km')} · ${Math.round(
                                entry.durationMinutes
                              )} min`}{' '}
                          · {relativeLabel(entry.createdAt, t)}
                        </Text>
                      </View>
                    </View>
                  );
                })
              : null}

            {tab === 'redemptions'
              ? stats.recentRedemptions.map((entry, index) => (
                  <View
                    key={entry.id}
                    style={[
                      styles.streamRow,
                      index > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border,
                      },
                    ]}
                  >
                    <View style={[styles.streamIcon, { backgroundColor: colors.accentSoft }]}>
                      <Ionicons name="gift-outline" size={16} color={colors.accent} />
                    </View>
                    <View style={styles.streamBody}>
                      <Text style={[styles.streamTitle, { color: colors.text }]} numberOfLines={1}>
                        {entry.username} · {entry.productName}
                      </Text>
                      <Text style={[styles.streamMeta, { color: colors.muted }]}>
                        -{entry.pointsSpent} · {t(`redemptions.status.${entry.status}`)} ·{' '}
                        {relativeLabel(entry.createdAt, t)}
                      </Text>
                    </View>
                  </View>
                ))
              : null}

            {(tab === 'users' && stats.recentUsers.length === 0) ||
            (tab === 'runs' && stats.recentActivities.length === 0) ||
            (tab === 'redemptions' && stats.recentRedemptions.length === 0) ? (
              <View style={styles.emptyRow}>
                <Ionicons name="sparkles-outline" size={17} color={colors.muted} />
                <Text style={[styles.emptyText, { color: colors.muted }]}>
                  {t('admin.noRecent')}
                </Text>
              </View>
            ) : null}
          </View>

          <Pressable
            style={({ pressed }) => [styles.logoutButton, pressed && styles.pressed]}
            onPress={handleLogout}
            accessibilityRole="button"
          >
            <Ionicons name="log-out-outline" size={18} color={colors.danger} />
            <Text style={[styles.logoutText, { color: colors.danger }]}>{t('admin.logout')}</Text>
          </Pressable>
        </ScrollView>
      </PageFadeIn>
    </SafeAreaView>
  );
}

type MetricTileProps = {
  tile: { key: string; label: string; value: string; icon: IoniconName; hint?: string };
  colors: ThemeColors;
};

function MetricTile({ tile, colors }: MetricTileProps) {
  return (
    <View style={[styles.tile, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={[styles.tileIcon, { backgroundColor: colors.accentSoft }]}>
        <Ionicons name={tile.icon} size={16} color={colors.accent} />
      </View>
      <Text style={[styles.tileValue, { color: colors.text }]} numberOfLines={1}>
        {tile.value}
      </Text>
      <Text style={[styles.tileLabel, { color: colors.muted }]} numberOfLines={1}>
        {tile.label}
      </Text>
      {tile.hint ? (
        <Text style={[styles.tileHint, { color: colors.muted }]} numberOfLines={1}>
          {tile.hint}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  centeredText: { fontSize: 14, textAlign: 'center', marginTop: 12, lineHeight: 20 },
  errorTitle: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  retryButton: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 28, marginTop: 20 },
  retryText: { fontSize: 15, fontWeight: '600' },
  content: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 },
  headerText: { flex: 1 },
  screenTitle: { fontSize: 24, fontWeight: '700', letterSpacing: -0.3 },
  subtitle: { fontSize: 13, marginTop: 4, lineHeight: 18 },
  adminBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroContent: { padding: 14 },
  heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  heroOverline: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  heroChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  heroChipText: { fontSize: 11, fontWeight: '700' },
  heroMetrics: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  heroMetric: { flex: 1 },
  heroValue: { fontSize: 26, fontWeight: '700', letterSpacing: -0.5 },
  heroLabel: { fontSize: 11, marginTop: 2 },
  heroDivider: { width: 1, height: 34, marginHorizontal: 12 },
  chart: { flexDirection: 'row', alignItems: 'flex-end', gap: 6, marginTop: 14 },
  chartColumn: { flex: 1, alignItems: 'center', gap: 6 },
  chartTrack: { height: 44, justifyContent: 'flex-end', alignSelf: 'stretch' },
  chartBar: { width: '100%', borderRadius: 6 },
  chartLabel: { fontSize: 10, fontWeight: '600' },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 24,
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  card: { borderRadius: 18, borderWidth: 1, paddingHorizontal: 14 },
  clearCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
  },
  clearText: { flex: 1, fontSize: 13, lineHeight: 18 },
  attentionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  attentionIcon: {
    width: 32,
    height: 32,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attentionLabel: { flex: 1, fontSize: 14, fontWeight: '600' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: { flexGrow: 1, flexBasis: '46%', borderRadius: 18, borderWidth: 1, padding: 14 },
  tileIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  tileValue: { fontSize: 20, fontWeight: '700' },
  tileLabel: { fontSize: 12, marginTop: 2 },
  tileHint: { fontSize: 11, marginTop: 4 },
  primaryAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  primaryActionText: { flex: 1, fontSize: 15, fontWeight: '700', textAlign: 'center' },
  quickAction: {
    flexGrow: 1,
    flexBasis: '30%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 8,
    marginTop: 12,
    minHeight: 98,
  },
  quickIcon: {
    width: 32,
    height: 32,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickLabel: { fontSize: 12, fontWeight: '600', textAlign: 'center', lineHeight: 15 },
  segmented: {
    flexDirection: 'row',
    borderRadius: 12,
    borderWidth: 1,
    padding: 3,
    gap: 3,
    marginBottom: 12,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'transparent',
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  segmentText: { fontSize: 12, fontWeight: '700' },
  streamRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11 },
  streamAvatar: { width: 34, height: 34, borderRadius: 17 },
  streamAvatarFallback: { alignItems: 'center', justifyContent: 'center' },
  streamInitial: { fontSize: 14, fontWeight: '700' },
  streamIcon: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  streamBody: { flex: 1 },
  streamTitle: { fontSize: 14, fontWeight: '600' },
  streamMeta: { fontSize: 12, marginTop: 2 },
  badge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText: { fontSize: 10, fontWeight: '700' },
  emptyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 16,
    paddingHorizontal: 2,
  },
  emptyText: { flex: 1, fontSize: 13 },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    marginTop: 20,
  },
  logoutText: { fontSize: 15, fontWeight: '600' },
  pressed: { opacity: 0.85 },
});
