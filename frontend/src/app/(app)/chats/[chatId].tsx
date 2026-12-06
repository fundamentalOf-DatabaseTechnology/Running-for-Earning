import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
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
import {
  decryptGroupMessage,
  decryptMessage,
  encryptGroupMessage,
  encryptMessage,
  ensureChatIdentity,
  safetyNumber,
  type ChatKeyPair,
  type GroupEnvelope,
  type MessageEnvelope,
} from '@/lib/e2ee';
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

type AnyEnvelope = MessageEnvelope | GroupEnvelope;

/** A message plus its locally decrypted text and delivery state. */
type LocalMessage = ChatMessage & {
  plaintext: string | null;
  envelope?: AnyEnvelope;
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
  const [keys, setKeys] = useState<ChatKeyPair | null>(null);
  const [keyStatus, setKeyStatus] = useState<'loading' | 'ready' | 'unusable'>('loading');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [title, setTitle] = useState(nameParam ?? t('chats.title'));
  const [showSafety, setShowSafety] = useState(false);

  const isGroup = (chat?.kind ?? 'direct') !== 'direct';
  const otherUser = chat?.otherUser ?? null;

  const decryptList = useCallback(
    (list: ChatMessage[], identity: ChatKeyPair, viewerId: string, grouped: boolean) =>
      list.map<LocalMessage>((message) => {
        const isMine = message.senderId === viewerId;
        const senderKey = isMine ? null : message.sender?.chatPublicKey ?? null;

        return {
          ...message,
          plaintext: grouped
            ? decryptGroupMessage(message, identity, senderKey, isMine, viewerId)
            : decryptMessage(message, identity, senderKey, isMine),
        };
      }),
    []
  );

  const load = useCallback(async () => {
    const [incoming, summary] = await Promise.all([
      fetchChatMessages(token, chatId),
      fetchChat(token, chatId),
    ]);

    setChat(summary);
    setTitle(summary.name ?? summary.otherUser?.username ?? t('chats.title'));

    const identity = await ensureChatIdentity(myId, token, user?.chatPublicKey ?? null);

    if (!identity.keys || identity.status !== 'ready') {
      setKeyStatus('unusable');
      // Still show the thread, just without readable text.
      setMessages(incoming.map((message) => ({ ...message, plaintext: null })));
      setError(null);
      return;
    }

    const identityKeys = identity.keys;
    setKeys(identityKeys);
    setKeyStatus('ready');
    setMessages((current) =>
      mergeMessages(
        current,
        decryptList(incoming, identityKeys, myId, summary.kind !== 'direct')
      )
    );
    setError(null);
  }, [token, chatId, myId, user?.chatPublicKey, decryptList, t]);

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

  const deliver = async (optimistic: LocalMessage, envelope: AnyEnvelope) => {
    try {
      const saved = await sendChatMessage(token, chatId, envelope);
      setMessages((current) =>
        current.map((message) =>
          message.id === optimistic.id
            ? { ...saved, plaintext: optimistic.plaintext, envelope }
            : message
        )
      );
    } catch {
      setMessages((current) =>
        current.map((message) =>
          message.id === optimistic.id ? { ...message, pending: false, failed: true } : message
        )
      );
    }
  };

  // Everyone except me, with the identity key needed to wrap the content key.
  const otherMembers = (chat?.participants ?? []).filter(
    (participant) => participant.id !== myId
  );
  const membersWithKeys = otherMembers.filter((participant) => participant.chatPublicKey);
  const membersWithoutKeys = otherMembers.length - membersWithKeys.length;

  const canSend = Boolean(keys) && (isGroup ? membersWithKeys.length > 0 : Boolean(otherUser?.chatPublicKey));

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || isSending) return;

    if (!keys || !canSend) {
      if (!isGroup && otherUser) {
        setError(t('chats.recipientNoKey', { name: otherUser.username }));
      }
      return;
    }

    let envelope: AnyEnvelope;

    try {
      envelope = isGroup
        ? encryptGroupMessage(
            text,
            keys,
            myId,
            membersWithKeys.map((member) => ({
              userId: member.id,
              publicKey: member.chatPublicKey as string,
            }))
          )
        : encryptMessage(text, keys, otherUser?.chatPublicKey as string);
    } catch {
      setError(t('chats.encryptError'));
      return;
    }

    const wrapped = 'wrappedKeys' in envelope ? envelope.wrappedKeys : [];

    const optimistic: LocalMessage = {
      id: `local-${Date.now()}`,
      chatId,
      senderId: myId,
      sender: null,
      scheme: envelope.scheme,
      ciphertext: envelope.ciphertext,
      nonce: envelope.nonce,
      senderKey: envelope.senderKey,
      wrappedKey: 'wrappedKey' in envelope ? envelope.wrappedKey : '',
      keyNonce: 'keyNonce' in envelope ? envelope.keyNonce : '',
      wrappedKeys: wrapped,
      readBy: [],
      createdAt: new Date().toISOString(),
      plaintext: text,
      envelope,
      pending: true,
    };

    setMessages((current) => [...current, optimistic]);
    setDraft('');
    setIsSending(true);

    try {
      await deliver(optimistic, envelope);
    } finally {
      setIsSending(false);
    }
  };

  const handleRetry = async (failed: LocalMessage) => {
    if (!failed.envelope || !failed.plaintext) return;

    setMessages((current) =>
      current.map((message) =>
        message.id === failed.id ? { ...message, pending: true, failed: false } : message
      )
    );

    await deliver({ ...failed, pending: true, failed: false }, failed.envelope);
  };

  const fingerprint =
    !isGroup && keys && otherUser?.chatPublicKey
      ? safetyNumber(keys.publicKey, otherUser.chatPublicKey)
      : null;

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
          headerRight: () =>
            fingerprint ? (
              <Pressable
                onPress={() => setShowSafety(true)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('chats.safetyNumber')}
              >
                <Ionicons name="lock-closed" size={18} color={colors.accent} />
              </Pressable>
            ) : isGroup ? (
              <Text style={[styles.headerMeta, { color: colors.muted }]}>
                {t('chats.members', { count: chat?.participantCount ?? 0 })}
              </Text>
            ) : null,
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

      {keyStatus === 'unusable' ? (
        <View style={[styles.notice, { backgroundColor: colors.cardMuted }]}>
          <Ionicons name="lock-closed" size={16} color={colors.muted} />
          <Text style={[styles.noticeText, { color: colors.muted }]}>{t('chats.keyMismatch')}</Text>
        </View>
      ) : null}

      {!isGroup && otherUser && !otherUser.chatPublicKey ? (
        <View style={[styles.notice, { backgroundColor: colors.cardMuted }]}>
          <Ionicons name="key-outline" size={16} color={colors.muted} />
          <Text style={[styles.noticeText, { color: colors.muted }]}>
            {t('chats.recipientNoKey', { name: otherUser.username })}
          </Text>
        </View>
      ) : null}

      {isGroup && membersWithoutKeys > 0 ? (
        <View style={[styles.notice, { backgroundColor: colors.cardMuted }]}>
          <Ionicons name="key-outline" size={16} color={colors.muted} />
          <Text style={[styles.noticeText, { color: colors.muted }]}>
            {t('chats.membersWithoutKey', { count: membersWithoutKeys })}
          </Text>
        </View>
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
            lockedLabel={t('chats.cannotRead')}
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
          editable={canSend}
          accessibilityLabel={t('chats.placeholder')}
        />
        <Pressable
          style={({ pressed }) => [
            styles.sendButton,
            { backgroundColor: colors.accent },
            pressed && styles.sendButtonMuted,
            (!draft.trim() || !canSend) && styles.sendButtonDisabled,
          ]}
          onPress={handleSend}
          disabled={!draft.trim() || isSending || !canSend}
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

      <Modal
        visible={showSafety}
        transparent
        animationType="fade"
        onRequestClose={() => setShowSafety(false)}
      >
        <View style={styles.sheetBackdrop}>
          <Pressable
            style={styles.sheetDismiss}
            onPress={() => setShowSafety(false)}
            accessibilityRole="button"
            accessibilityLabel={t('chats.close')}
          />
          <View style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.sheetTitleRow}>
              <Ionicons name="shield-checkmark" size={18} color={colors.accent} />
              <Text style={[styles.sheetTitle, { color: colors.text }]}>
                {t('chats.safetyNumber')}
              </Text>
            </View>

            <Text style={[styles.sheetBody, { color: colors.muted }]}>
              {t('chats.safetyHint', { name: otherUser?.username ?? t('chats.unknownUser') })}
            </Text>

            <View style={[styles.fingerprint, { backgroundColor: colors.cardMuted }]}>
              <Text style={[styles.fingerprintText, { color: colors.text }]}>{fingerprint}</Text>
            </View>

            <Text style={[styles.sheetFootnote, { color: colors.muted }]}>
              {t('chats.safetyFootnote')}
            </Text>

            <Pressable
              style={({ pressed }) => [
                styles.sheetAction,
                { borderColor: colors.border },
                pressed && styles.sendButtonMuted,
              ]}
              onPress={() => setShowSafety(false)}
              accessibilityRole="button"
            >
              <Text style={[styles.sheetActionText, { color: colors.text }]}>
                {t('chats.close')}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

type MessageBubbleProps = {
  message: LocalMessage;
  isMine: boolean;
  colors: ThemeColors;
  senderName: string | null;
  failedLabel: string;
  lockedLabel: string;
  onRetry: () => void;
};

function MessageBubble({
  message,
  isMine,
  colors,
  senderName,
  failedLabel,
  lockedLabel,
  onRetry,
}: MessageBubbleProps) {
  const isLocked = message.plaintext === null;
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

        <Text
          style={[
            styles.bubbleText,
            { color: isLocked ? (isMine ? colors.onAccent : colors.muted) : textColor },
            isLocked && styles.bubbleTextLocked,
          ]}
        >
          {message.plaintext ?? lockedLabel}
        </Text>
        <View style={styles.bubbleMetaRow}>
          <Ionicons
            name={isLocked ? 'lock-closed' : 'lock-closed-outline'}
            size={9}
            color={isMine ? colors.onAccent : colors.muted}
          />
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
  bubbleTextLocked: { fontStyle: 'italic' },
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
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  sheetDismiss: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  sheet: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
    gap: 10,
    // The dismiss layer is absolutely positioned and would otherwise paint
    // above this in-flow card on web.
    zIndex: 1,
  },
  sheetTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sheetTitle: { fontSize: 16, fontWeight: '700' },
  sheetBody: { fontSize: 13, lineHeight: 18 },
  fingerprint: { borderRadius: 12, padding: 12 },
  fingerprintText: {
    fontSize: 14,
    lineHeight: 22,
    letterSpacing: 1.2,
    fontVariant: ['tabular-nums'],
  },
  sheetFootnote: { fontSize: 11, lineHeight: 16 },
  sheetAction: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 12,
  },
  sheetActionText: { fontSize: 15, fontWeight: '700' },
});
