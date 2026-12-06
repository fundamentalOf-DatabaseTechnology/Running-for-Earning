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
import {
  decryptGroupMessage,
  decryptMessage,
  ensureChatIdentity,
  type ChatIdentity,
} from '@/lib/e2ee';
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
        const senderKey = isMine
          ? null
          : chat.participants.find((participant) => participant.id === message.senderId)
              ?.chatPublicKey ?? chat.otherUser?.chatPublicKey ?? null;

        const text =
          chat.kind === 'direct'
            ? decryptMessage(message, id.keys, senderKey, isMine)
            : decryptGroupMessage(message, id.keys, senderKey, isMine, myId);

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
            <View style={styles.header}>
              <View style={styles.headerRow}>
                <Text style={[styles.headerTitle, { color: colors.text }]}>{t('chats.title')}</Text>
                <PressableScale
                  scaleTo={0.94}
                  style={[styles.newButton, { backgroundColor: colors.accent }]}
                  onPress={() => router.push('/(app)/chats/new')}
                  accessibilityRole="button"
                  accessibilityLabel={t('chats.newChat')}
                >
                  <Ionicons name="add" size={18} color={colors.onAccent} />
                  <Text style={[styles.newButtonText, { color: colors.onAccent }]}>
                    {t('chats.newChat')}
                  </Text>
                </PressableScale>
              </View>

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
                <Pressable
                  style={({ pressed }) => [
                    styles.emptyAction,
                    { backgroundColor: colors.accent },
                    pressed && styles.pressed,
                  ]}
                  onPress={() => router.push('/(app)/chats/new')}
                  accessibilityRole="button"
                >
                  <Ionicons name="add" size={16} color={colors.onAccent} />
                  <Text style={[styles.emptyActionText, { color: colors.onAccent }]}>
                    {t('chats.newChat')}
                  </Text>
                </Pressable>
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
  const isGroup = chat.kind !== 'direct';
  const name = isGroup
    ? chat.name ?? t('chats.unknownGroup')
    : chat.otherUser?.username ?? t('chats.unknownUser');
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
      {!isGroup && chat.otherUser?.avatarUrl ? (
        <Image source={{ uri: chat.otherUser.avatarUrl }} style={styles.avatar} resizeMode="cover" />
      ) : (
        <View
          style={[
            styles.avatar,
            styles.avatarPlaceholder,
            { backgroundColor: isGroup ? colors.cardMuted : colors.accentSoft },
          ]}
        >
          {isGroup ? (
            <Ionicons
              name={chat.kind === 'organization' ? 'people' : 'people-outline'}
              size={20}
              color={colors.accent}
            />
          ) : (
            <Text style={[styles.avatarInitial, { color: colors.accent }]}>
              {name.slice(0, 1).toUpperCase()}
            </Text>
          )}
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
          {isGroup ? (
            <Text style={[styles.rowMeta, { color: colors.muted }]}>
              {t('chats.members', { count: chat.participantCount })}
            </Text>
          ) : null}
          {isGroup ? <Text style={[styles.rowMeta, { color: colors.muted }]}>·</Text> : null}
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
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  headerTitle: { fontSize: 24, fontWeight: '700', letterSpacing: -0.3 },
  newButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  newButtonText: { fontSize: 13, fontWeight: '700' },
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
  emptyAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 13,
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginTop: 6,
  },
  emptyActionText: { fontSize: 14, fontWeight: '700' },
  pressed: { opacity: 0.85 },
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
  rowMeta: { fontSize: 12 },
  rowPreview: { flexShrink: 1, fontSize: 13 },
  rowPreviewEmpty: { fontStyle: 'italic' },
});
