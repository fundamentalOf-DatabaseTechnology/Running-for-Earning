import { Ionicons } from '@expo/vector-icons';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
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
import type { ThemeColors } from '@/lib/theme';
import {
  ApiError,
  fetchFollowers,
  fetchFollowing,
  followUser,
  unfollowUser,
  type ConnectionUser,
} from '@/services/api';

type ConnectionType = 'followers' | 'following';

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

export default function ConnectionsScreen() {
  const params = useLocalSearchParams<{ userId?: string; type?: string }>();
  const { token, user } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const userId = params.userId ?? '';
  const type: ConnectionType = params.type === 'following' ? 'following' : 'followers';

  const [users, setUsers] = useState<ConnectionUser[]>([]);
  const [followingIds, setFollowingIds] = useState<Set<string>>(new Set());
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const myId = user?.id ?? user?._id ?? '';
  const title = type === 'followers' ? t('profile.followers') : t('profile.following');

  /** Reads both lists without touching state, so callers decide when to apply. */
  const fetchData = useCallback(async () => {
    const [list, myFollowing] = await Promise.all([
      type === 'followers' ? fetchFollowers(token, userId) : fetchFollowing(token, userId),
      // Which rows should already read "Following"? That is the viewer's own list.
      myId
        ? fetchFollowing(token, myId).catch(() => [] as ConnectionUser[])
        : Promise.resolve([] as ConnectionUser[]),
    ]);

    return { list, followingIds: new Set(myFollowing.map((entry) => entry.id)) };
  }, [myId, token, type, userId]);

  const refresh = useCallback(async () => {
    try {
      const { list, followingIds: followed } = await fetchData();
      setUsers(list);
      setFollowingIds(followed);
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('profile.errorTitle'));
    } finally {
      setIsLoading(false);
    }
  }, [fetchData, t]);

  useFocusEffect(
    useCallback(() => {
      let active = true;

      if (!userId) {
        setIsLoading(false);
        return undefined;
      }

      fetchData()
        .then(({ list, followingIds: followed }) => {
          if (!active) return;
          setUsers(list);
          setFollowingIds(followed);
          setError(null);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setError(err instanceof Error && err.message ? err.message : t('profile.errorTitle'));
        })
        .finally(() => {
          if (active) setIsLoading(false);
        });

      return () => {
        active = false;
      };
    }, [fetchData, t, userId])
  );

  const toggleFollow = async (target: ConnectionUser) => {
    if (busyIds.has(target.id)) return;

    const wasFollowing = followingIds.has(target.id);

    setBusyIds((current) => new Set(current).add(target.id));
    setFollowingIds((current) => {
      const next = new Set(current);
      if (wasFollowing) next.delete(target.id);
      else next.add(target.id);
      return next;
    });

    try {
      if (wasFollowing) {
        await unfollowUser(token, target.id);
      } else {
        await followUser(token, target.id);
      }
    } catch (err) {
      setFollowingIds((current) => {
        const next = new Set(current);
        if (wasFollowing) next.add(target.id);
        else next.delete(target.id);
        return next;
      });

      setError(
        err instanceof ApiError && err.status === 409
          ? t('profile.followConflict')
          : err instanceof Error && err.message
            ? err.message
            : t('profile.followError')
      );
    } finally {
      setBusyIds((current) => {
        const next = new Set(current);
        next.delete(target.id);
        return next;
      });
    }
  };

  const header = <Stack.Screen options={{ title }} />;

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        {header}
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('profile.loading')}</Text>
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      {header}
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={async () => {
              setIsRefreshing(true);
              await refresh();
              setIsRefreshing(false);
            }}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        {error ? (
          <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
            <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{error}</Text>
          </View>
        ) : null}

        {users.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[styles.emptyIcon, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="people-outline" size={26} color={colors.accent} />
            </View>
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              {t(`connections.empty.${type}`)}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>
              {t(`connections.emptyHint.${type}`)}
            </Text>
          </View>
        ) : (
          users.map((entry, index) => (
            <FadeIn key={entry.id} delay={Math.min(index, 8) * 40}>
              <ConnectionRow
                entry={entry}
                colors={colors}
                isSelf={entry.id === myId}
                isFollowing={followingIds.has(entry.id)}
                isBusy={busyIds.has(entry.id)}
                onToggle={() => toggleFollow(entry)}
                onOpen={() => router.push(`/(app)/profile/${entry.id}`)}
              />
            </FadeIn>
          ))
        )}
      </ScrollView>
    </View>
  );
}

function ConnectionRow({
  entry,
  colors,
  isSelf,
  isFollowing,
  isBusy,
  onToggle,
  onOpen,
}: {
  entry: ConnectionUser;
  colors: ThemeColors;
  isSelf: boolean;
  isFollowing: boolean;
  isBusy: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const { t } = useI18n();

  return (
    <View style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={entry.username}
        style={({ pressed }) => [styles.identity, pressed && styles.pressed]}
      >
        {entry.avatarUrl ? (
          <Image source={{ uri: entry.avatarUrl }} style={styles.avatar} resizeMode="cover" />
        ) : (
          <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.avatarInitial, { color: colors.accent }]}>
              {initial(entry.username)}
            </Text>
          </View>
        )}
        <Text style={[styles.username, { color: colors.text }]} numberOfLines={1}>
          {entry.username}
        </Text>
      </Pressable>

      {isSelf ? (
        <Text style={[styles.selfLabel, { color: colors.muted }]}>{t('connections.you')}</Text>
      ) : (
        <PressableScale
          scaleTo={0.94}
          style={[
            styles.followButton,
            {
              backgroundColor: isFollowing ? colors.cardMuted : colors.accent,
              borderColor: isFollowing ? colors.border : colors.accent,
            },
            isBusy && styles.disabled,
          ]}
          onPress={onToggle}
          disabled={isBusy}
          accessibilityRole="button"
        >
          {isBusy ? (
            <ActivityIndicator size="small" color={isFollowing ? colors.text : colors.onAccent} />
          ) : null}
          <Text
            style={[
              styles.followText,
              { color: isFollowing ? colors.text : colors.onAccent },
            ]}
          >
            {isFollowing ? t('profile.unfollow') : t('profile.follow')}
          </Text>
        </PressableScale>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  centeredText: { fontSize: 14, textAlign: 'center', marginTop: 12 },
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
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 18,
    borderWidth: 1,
    padding: 12,
    marginBottom: 10,
  },
  identity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  pressed: { opacity: 0.85 },
  avatar: { width: 44, height: 44, borderRadius: 999 },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 16, fontWeight: '800' },
  username: { fontSize: 15, fontWeight: '600', flex: 1 },
  selfLabel: { fontSize: 12, fontWeight: '600' },
  followButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 14,
    minWidth: 92,
  },
  followText: { fontSize: 13, fontWeight: '700' },
  disabled: { opacity: 0.6 },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 28,
    alignItems: 'center',
    gap: 8,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
  emptyBody: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
});
