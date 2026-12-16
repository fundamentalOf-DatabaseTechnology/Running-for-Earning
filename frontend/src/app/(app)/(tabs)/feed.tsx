import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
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
import { SafeAreaView } from 'react-native-safe-area-context';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn, PressableScale } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import {
  formatActivityDistance,
  formatDuration,
  formatPace,
  formatSprintSeconds,
  formatSprintSpeed,
  getTimeAgo,
} from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import {
  fetchFeed,
  reactToActivity,
  type FeedFilter,
  type FeedItem,
  type ReactionType,
} from '@/services/api';

const PAGE_SIZE = 10;
const REACTION_TYPES: ReactionType[] = ['like', 'clap', 'fire'];
const REACTION_ICONS: Record<ReactionType, string> = {
  like: '👍',
  clap: '👏',
  fire: '🔥',
};

export default function FeedScreen() {
  const { token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [filter, setFilter] = useState<FeedFilter>('following');
  const [items, setItems] = useState<FeedItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFirstPage = useCallback(async () => {
    try {
      const result = await fetchFeed(1, PAGE_SIZE, token, filter);
      setItems(result.items);
      setPage(result.page);
      setHasMore(result.hasMore);
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Request failed');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [filter, token]);

  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchFeed(1, PAGE_SIZE, token, filter)
        .then((result) => {
          if (!active) return;
          setItems(result.items);
          setPage(result.page);
          setHasMore(result.hasMore);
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
    }, [filter, token])
  );

  const loadMore = async () => {
    if (isLoadingMore || !hasMore) return;

    setIsLoadingMore(true);

    try {
      const next = await fetchFeed(page + 1, PAGE_SIZE, token, filter);
      setItems((previous) => {
        const seen = new Set(previous.map((item) => item.id));
        return [...previous, ...next.items.filter((item) => !seen.has(item.id))];
      });
      setPage(next.page);
      setHasMore(next.hasMore);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Request failed');
    } finally {
      setIsLoadingMore(false);
    }
  };

  /** Optimistic toggle: adjust counts now, reconcile with the server after. */
  const handleReact = async (item: FeedItem, type: ReactionType) => {
    const previous = item;
    const isSame = item.myReaction === type;
    const nextReactions = { ...item.reactions };

    if (item.myReaction) {
      nextReactions[item.myReaction] = Math.max(0, nextReactions[item.myReaction] - 1);
    }

    if (!isSame) {
      nextReactions[type] += 1;
    }

    setItems((list) =>
      list.map((row) =>
        row.id === item.id
          ? {
              ...row,
              reactions: nextReactions,
              reactionCount: nextReactions.like + nextReactions.clap + nextReactions.fire,
              myReaction: isSame ? null : type,
            }
          : row
      )
    );

    try {
      const summary = await reactToActivity(token, item.id, type);
      setItems((list) =>
        list.map((row) =>
          row.id === item.id
            ? {
                ...row,
                reactions: summary.reactions,
                reactionCount: summary.reactionCount,
                myReaction: summary.myReaction,
              }
            : row
        )
      );
    } catch {
      // Roll back to the pre-click snapshot.
      setItems((list) => list.map((row) => (row.id === item.id ? previous : row)));
    }
  };

  if (isLoading) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.centeredText, { color: colors.muted }]}>{t('feed.loading')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error && items.length === 0) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <View style={styles.centered}>
          <Text style={[styles.errorTitle, { color: colors.text }]}>{t('feed.errorTitle')}</Text>
          <Text style={[styles.centeredText, { color: colors.muted }]}>{error}</Text>
          <Pressable
            style={({ pressed }) => [
              styles.retryButton,
              { backgroundColor: colors.accent },
              pressed && styles.pressed,
            ]}
            onPress={() => {
              setIsLoading(true);
              loadFirstPage();
            }}
            accessibilityRole="button"
          >
            <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('feed.retry')}</Text>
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
            onRefresh={() => {
              setIsRefreshing(true);
              loadFirstPage();
            }}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        <Text style={[styles.screenTitle, { color: colors.text }]}>{t('feed.title')}</Text>

        <View style={[styles.segment, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
          {(['following', 'global'] as FeedFilter[]).map((option) => {
            const active = filter === option;

            return (
              <PressableScale
                key={option}
                scaleTo={0.97}
                style={[
                  styles.segmentItem,
                  active && { backgroundColor: colors.card, borderColor: colors.border },
                ]}
                onPress={() => {
                  if (active) return;
                  setFilter(option);
                  setIsLoading(true);
                  setItems([]);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
              >
                <Ionicons
                  name={option === 'following' ? 'people-outline' : 'globe-outline'}
                  size={15}
                  color={active ? colors.accent : colors.muted}
                />
                <Text
                  style={[
                    styles.segmentText,
                    { color: active ? colors.accent : colors.muted },
                  ]}
                >
                  {t(`feed.filter.${option}`)}
                </Text>
              </PressableScale>
            );
          })}
        </View>

        {items.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons
              name={filter === 'following' ? 'people-outline' : 'globe-outline'}
              size={26}
              color={colors.muted}
            />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              {filter === 'following' ? t('feed.emptyFollowing') : t('feed.empty')}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>
              {filter === 'following' ? t('feed.emptyFollowingHint') : t('feed.emptyHint')}
            </Text>
            {filter === 'following' ? (
              <PressableScale
                scaleTo={0.96}
                style={[styles.emptyCta, { backgroundColor: colors.accent }]}
                onPress={() => {
                  setFilter('global');
                  setIsLoading(true);
                  setItems([]);
                }}
                accessibilityRole="button"
              >
                <Text style={[styles.emptyCtaText, { color: colors.onAccent }]}>
                  {t('feed.switchGlobal')}
                </Text>
              </PressableScale>
            ) : null}
          </View>
        ) : (
          items.map((item) => (
            <FeedCard
              key={item.id}
              item={item}
              colors={colors}
              onReact={(type) => handleReact(item, type)}
            />
          ))
        )}

        {hasMore ? (
          <Pressable
            style={({ pressed }) => [
              styles.loadMore,
              { borderColor: colors.accent },
              (pressed || isLoadingMore) && styles.pressed,
            ]}
            onPress={loadMore}
            disabled={isLoadingMore}
            accessibilityRole="button"
          >
            {isLoadingMore ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : null}
            <Text style={[styles.loadMoreText, { color: colors.accent }]}>
              {isLoadingMore ? t('feed.loadingMore') : t('feed.loadMore')}
            </Text>
          </Pressable>
        ) : items.length > 0 ? (
          <Text style={[styles.noMore, { color: colors.muted }]}>{t('feed.noMore')}</Text>
        ) : null}
      </ScrollView>
      </PageFadeIn>
    </SafeAreaView>
  );
}

type FeedCardProps = {
  item: FeedItem;
  colors: ThemeColors;
  onReact: (type: ReactionType) => void;
};

function FeedCard({ item, colors, onReact }: FeedCardProps) {
  const { t } = useI18n();
  const when = getTimeAgo(item.createdAt);
  const timeAgo = t(`feed.time${when.key[0].toUpperCase()}${when.key.slice(1)}`, {
    count: when.count,
  });

  const isSprint = item.activityType === 'sprint';
  const pace =
    item.averagePace ??
    (item.distanceKm > 0
      ? formatPace((item.durationMinutes * 60) / item.distanceKm)
      : '–');

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.cardHeader}>
      {/* Tapping the author opens their profile instead of the activity. */}
      <Pressable
        onPress={() => router.push(`/(app)/profile/${item.userId}`)}
        accessibilityRole="button"
        accessibilityLabel={item.username}
        style={({ pressed }) => [styles.authorRow, pressed && styles.pressed]}
      >
        {item.avatarUrl ? (
          <Image source={{ uri: item.avatarUrl }} style={styles.avatar} resizeMode="cover" />
        ) : (
          <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.avatarInitial, { color: colors.accent }]}>
              {item.username.slice(0, 1).toUpperCase()}
            </Text>
          </View>
        )}
        <View style={styles.headerText}>
          <View style={styles.nameRow}>
            <Text style={[styles.username, { color: colors.text }]} numberOfLines={1}>
              {item.username}
            </Text>
            {isSprint ? (
              <View style={[styles.sprintBadge, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name="flash" size={10} color={colors.accent} />
                <Text style={[styles.sprintBadgeText, { color: colors.accent }]}>
                  {t('activity.types.sprint')}
                </Text>
              </View>
            ) : null}
          </View>
          <Text style={[styles.timeAgo, { color: colors.muted }]}>{timeAgo}</Text>
        </View>
      </Pressable>
    </View>

      <Pressable
        onPress={() => router.push(`/(app)/activities/${item.id}`)}
        accessibilityRole="button"
        style={({ pressed }) => [pressed && styles.pressed]}
      >
        <View style={styles.statsRow}>
          <Text style={[styles.statValue, { color: colors.text }]}>
            {formatActivityDistance(item.distanceKm, isSprint)}{' '}
            {isSprint ? t('dashboard.units.m') : t('dashboard.units.km')}
          </Text>
          <Text style={[styles.statDot, { color: colors.muted }]}>·</Text>
          <Text style={[styles.statText, { color: colors.muted }]}>
            {isSprint
              ? `${formatSprintSeconds(item.durationMinutes * 60)} ${t('dashboard.units.s')}`
              : formatDuration(item.durationMinutes * 60)}
          </Text>
          <Text style={[styles.statDot, { color: colors.muted }]}>·</Text>
          <Text style={[styles.statText, { color: colors.muted }]}>
            {isSprint
              ? `${formatSprintSpeed(item.distanceKm, item.durationMinutes)} ${t('dashboard.units.kmh')}`
              : `${pace} ${t('dashboard.units.minPerKm')}`}
          </Text>
        </View>
      </Pressable>

      <View style={[styles.actions, { borderTopColor: colors.border }]}>
        {REACTION_TYPES.map((type) => {
          const active = item.myReaction === type;

          return (
            <Pressable
              key={type}
              style={({ pressed }) => [
                styles.actionButton,
                {
                  backgroundColor: active ? colors.accentSoft : 'transparent',
                  borderColor: active ? colors.accent : colors.border,
                },
                pressed && styles.pressed,
              ]}
              onPress={() => onReact(type)}
              accessibilityRole="button"
              accessibilityLabel={`${t(`feed.${type}`)} ${item.reactions[type]}`}
            >
              <Text style={styles.reactionEmoji}>{REACTION_ICONS[type]}</Text>
              <Text
                style={[
                  styles.actionCount,
                  { color: active ? colors.accent : colors.muted },
                ]}
              >
                {item.reactions[type]}
              </Text>
            </Pressable>
          );
        })}

        <Pressable
          style={({ pressed }) => [styles.commentButton, pressed && styles.pressed]}
          onPress={() => router.push(`/(app)/comments/${item.id}`)}
          accessibilityRole="button"
          accessibilityLabel={`${t('feed.comments')} ${item.commentCount}`}
        >
          <Ionicons name="chatbubble-outline" size={17} color={colors.muted} />
          <Text style={[styles.actionCount, { color: colors.muted }]}>{item.commentCount}</Text>
        </Pressable>
      </View>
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
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32 },
  screenTitle: { fontSize: 26, fontWeight: '700', letterSpacing: -0.3, marginBottom: 16 },
  card: { borderRadius: 18, borderWidth: 1, padding: 14, marginBottom: 12 },
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 40, height: 40, borderRadius: 20 },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 16, fontWeight: '700' },
  headerText: { flex: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  username: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
  sprintBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  sprintBadgeText: { fontSize: 10, fontWeight: '700' },
  timeAgo: { fontSize: 12, marginTop: 2 },
  statsRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12 },
  statValue: { fontSize: 16, fontWeight: '700' },
  statText: { fontSize: 13 },
  statDot: { fontSize: 13 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 999,
    borderWidth: 1,
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  reactionEmoji: { fontSize: 13 },
  actionCount: { fontSize: 12, fontWeight: '600' },
  commentButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 5,
    paddingHorizontal: 8,
    marginLeft: 'auto',
  },
  loadMore: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 13,
    marginTop: 4,
  },
  loadMoreText: { fontSize: 14, fontWeight: '700' },
  noMore: { fontSize: 12, textAlign: 'center', marginTop: 8 },
  segment: {
    flexDirection: 'row',
    gap: 4,
    borderRadius: 999,
    borderWidth: 1,
    padding: 4,
    marginBottom: 16,
  },
  segmentItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'transparent',
    paddingVertical: 9,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '700',
  },
  emptyCta: {
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 20,
    marginTop: 6,
  },
  emptyCtaText: {
    fontSize: 14,
    fontWeight: '700',
  },
  emptyCard: { borderRadius: 16, borderWidth: 1, padding: 28, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: '600' },
  emptyBody: { fontSize: 13, textAlign: 'center' },
  pressed: { opacity: 0.7 },
});
