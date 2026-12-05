import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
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

import { FadeIn, PressableScale } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { formatDistance, formatDuration, formatPace, formatRunDate } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import {
  ApiError,
  fetchUserProfile,
  followUser,
  openChat,
  unfollowUser,
  type UserProfile,
} from '@/services/api';

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

export default function ProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { token, user } = useAuth();
  const { colors } = useTheme();
  const { t, language } = useI18n();

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isFollowBusy, setIsFollowBusy] = useState(false);
  const [isChatBusy, setIsChatBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setProfile(await fetchUserProfile(token, id));
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('profile.errorTitle'));
    } finally {
      setIsLoading(false);
    }
  }, [id, token, t]);

  // Refetch on focus so returning from Edit shows the new values.
  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchUserProfile(token, id)
        .then((next) => {
          if (!active) return;
          setProfile(next);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setError(err instanceof Error && err.message ? err.message : t('profile.errorTitle'));
        })
        .finally(() => {
          if (!active) return;
          setIsLoading(false);
        });

      return () => {
        active = false;
      };
    }, [id, token, t])
  );

  const toggleFollow = async () => {
    if (!profile || isFollowBusy) return;

    setIsFollowBusy(true);
    setError(null);

    // Optimistic: flip immediately, then reconcile with the server counts.
    const wasFollowing = profile.isFollowing;
    const previousCount = profile.followersCount;

    setProfile({
      ...profile,
      isFollowing: !wasFollowing,
      followersCount: Math.max(0, previousCount + (wasFollowing ? -1 : 1)),
    });

    try {
      const result = wasFollowing
        ? await unfollowUser(token, profile.id)
        : await followUser(token, profile.id);

      setProfile((current) =>
        current
          ? { ...current, isFollowing: result.isFollowing, followersCount: result.followersCount }
          : current
      );
    } catch (err) {
      setProfile((current) =>
        current ? { ...current, isFollowing: wasFollowing, followersCount: previousCount } : current
      );

      setError(
        err instanceof ApiError && err.status === 409
          ? t('profile.followConflict')
          : err instanceof Error && err.message
            ? err.message
            : t('profile.followError')
      );
    } finally {
      setIsFollowBusy(false);
    }
  };

  const handleMessage = async () => {
    if (isChatBusy || !profile) return;

    setIsChatBusy(true);
    setError(null);

    try {
      const chat = await openChat(token, profile.id);
      router.push(`/(app)/chats/${chat.id}?name=${encodeURIComponent(profile.username)}`);
    } catch (err) {
      setError(
        err instanceof Error && err.message ? err.message : t('chats.openError')
      );
    } finally {
      setIsChatBusy(false);
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('profile.loading')}</Text>
      </View>
    );
  }

  if (!profile) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <View style={[styles.errorIcon, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="person-outline" size={28} color={colors.danger} />
        </View>
        <Text style={[styles.errorTitle, { color: colors.text }]}>{t('profile.errorTitle')}</Text>
        <Text style={[styles.centeredText, { color: colors.muted }]}>{error}</Text>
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
          <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('profile.retry')}</Text>
        </Pressable>
      </View>
    );
  }

  const isSelf = profile.isSelf || profile.id === (user?.id ?? user?._id);
  const health = profile.healthProfile;
  const hasDistance = profile.stats.totalDistanceKm > 0;
  const avgPace = hasDistance
    ? formatPace((profile.stats.totalTimeMinutes * 60) / profile.stats.totalDistanceKm)
    : '-';

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={async () => {
            setIsRefreshing(true);
            await load();
            setIsRefreshing(false);
          }}
          tintColor={colors.accent}
          colors={[colors.accent]}
        />
      }
    >
      <FadeIn>
        {error ? (
          <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
            <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{error}</Text>
          </View>
        ) : null}

        <View style={[styles.headerCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.identityRow}>
            {profile.avatarUrl ? (
              <Image source={{ uri: profile.avatarUrl }} style={styles.avatar} />
            ) : (
              <View
                style={[styles.avatar, styles.avatarFallback, { backgroundColor: colors.accentSoft }]}
              >
                <Text style={[styles.avatarInitial, { color: colors.accent }]}>
                  {initial(profile.username)}
                </Text>
              </View>
            )}

            <View style={styles.identityText}>
              <Text style={[styles.username, { color: colors.text }]} numberOfLines={1}>
                {profile.username}
              </Text>
              <Text style={[styles.role, { color: colors.muted }]}>
                {t(`profile.roles.${profile.role}`)} ·{' '}
                {t('profile.joined', { date: formatRunDate(profile.createdAt, language) })}
              </Text>
            </View>
          </View>

          <Text style={[styles.bio, { color: colors.muted }]}>
            {profile.bio || t('profile.noBio')}
          </Text>

          <View style={styles.socialRow}>
            <PressableScale
              scaleTo={0.94}
              style={styles.socialItem}
              onPress={() =>
                router.push({
                  pathname: '/(app)/profile/connections',
                  params: { userId: profile.id, type: 'followers' },
                })
              }
              accessibilityRole="button"
              accessibilityLabel={`${profile.followersCount} ${t('profile.followers')}`}
            >
              <Text style={[styles.socialValue, { color: colors.text }]}>
                {profile.followersCount}
              </Text>
              <Text style={[styles.socialLabel, { color: colors.muted }]}>
                {t('profile.followers')}
              </Text>
            </PressableScale>
            <View style={[styles.socialDivider, { backgroundColor: colors.border }]} />
            <PressableScale
              scaleTo={0.94}
              style={styles.socialItem}
              onPress={() =>
                router.push({
                  pathname: '/(app)/profile/connections',
                  params: { userId: profile.id, type: 'following' },
                })
              }
              accessibilityRole="button"
              accessibilityLabel={`${profile.followingCount} ${t('profile.following')}`}
            >
              <Text style={[styles.socialValue, { color: colors.text }]}>
                {profile.followingCount}
              </Text>
              <Text style={[styles.socialLabel, { color: colors.muted }]}>
                {t('profile.following')}
              </Text>
            </PressableScale>
            {isSelf && typeof profile.points === 'number' ? (
              <>
                <View style={[styles.socialDivider, { backgroundColor: colors.border }]} />
                <View style={styles.socialItem}>
                  <Text style={[styles.socialValue, { color: colors.accent }]}>
                    {profile.points}
                  </Text>
                  <Text style={[styles.socialLabel, { color: colors.muted }]}>
                    {t('dashboard.points')}
                  </Text>
                </View>
              </>
            ) : null}
          </View>

          {isSelf ? (
            <PressableScale
              scaleTo={0.97}
              style={[
                styles.secondaryButton,
                { backgroundColor: colors.cardMuted, borderColor: colors.border },
              ]}
              onPress={() => router.push('/(app)/profile/edit')}
              accessibilityRole="button"
            >
              <Ionicons name="create-outline" size={17} color={colors.text} />
              <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
                {t('profile.edit')}
              </Text>
            </PressableScale>
          ) : (
            <PressableScale
              scaleTo={0.97}
              style={[
                styles.followButton,
                {
                  backgroundColor: profile.isFollowing ? colors.cardMuted : colors.accent,
                  borderColor: profile.isFollowing ? colors.border : colors.accent,
                },
                isFollowBusy && styles.disabled,
              ]}
              onPress={toggleFollow}
              disabled={isFollowBusy}
              accessibilityRole="button"
            >
              {isFollowBusy ? (
                <ActivityIndicator
                  size="small"
                  color={profile.isFollowing ? colors.text : colors.onAccent}
                />
              ) : (
                <Ionicons
                  name={profile.isFollowing ? 'person-remove-outline' : 'person-add-outline'}
                  size={17}
                  color={profile.isFollowing ? colors.text : colors.onAccent}
                />
              )}
              <Text
                style={[
                  styles.followButtonText,
                  { color: profile.isFollowing ? colors.text : colors.onAccent },
                ]}
              >
                {profile.isFollowing ? t('profile.unfollow') : t('profile.follow')}
              </Text>
            </PressableScale>
          )}

          {isSelf ? null : (
            <PressableScale
              scaleTo={0.97}
              style={[
                styles.secondaryButton,
                { backgroundColor: colors.cardMuted, borderColor: colors.border },
                isChatBusy && styles.disabled,
              ]}
              onPress={handleMessage}
              disabled={isChatBusy}
              accessibilityRole="button"
            >
              {isChatBusy ? (
                <ActivityIndicator size="small" color={colors.text} />
              ) : (
                <Ionicons name="chatbubble-ellipses-outline" size={17} color={colors.text} />
              )}
              <Text style={[styles.secondaryButtonText, { color: colors.text }]}>
                {t('chats.message')}
              </Text>
            </PressableScale>
          )}
        </View>

        <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('profile.stats')}</Text>
        <View style={styles.statRow}>
          <StatCard
            colors={colors}
            icon="map-outline"
            label={t('dashboard.stats.totalDistance')}
            value={`${formatDistance(profile.stats.totalDistanceKm)} ${t('dashboard.units.km')}`}
          />
          <StatCard
            colors={colors}
            icon="repeat-outline"
            label={t('dashboard.stats.totalRuns')}
            value={String(profile.stats.totalRuns)}
          />
          <StatCard
            colors={colors}
            icon="time-outline"
            label={t('dashboard.stats.totalTime')}
            value={formatDuration(profile.stats.totalTimeMinutes * 60)}
          />
        </View>
        <Text style={[styles.paceNote, { color: colors.muted }]}>
          {t('profile.avgPace')}: {avgPace} {t('dashboard.units.minPerKm')}
        </Text>

        <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('profile.health')}</Text>
        {health ? (
          <View style={[styles.healthCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <HealthRow
              colors={colors}
              icon="calendar-outline"
              label={t('onboarding.age')}
              value={String(health.age)}
            />
            <HealthRow
              colors={colors}
              icon="body-outline"
              label={t('onboarding.gender')}
              value={t(`onboarding.genders.${health.gender}`)}
            />
            <HealthRow
              colors={colors}
              icon="barbell-outline"
              label={t('onboarding.weight')}
              value={`${health.weightKg} ${t('onboarding.kg')}`}
            />
            <HealthRow
              colors={colors}
              icon="resize-outline"
              label={t('onboarding.height')}
              value={`${health.heightCm} ${t('onboarding.cm')}`}
            />
            <HealthRow
              colors={colors}
              icon="flag-outline"
              label={t('onboarding.weeklyGoal')}
              value={`${health.weeklyGoalKm} ${t('onboarding.km')}`}
              last
            />
          </View>
        ) : (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>{t('profile.noHealth')}</Text>
          </View>
        )}

        <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('achievements.title')}</Text>
        {profile.badges.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>{t('achievements.empty')}</Text>
          </View>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.badgeRow}
          >
            {profile.badges.map((badge) => (
              <View
                key={`${badge.id}-${badge.awardedAt}`}
                style={[styles.badgeCard, { backgroundColor: colors.card, borderColor: colors.border }]}
              >
                <View style={[styles.badgePlate, { backgroundColor: colors.accentSoft }]}>
                  {badge.iconUrl ? (
                    <Image source={{ uri: badge.iconUrl }} style={styles.badgeImage} />
                  ) : (
                    <Ionicons name="ribbon" size={22} color={colors.accent} />
                  )}
                </View>
                <Text style={[styles.badgeName, { color: colors.text }]} numberOfLines={2}>
                  {badge.name}
                </Text>
                <Text style={[styles.badgeDate, { color: colors.muted }]}>
                  {formatRunDate(badge.awardedAt, language)}
                </Text>
              </View>
            ))}
          </ScrollView>
        )}
      </FadeIn>
    </ScrollView>
  );
}

function StatCard({
  colors,
  icon,
  label,
  value,
}: {
  colors: ThemeColors;
  icon: 'map-outline' | 'repeat-outline' | 'time-outline';
  label: string;
  value: string;
}) {
  return (
    <View style={[styles.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={[styles.statIcon, { backgroundColor: colors.accentSoft }]}>
        <Ionicons name={icon} size={16} color={colors.accent} />
      </View>
      <Text style={[styles.statValue, { color: colors.text }]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={[styles.statLabel, { color: colors.muted }]} numberOfLines={2}>
        {label}
      </Text>
    </View>
  );
}

function HealthRow({
  colors,
  icon,
  label,
  value,
  last = false,
}: {
  colors: ThemeColors;
  icon: 'calendar-outline' | 'body-outline' | 'barbell-outline' | 'resize-outline' | 'flag-outline';
  label: string;
  value: string;
  last?: boolean;
}) {
  return (
    <View
      style={[
        styles.healthRow,
        !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
      ]}
    >
      <Ionicons name={icon} size={15} color={colors.muted} />
      <Text style={[styles.healthLabel, { color: colors.muted }]}>{label}</Text>
      <Text style={[styles.healthValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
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
  errorTitle: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  retryButton: {
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 28,
    marginTop: 20,
  },
  retryText: { fontSize: 15, fontWeight: '600' },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.6 },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  inlineErrorText: { flex: 1, fontSize: 13 },
  headerCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
  },
  identityRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 64, height: 64, borderRadius: 999 },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 24, fontWeight: '800' },
  identityText: { flex: 1 },
  username: { fontSize: 20, fontWeight: '700' },
  role: { fontSize: 12, marginTop: 3 },
  bio: { fontSize: 13, lineHeight: 19, marginTop: 14 },
  socialRow: { flexDirection: 'row', alignItems: 'center', marginTop: 16 },
  socialItem: { flex: 1, alignItems: 'center' },
  socialValue: { fontSize: 18, fontWeight: '700' },
  socialLabel: { fontSize: 11, marginTop: 2, textTransform: 'uppercase', letterSpacing: 0.5 },
  socialDivider: { width: StyleSheet.hairlineWidth, height: 26 },
  followButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 12,
    marginTop: 18,
  },
  followButtonText: { fontSize: 15, fontWeight: '700' },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 12,
    marginTop: 18,
  },
  secondaryButtonText: { fontSize: 15, fontWeight: '700' },
  sectionTitle: { fontSize: 16, fontWeight: '700', marginTop: 22, marginBottom: 10 },
  statRow: { flexDirection: 'row', gap: 12 },
  statCard: { flex: 1, borderRadius: 16, borderWidth: 1, padding: 12 },
  statIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  statValue: { fontSize: 16, fontWeight: '700' },
  statLabel: { fontSize: 11, marginTop: 2, lineHeight: 15 },
  paceNote: { fontSize: 12, marginTop: 8 },
  healthCard: { borderRadius: 16, borderWidth: 1, paddingHorizontal: 14 },
  healthRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  healthLabel: { flex: 1, fontSize: 13 },
  healthValue: { fontSize: 14, fontWeight: '600' },
  emptyCard: { borderRadius: 16, borderWidth: 1, padding: 22, alignItems: 'center' },
  emptyText: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
  badgeRow: { gap: 12, paddingVertical: 2 },
  badgeCard: { width: 132, borderRadius: 16, borderWidth: 1, padding: 12 },
  badgePlate: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  badgeImage: { width: 26, height: 26, borderRadius: 6 },
  badgeName: { fontSize: 13, fontWeight: '700' },
  badgeDate: { fontSize: 11, marginTop: 4 },
});
