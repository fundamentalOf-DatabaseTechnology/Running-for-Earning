import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { formatRunDate, getTimeAgo } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import { addComment, deleteComment, fetchComments, type FeedComment } from '@/services/api';

type Banner = { type: 'success' | 'error'; message: string };
type Translate = (key: string, options?: Record<string, string | number>) => string;

function formatCommentTime(isoDate: string, language: string, t: Translate) {
  const when = getTimeAgo(isoDate);

  if (when.key === 'now') return t('feed.timeNow');
  if (when.key === 'days' && when.count > 6) return formatRunDate(isoDate, language);

  return t(`feed.time${when.key[0].toUpperCase()}${when.key.slice(1)}`, { count: when.count });
}

export default function CommentsScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const activityId = Array.isArray(params.id) ? params.id[0] : params.id;

  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t, language } = useI18n();

  const [comments, setComments] = useState<FeedComment[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);

  useEffect(() => {
    let active = true;

    fetchComments(token, activityId)
      .then((next) => {
        if (!active) return;
        setComments(next);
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
  }, [token, activityId]);

  const handleSend = async () => {
    const trimmed = text.trim();

    if (!trimmed || isSending) return;

    setIsSending(true);
    setBanner(null);

    try {
      const created = await addComment(token, activityId, trimmed);
      setComments((previous) => [...previous, created]);
      setText('');
      setBanner({ type: 'success', message: t('feed.commentAdded') });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('feed.commentError'),
      });
    } finally {
      setIsSending(false);
    }
  };

  const handleDelete = useCallback(
    async (comment: FeedComment) => {
      if (busyId) return;

      setBusyId(comment.id);
      setBanner(null);

      try {
        await deleteComment(token, comment.id);
        setComments((previous) => previous.filter((row) => row.id !== comment.id));
        setConfirmId(null);
        setBanner({ type: 'success', message: t('feed.deleted') });
      } catch (err) {
        setConfirmId(null);
        setBanner({
          type: 'error',
          message: err instanceof Error && err.message ? err.message : t('feed.commentError'),
        });
      } finally {
        setBusyId(null);
      }
    },
    [busyId, token, t]
  );

  const myId = user?._id ?? user?.id ?? '';
  const canModerate = (comment: FeedComment) =>
    user?.role === 'admin' || comment.userId === myId;

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <PageFadeIn>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {banner ? (
          <View
            style={[
              styles.banner,
              {
                backgroundColor: banner.type === 'success' ? colors.accentSoft : colors.dangerSoft,
              },
            ]}
          >
            <Ionicons
              name={banner.type === 'success' ? 'checkmark-circle' : 'alert-circle'}
              size={18}
              color={banner.type === 'success' ? colors.accent : colors.danger}
            />
            <Text
              style={[
                styles.bannerText,
                { color: banner.type === 'success' ? colors.accent : colors.danger },
              ]}
            >
              {banner.message}
            </Text>
          </View>
        ) : null}

        {isLoading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator color={colors.accent} />
            <Text style={[styles.loadingText, { color: colors.muted }]}>
              {t('feed.commentsLoading')}
            </Text>
          </View>
        ) : error && comments.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.danger }]}>{error}</Text>
        ) : comments.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.muted }]}>{t('feed.commentsEmpty')}</Text>
        ) : (
          comments.map((comment) => (
            <CommentRow
              key={comment.id}
              comment={comment}
              colors={colors}
              label={formatCommentTime(comment.createdAt, language, t)}
              canDelete={canModerate(comment)}
              isBusy={busyId === comment.id}
              isConfirming={confirmId === comment.id}
              onAskDelete={() => setConfirmId(comment.id)}
              onCancel={() => setConfirmId(null)}
              onDelete={() => handleDelete(comment)}
            />
          ))
        )}
      </ScrollView>
      </PageFadeIn>

      <View style={[styles.composer, { borderTopColor: colors.border, backgroundColor: colors.card }]}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={t('feed.commentPlaceholder')}
          placeholderTextColor={colors.muted}
          maxLength={500}
          multiline
          editable={!isSending}
          style={[
            styles.input,
            { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
          ]}
        />
        <Pressable
          style={({ pressed }) => [
            styles.sendButton,
            { backgroundColor: colors.accent },
            (!text.trim() || isSending) && styles.disabled,
            pressed && styles.pressed,
          ]}
          onPress={handleSend}
          disabled={!text.trim() || isSending}
          accessibilityRole="button"
          accessibilityLabel={t('feed.send')}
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

type CommentRowProps = {
  comment: FeedComment;
  colors: ThemeColors;
  label: string;
  canDelete: boolean;
  isBusy: boolean;
  isConfirming: boolean;
  onAskDelete: () => void;
  onCancel: () => void;
  onDelete: () => void;
};

function CommentRow({
  comment,
  colors,
  label,
  canDelete,
  isBusy,
  isConfirming,
  onAskDelete,
  onCancel,
  onDelete,
}: CommentRowProps) {
  const { t } = useI18n();

  return (
    <View style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.rowTop}>
        {comment.avatarUrl ? (
          <Image source={{ uri: comment.avatarUrl }} style={styles.avatar} resizeMode="cover" />
        ) : (
          <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
            <Text style={[styles.avatarInitial, { color: colors.accent }]}>
              {comment.username.slice(0, 1).toUpperCase()}
            </Text>
          </View>
        )}

        <View style={styles.rowBody}>
          <View style={styles.rowHeader}>
            <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
              {comment.username}
            </Text>
            <Text style={[styles.rowTime, { color: colors.muted }]}>{label}</Text>
          </View>
          <Text style={[styles.rowText, { color: colors.text }]}>{comment.text}</Text>
        </View>

        {canDelete ? (
          <Pressable
            style={({ pressed }) => [styles.deleteButton, pressed && styles.pressed]}
            onPress={onAskDelete}
            disabled={isBusy}
            accessibilityRole="button"
            accessibilityLabel={t('feed.deleteComment')}
          >
            <Ionicons name="trash-outline" size={16} color={colors.danger} />
          </Pressable>
        ) : null}
      </View>

      {isConfirming ? (
        <View style={[styles.confirm, { borderTopColor: colors.border }]}>
          <Text style={[styles.confirmTitle, { color: colors.text }]}>
            {t('feed.deleteConfirmTitle')}
          </Text>
          <Text style={[styles.confirmBody, { color: colors.muted }]}>
            {t('feed.deleteConfirmBody')}
          </Text>
          <View style={styles.confirmActions}>
            <Pressable
              style={({ pressed }) => [
                styles.confirmCancel,
                { borderColor: colors.border },
                pressed && styles.pressed,
              ]}
              onPress={onCancel}
              disabled={isBusy}
              accessibilityRole="button"
            >
              <Text style={[styles.confirmCancelText, { color: colors.text }]}>
                {t('feed.cancel')}
              </Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.confirmDelete,
                { backgroundColor: colors.danger },
                pressed && styles.pressed,
              ]}
              onPress={onDelete}
              disabled={isBusy}
              accessibilityRole="button"
            >
              {isBusy ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <Text style={styles.confirmDeleteText}>{t('feed.delete')}</Text>
              )}
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 24 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  loadingText: { fontSize: 13 },
  emptyText: { fontSize: 13, textAlign: 'center', paddingVertical: 20 },
  row: { borderRadius: 14, borderWidth: 1, padding: 12, marginBottom: 10 },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  avatar: { width: 34, height: 34, borderRadius: 17 },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 14, fontWeight: '700' },
  rowBody: { flex: 1 },
  rowHeader: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
  rowName: { fontSize: 14, fontWeight: '700' },
  rowTime: { fontSize: 11 },
  rowText: { fontSize: 14, marginTop: 3, lineHeight: 19 },
  deleteButton: { padding: 4 },
  confirm: { borderTopWidth: 1, marginTop: 10, paddingTop: 10 },
  confirmTitle: { fontSize: 14, fontWeight: '700' },
  confirmBody: { fontSize: 12, marginTop: 3 },
  confirmActions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  confirmCancel: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    borderWidth: 1,
    paddingVertical: 9,
  },
  confirmCancelText: { fontSize: 13, fontWeight: '600' },
  confirmDelete: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    paddingVertical: 9,
  },
  confirmDeleteText: { fontSize: 13, fontWeight: '700', color: '#ffffff' },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
  input: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    maxHeight: 100,
  },
  sendButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.5 },
});
