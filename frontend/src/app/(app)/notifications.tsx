import { Ionicons } from '@expo/vector-icons';
import { Stack, router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { FadeIn, PageFadeIn, PressableScale } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useNotifications } from '@/context/NotificationContext';
import { useI18n } from '@/i18n';
import { getTimeAgo } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import type { AppNotification, NotificationType } from '@/services/api';

const ICONS: Record<NotificationType, keyof typeof Ionicons.glyphMap> = {
  comment: 'chatbubble-ellipses-outline',
  badge: 'ribbon-outline',
  redemption: 'gift-outline',
  message: 'chatbubbles-outline',
  system: 'notifications-outline',
};

export default function NotificationsScreen() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const { notifications, unreadCount, isLoading, error, refresh, markAsRead, markAllAsRead } =
    useNotifications();

  const [isRefreshing, setIsRefreshing] = useState(false);

  const openTarget = (notification: AppNotification) => {
    markAsRead(notification.id).catch(() => {});

    const activityId = notification.data.activityId;
    if (notification.type === 'comment' && activityId) {
      router.push(`/(app)/activities/${activityId}`);
      return;
    }

    if (notification.type === 'badge') {
      router.push('/(app)/achievements');
      return;
    }

    if (notification.type === 'redemption') {
      router.push('/(app)/redemptions');
      return;
    }

    if (notification.type === 'message') {
      const chatId = notification.data.chatId;
      if (chatId) router.push(`/(app)/chats/${chatId}`);
    }
  };

  if (isLoading && notifications.length === 0) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>
          {t('notifications.loading')}
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen
        options={{
          title: t('notifications.title'),
          headerRight: () =>
            unreadCount > 0 ? (
              <Pressable
                onPress={() => markAllAsRead().catch(() => {})}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('notifications.markAllRead')}
              >
                <Text style={[styles.headerAction, { color: colors.accent }]}>
                  {t('notifications.markAllRead')}
                </Text>
              </Pressable>
            ) : null,
        }}
      />

      <PageFadeIn>
        <FlatList
          data={notifications}
          keyExtractor={(item) => item.id}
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
          ListHeaderComponent={
            error ? (
              <Pressable
                style={[styles.errorCard, { backgroundColor: colors.dangerSoft }]}
                onPress={() => refresh().catch(() => {})}
                accessibilityRole="button"
              >
                <Ionicons name="alert-circle" size={18} color={colors.danger} />
                <Text style={[styles.errorText, { color: colors.danger }]}>{error}</Text>
                <Text style={[styles.errorRetry, { color: colors.danger }]}>
                  {t('notifications.retry')}
                </Text>
              </Pressable>
            ) : undefined
          }
          ListEmptyComponent={
            error ? undefined : (
              <View
                style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}
              >
                <Ionicons name="notifications-off-outline" size={26} color={colors.muted} />
                <Text style={[styles.emptyTitle, { color: colors.text }]}>
                  {t('notifications.emptyTitle')}
                </Text>
                <Text style={[styles.emptyText, { color: colors.muted }]}>
                  {t('notifications.emptyBody')}
                </Text>
              </View>
            )
          }
          renderItem={({ item, index }) => (
            <FadeIn delay={Math.min(index, 8) * 45}>
              <NotificationRow
                notification={item}
                colors={colors}
                onPress={() => openTarget(item)}
              />
            </FadeIn>
          )}
        />
      </PageFadeIn>
    </View>
  );
}

type RowProps = {
  notification: AppNotification;
  colors: ThemeColors;
  onPress: () => void;
};

function NotificationRow({ notification, colors, onPress }: RowProps) {
  const { t } = useI18n();
  const unread = !notification.readAt;
  const when = notification.createdAt ? getTimeAgo(notification.createdAt) : null;
  const timeAgo = when
    ? t(`notifications.time${when.key[0].toUpperCase()}${when.key.slice(1)}`, {
        count: when.count,
      })
    : '';

  return (
    <PressableScale
      scaleTo={0.98}
      style={[
        styles.row,
        {
          backgroundColor: unread ? colors.accentSoft : colors.card,
          borderColor: unread ? colors.accent : colors.border,
        },
      ]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={notification.title}
    >
      <View
        style={[
          styles.iconWrap,
          {
            backgroundColor: unread ? colors.accent : colors.cardMuted,
          },
        ]}
      >
        <Ionicons
          name={ICONS[notification.type]}
          size={18}
          color={unread ? colors.onAccent : colors.muted}
        />
      </View>

      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <Text
            style={[styles.rowTitle, { color: colors.text }]}
            numberOfLines={1}
          >
            {notification.title}
          </Text>
          {timeAgo ? (
            <Text style={[styles.rowTime, { color: colors.muted }]}>{timeAgo}</Text>
          ) : null}
        </View>
        <Text style={[styles.rowBodyText, { color: colors.muted }]} numberOfLines={2}>
          {notification.body}
        </Text>
      </View>

      {unread ? <View style={[styles.dot, { backgroundColor: colors.accent }]} /> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  centeredText: { fontSize: 14, marginTop: 12 },
  headerAction: { fontSize: 13, fontWeight: '700' },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32, flexGrow: 1 },
  errorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  errorText: { flex: 1, fontSize: 13, lineHeight: 18 },
  errorRetry: { fontSize: 13, fontWeight: '700' },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
    gap: 8,
    marginTop: 24,
  },
  emptyTitle: { fontSize: 15, fontWeight: '700' },
  emptyText: { fontSize: 13, lineHeight: 18, textAlign: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    marginBottom: 10,
  },
  iconWrap: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: { flex: 1, gap: 3 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowTitle: { flex: 1, fontSize: 14, fontWeight: '700' },
  rowTime: { fontSize: 11 },
  rowBodyText: { fontSize: 13, lineHeight: 18 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
