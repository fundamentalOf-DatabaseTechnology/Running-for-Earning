import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { FadeIn, PageFadeIn, PressableScale } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { decryptMessage, ensureChatIdentity, type ChatIdentity } from '@/lib/e2ee';
import { getTimeAgo } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import { fetchChats, type ChatSummary } from '@/services/api';

type Preview = { text: string | null; locked: boolean };

/**
 * Inbox shared by the runner tab and the third-party home. Previews are
 * decrypted on the device — the server only ever stores ciphertext.
 */
export default function ChatListScreen() {
  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const myId = user?._id ?? user?.id ?? '';

  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [identity, setIdentity] = useState<ChatIdentity | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await fetchChats(token);
      const id = await ensureChatIdentity(myId, token, user?.chatPublicKey ?? null);
      const entries: Record<string, Preview> = {};

      for (const chat of next) {
        const message = chat.lastMessage;
        if (!message) continue;

        if (!id.keys || id.status !== 'ready') {
          entries[chat.id] = { text: null, locked: true };
          continue;
        }

        const isMine = message.senderId === myId;
        const text = decryptMessage(
          message,
          id.keys,
          isMine ? null : chat.otherUser?.chatPublicKey ?? null,
          isMine
        );

        entries[chat.id] = { text, locked: text === null };
      }

      setIdentity(id);
      setChats(next);
      setPreviews(entries);
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('chats.errorBody'));
    }
  }, [token, t, myId, user]);

  // Refetch on focus so returning from a conversation updates the preview.
  useFocusEffect(
    useCallback(() => {
      let active = true;

      load().finally(() => {
        if (active) setIsLoading(false);
      });

      return () => {
        active = false;
      };
    }, [load])
  );

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('chats.loading')}</Text>
      </View>
    );
  }

  const keyWarning = identity && identity.status !== 'ready' ? t('chats.keyMismatch') : null;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <PageFadeIn>
        <FlatList
          data={chats}
          keyExtractor={(chat) => chat.id}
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
          ListHeaderComponent={
            error || keyWarning ? (
              <View style={styles.header}>
                {error ? (
                  <View style={[styles.notice, { backgroundColor: colors.dangerSoft }]}>
                    <Ionicons name="alert-circle" size={18} color={colors.danger} />
                    <View style={styles.noticeBody}>
                      <Text style={[styles.noticeText, { color: colors.danger }]}>{error}</Text>
                      <Pressable onPress={load} accessibilityRole="button">
                        <Text style={[styles.noticeAction, { color: colors.danger }]}>
                          {t('chats.retry')}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                {keyWarning ? (
                  <View style={[styles.notice, { backgroundColor: colors.cardMuted }]}>
                    <Ionicons name="lock-closed" size={18} color={colors.muted} />
                    <Text style={[styles.noticeText, { color: colors.muted }]}>{keyWarning}</Text>
                  </View>
                ) : null}
              </View>
            ) : undefined
          }
          ListEmptyComponent={
            error ? undefined : (
              <View
                style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}
              >
                <Ionicons name="chatbubbles-outline" size={26} color={colors.muted} />
                <Text style={[styles.emptyTitle, { color: colors.text }]}>
                  {t('chats.emptyTitle')}
                </Text>
                <Text style={[styles.emptyText, { color: colors.muted }]}>
                  {t('chats.emptyBody')}
                </Text>
              </View>
            )
          }
          renderItem={({ item, index }) => (
            <FadeIn delay={Math.min(index, 8) * 45}>
              <ChatRow chat={item} colors={colors} preview={previews[item.id]} />
            </FadeIn>
          )}
        />
      </PageFadeIn>
    </View>
  );
}

type ChatRowProps = {
  chat: ChatSummary;
  colors: ThemeColors;
  preview?: Preview;
};

function ChatRow({ chat, colors, preview }: ChatRowProps) {
  const { t } = useI18n();
  const name = chat.otherUser?.username ?? t('chats.unknownUser');
  const stamp = chat.lastMessage?.createdAt ?? chat.updatedAt;

  // Same coarse units as the feed, translated through chats.time*.
  const when = stamp ? getTimeAgo(stamp) : null;
  const timeAgo = when
    ? t(`chats.time${when.key[0].toUpperCase()}${when.key.slice(1)}`, { count: when.count })
    : null;

  const hasMessage = Boolean(chat.lastMessage);
  const locked = preview?.locked ?? false;
  const previewText = !hasMessage
    ? t('chats.startChatting')
    : locked || !preview?.text
      ? t('chats.encryptedPreview')
      : preview.text;

  return (
    <PressableScale
      scaleTo={0.98}
      style={styles.row}
      onPress={() => router.push(`/(app)/chats/${chat.id}`)}
      accessibilityRole="button"
      accessibilityLabel={name}
    >
      {chat.otherUser?.avatarUrl ? (
        <Image source={{ uri: chat.otherUser.avatarUrl }} style={styles.avatar} resizeMode="cover" />
      ) : (
        <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
          <Text style={[styles.avatarInitial, { color: colors.accent }]}>
            {name.slice(0, 1).toUpperCase()}
          </Text>
        </View>
      )}

      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
            {name}
          </Text>
          {timeAgo ? (
            <Text style={[styles.rowTime, { color: colors.muted }]}>{timeAgo}</Text>
          ) : null}
        </View>
        <View style={styles.rowPreviewLine}>
          {hasMessage ? (
            <Ionicons
              name={locked ? 'lock-closed' : 'lock-closed-outline'}
              size={11}
              color={locked ? colors.danger : colors.muted}
            />
          ) : null}
          <Text
            style={[
              styles.rowPreview,
              { color: hasMessage ? colors.muted : colors.accent },
              !hasMessage && styles.rowPreviewEmpty,
              locked && { color: colors.danger },
            ]}
            numberOfLines={1}
          >
            {previewText}
          </Text>
        </View>
      </View>

      <Ionicons name="chevron-forward" size={16} color={colors.muted} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  centeredText: { fontSize: 14, marginTop: 12 },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32, flexGrow: 1 },
  header: { gap: 10, marginBottom: 8 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 12,
    padding: 12,
  },
  noticeBody: { flex: 1, gap: 4 },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  noticeAction: { fontSize: 13, fontWeight: '700' },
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
    paddingVertical: 10,
    minHeight: 64,
  },
  avatar: { width: 46, height: 46, borderRadius: 23 },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 17, fontWeight: '700' },
  rowBody: { flex: 1, gap: 3 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowName: { flex: 1, fontSize: 16, fontWeight: '700' },
  rowTime: { fontSize: 11 },
  rowPreviewLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  rowPreview: { flexShrink: 1, fontSize: 13 },
  rowPreviewEmpty: { fontStyle: 'italic' },
});
