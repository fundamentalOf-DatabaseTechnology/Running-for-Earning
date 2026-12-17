import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import type { ThemeColors } from '@/lib/theme';
import {
  fetchChat,
  fetchChatMessages,
  sendChatMessage,
  type ChatMessage,
  type ChatSummary,
} from '@/services/api';

const POLL_INTERVAL_MS = 5000;
const MAX_TEXT_LENGTH = 2000;

/** A message plus its local delivery state. */
type LocalMessage = ChatMessage & {
  pending?: boolean;
  failed?: boolean;
};

const timeOf = (value: string | null | undefined) => (value ? new Date(value).getTime() : 0);

/** Server truth, plus any local message the server has not confirmed yet. */
function mergeMessages(current: LocalMessage[], incoming: LocalMessage[]): LocalMessage[] {
  const serverIds = new Set(incoming.map((message) => message.id));
  const unconfirmed = current.filter(
    (message) => (message.pending || message.failed) && !serverIds.has(message.id)
  );

  return [...incoming, ...unconfirmed].sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
}

export default function ChatRoomScreen() {
  const params = useLocalSearchParams<{ chatId: string; name?: string }>();
  const chatId = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const nameParam = Array.isArray(params.name) ? params.name[0] : params.name;

  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const myId = user?._id ?? user?.id ?? '';
  const listRef = useRef<ComponentRef<typeof FlatList<LocalMessage>>>(null);

  const [chat, setChat] = useState<ChatSummary | null>(null);
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [title, setTitle] = useState(nameParam ?? t('chats.title'));

  const isGroup = (chat?.kind ?? 'direct') !== 'direct';

  const load = useCallback(async () => {
    const [incoming, summary] = await Promise.all([
      fetchChatMessages(token, chatId),
      fetchChat(token, chatId),
    ]);

    setChat(summary);
    setTitle(summary.name ?? summary.otherUser?.username ?? t('chats.title'));
    setMessages((current) => mergeMessages(current, incoming));
    setError(null);
  }, [token, chatId, t]);

  useEffect(() => {
    let active = true;

    (async () => {
      try {
        await load();
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error && err.message ? err.message : t('chats.roomError'));
      } finally {
        if (!active) return;
        setIsLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [load, t]);

  // Lightweight polling keeps the thread live until realtime lands.
  useEffect(() => {
    const timer = setInterval(() => {
      load().catch(() => {});
    }, POLL_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [load]);

  const deliver = async (optimistic: LocalMessage) => {
    try {
      const saved = await sendChatMessage(token, chatId, optimistic.text ?? '');
      setMessages((current) =>
        current.map((message) => (message.id === optimistic.id ? saved : message))
      );
    } catch {
      setMessages((current) =>
        current.map((message) =>
          message.id === optimistic.id ? { ...message, pending: false, failed: true } : message
        )
      );
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || isSending) return;

    const optimistic: LocalMessage = {
      id: `local-${Date.now()}`,
      chatId,
      senderId: myId,
      sender: null,
      text,
      readBy: [],
      createdAt: new Date().toISOString(),
      pending: true,
    };

    setMessages((current) => [...current, optimistic]);
    setDraft('');
    setIsSending(true);

    try {
      await deliver(optimistic);
    } finally {
      setIsSending(false);
    }
  };

  const handleRetry = async (failed: LocalMessage) => {
    if (!failed.text) return;

    setMessages((current) =>
      current.map((message) =>
        message.id === failed.id ? { ...message, pending: true, failed: false } : message
      )
    );

    await deliver({ ...failed, pending: true, failed: false });
  };

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ title }} />
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('chats.roomLoading')}</Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <Stack.Screen
        options={{
          title,
          headerRight: isGroup
            ? () => (
                <Text style={[styles.headerMeta, { color: colors.muted }]}>
                  {t('chats.members', { count: chat?.participantCount ?? 0 })}
                </Text>
              )
            : undefined,
        }}
      />

      {error ? (
        <Pressable
          style={[styles.notice, { backgroundColor: colors.dangerSoft }]}
          onPress={() => load().catch(() => {})}
          accessibilityRole="button"
        >
          <Ionicons name="alert-circle" size={16} color={colors.danger} />
          <Text style={[styles.noticeText, { color: colors.danger }]}>{error}</Text>
          <Text style={[styles.noticeAction, { color: colors.danger }]}>{t('chats.retry')}</Text>
        </Pressable>
      ) : null}

      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(message) => message.id}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
        ListEmptyComponent={
          error ? undefined : (
            <View
              style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}
            >
              <Ionicons name="chatbubble-ellipses-outline" size={24} color={colors.muted} />
              <Text style={[styles.emptyTitle, { color: colors.text }]}>
                {t('chats.roomEmptyTitle')}
              </Text>
              <Text style={[styles.emptyText, { color: colors.muted }]}>
                {isGroup ? t('chats.roomEmptyGroupBody') : t('chats.roomEmptyBody')}
              </Text>
            </View>
          )
        }
        renderItem={({ item }) => (
          <MessageBubble
            message={item}
            isMine={item.senderId === myId}
            colors={colors}
            senderName={isGroup && item.senderId !== myId ? item.sender?.username ?? null : null}
            failedLabel={t('chats.failedTapToRetry')}
            unavailableLabel={t('chats.cannotRead')}
            onRetry={() => handleRetry(item)}
          />
        )}
      />

      <View
        style={[styles.composer, { backgroundColor: colors.card, borderTopColor: colors.border }]}
      >
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder={t('chats.placeholder')}
          placeholderTextColor={colors.muted}
          style={[
            styles.input,
            { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
          ]}
          multiline
          maxLength={MAX_TEXT_LENGTH}
          accessibilityLabel={t('chats.placeholder')}
        />
        <Pressable
          style={({ pressed }) => [
            styles.sendButton,
            { backgroundColor: colors.accent },
            pressed && styles.sendButtonMuted,
            !draft.trim() && styles.sendButtonDisabled,
          ]}
          onPress={handleSend}
          disabled={!draft.trim() || isSending}
          accessibilityRole="button"
          accessibilityLabel={t('chats.send')}
        >
          {isSending ? (
            <ActivityIndicator size="small" color={colors.onAccent} />
          ) : (
            <Ionicons name="send" size={17} color={colors.onAccent} />
          )}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

type MessageBubbleProps = {
  message: LocalMessage;
  isMine: boolean;
  colors: ThemeColors;
  senderName: string | null;
  failedLabel: string;
  unavailableLabel: string;
  onRetry: () => void;
};

function MessageBubble({
  message,
  isMine,
  colors,
  senderName,
  failedLabel,
  unavailableLabel,
  onRetry,
}: MessageBubbleProps) {
  const bubbleColor = isMine ? colors.accent : colors.cardMuted;
  const textColor = isMine ? colors.onAccent : colors.text;
  const stamp = message.createdAt
    ? new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  const content = (
    <View style={[styles.bubbleRow, isMine ? styles.bubbleRowMine : styles.bubbleRowTheirs]}>
      <View
        style={[
          styles.bubble,
          isMine ? styles.bubbleMine : styles.bubbleTheirs,
          { backgroundColor: bubbleColor, borderColor: isMine ? colors.accent : colors.border },
          message.pending && styles.bubblePending,
          message.failed && { borderColor: colors.danger },
        ]}
      >
        {senderName ? (
          <Text style={[styles.bubbleSender, { color: colors.accent }]} numberOfLines={1}>
            {senderName}
          </Text>
        ) : null}

        <Text style={[styles.bubbleText, { color: textColor }]}>
          {message.text ?? unavailableLabel}
        </Text>
        <View style={styles.bubbleMetaRow}>
          <Text
            style={[
              styles.bubbleMeta,
              { color: isMine ? colors.onAccent : colors.muted },
              message.pending && styles.bubbleMetaPending,
            ]}
          >
            {message.failed ? failedLabel : stamp}
          </Text>
        </View>
      </View>
    </View>
  );

  if (message.failed) {
    return (
      <Pressable onPress={onRetry} accessibilityRole="button" accessibilityLabel={failedLabel}>
        {content}
      </Pressable>
    );
  }

  return content;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  centeredText: { fontSize: 14, marginTop: 12 },
  headerMeta: { fontSize: 12 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 12,
    padding: 10,
  },
  noticeText: { flex: 1, fontSize: 12, lineHeight: 17 },
  noticeAction: { fontSize: 12, fontWeight: '700' },
  list: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16, flexGrow: 1 },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 22,
    alignItems: 'center',
    gap: 8,
    marginTop: 20,
  },
  emptyTitle: { fontSize: 15, fontWeight: '700' },
  emptyText: { fontSize: 13, lineHeight: 18, textAlign: 'center' },
  bubbleRow: { flexDirection: 'row', marginBottom: 8 },
  bubbleRowMine: { justifyContent: 'flex-end' },
  bubbleRowTheirs: { justifyContent: 'flex-start' },
  bubble: {
    maxWidth: '82%',
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 9,
    gap: 3,
  },
  bubbleMine: { borderBottomRightRadius: 6 },
  bubbleTheirs: { borderBottomLeftRadius: 6 },
  bubblePending: { opacity: 0.75 },
  bubbleSender: { fontSize: 11, fontWeight: '700' },
  bubbleText: { fontSize: 15, lineHeight: 21 },
  bubbleMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-end' },
  bubbleMeta: { fontSize: 10, opacity: 0.8 },
  bubbleMetaPending: { fontStyle: 'italic' },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    borderRadius: 13,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
  },
  sendButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonMuted: { opacity: 0.85 },
  sendButtonDisabled: { opacity: 0.45 },
});
