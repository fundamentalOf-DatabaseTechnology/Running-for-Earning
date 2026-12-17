import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { FadeIn, PressableScale } from '@/components/animations';
import QrScannerPanel from '@/components/QrScannerPanel';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import type { ThemeColors } from '@/lib/theme';
import {
  ApiError,
  fetchUserProfile,
  followUser,
  openChat,
  unfollowUser,
} from '@/services/api';

const USER_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

type QrTarget = {
  id: string;
  username: string;
  avatarUrl: string | null;
  isFollowing: boolean;
};

type AddByQrProps = {
  /** Called after a follow succeeds so the friends list can pick up new mutuals. */
  onFollowed: () => Promise<void> | void;
};

export default function AddByQr({ onFollowed }: AddByQrProps) {
  const { token, user } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const myId = user?._id ?? user?.id ?? '';

  const [manualId, setManualId] = useState('');
  const [target, setTarget] = useState<QrTarget | null>(null);
  const [isResolving, setIsResolving] = useState(false);
  const [isFollowBusy, setIsFollowBusy] = useState(false);
  const [isChatBusy, setIsChatBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The camera fires continuously; this guard keeps one lookup in flight.
  const scanLock = useRef(false);

  const resolve = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();

      if (!USER_ID_PATTERN.test(code)) {
        setTarget(null);
        setError(t('chats.qrInvalid'));
        return;
      }

      if (code.toLowerCase() === myId.toLowerCase()) {
        setTarget(null);
        setError(t('chats.qrSelf'));
        return;
      }

      if (scanLock.current) return;

      scanLock.current = true;
      setIsResolving(true);
      setError(null);

      try {
        const profile = await fetchUserProfile(token, code);

        if (profile.isSelf) {
          setTarget(null);
          setError(t('chats.qrSelf'));
          return;
        }

        setTarget({
          id: profile.id,
          username: profile.username,
          avatarUrl: profile.avatarUrl,
          isFollowing: profile.isFollowing,
        });
        setManualId('');
      } catch (err) {
        setTarget(null);

        if (err instanceof ApiError && err.status === 404) {
          setError(t('chats.qrUnknown'));
        } else {
          setError(err instanceof Error && err.message ? err.message : t('chats.qrError'));
        }
      } finally {
        scanLock.current = false;
        setIsResolving(false);
      }
    },
    [myId, t, token]
  );

  const toggleFollow = async () => {
    if (!target || isFollowBusy) return;

    const wasFollowing = target.isFollowing;

    setIsFollowBusy(true);
    setError(null);
    setTarget((current) => (current ? { ...current, isFollowing: !wasFollowing } : current));

    try {
      if (wasFollowing) {
        await unfollowUser(token, target.id);
      } else {
        await followUser(token, target.id);
        await onFollowed();
      }
    } catch (err) {
      // 409 means the server already matches the new state.
      if (!(err instanceof ApiError && err.status === 409)) {
        setTarget((current) =>
          current ? { ...current, isFollowing: wasFollowing } : current
        );
        setError(
          err instanceof Error && err.message ? err.message : t('profile.followError')
        );
      }
    } finally {
      setIsFollowBusy(false);
    }
  };

  const startChat = async () => {
    if (!target || isChatBusy) return;

    setIsChatBusy(true);
    setError(null);

    try {
      const chat = await openChat(token, target.id);
      router.replace(`/(app)/chats/${chat.id}`);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('chats.openError'));
    } finally {
      setIsChatBusy(false);
    }
  };

  const clearTarget = () => {
    setTarget(null);
    setError(null);
  };

  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('chats.qrAdd')}</Text>
      <Text style={[styles.sectionHint, { color: colors.muted }]}>{t('chats.qrHint')}</Text>

      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={styles.qrBody}>
          <QrScannerPanel
            canScan={!isResolving && !target}
            colors={colors}
            isBusy={isResolving}
            onScan={resolve}
            labels={{
              permission: t('chats.qrPermission'),
              grant: t('chats.qrGrant'),
              webHint: t('chats.qrWebHint'),
              cameraUnavailable: t('chats.qrCameraUnavailable'),
            }}
          />

          <View style={styles.manualRow}>
            <TextInput
              value={manualId}
              onChangeText={setManualId}
              onSubmitEditing={() => resolve(manualId)}
              placeholder={t('chats.qrManualPlaceholder')}
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              style={[
                styles.input,
                styles.manualInput,
                { backgroundColor: colors.cardMuted, borderColor: colors.border, color: colors.text },
              ]}
              accessibilityLabel={t('chats.qrManualPlaceholder')}
            />
            <PressableScale
              scaleTo={0.95}
              style={[
                styles.lookupButton,
                { backgroundColor: colors.accent },
                (isResolving || manualId.trim().length === 0) && styles.disabled,
              ]}
              onPress={() => resolve(manualId)}
              disabled={isResolving || manualId.trim().length === 0}
              accessibilityRole="button"
              accessibilityLabel={t('chats.qrLookup')}
            >
              {isResolving ? (
                <ActivityIndicator size="small" color={colors.onAccent} />
              ) : (
                <Ionicons name="search" size={18} color={colors.onAccent} />
              )}
            </PressableScale>
          </View>

          <PressableScale
            scaleTo={0.97}
            style={[styles.myQrButton, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}
            onPress={() => router.push('/(app)/my-qr')}
            accessibilityRole="button"
          >
            <Ionicons name="qr-code-outline" size={17} color={colors.text} />
            <Text style={[styles.myQrButtonText, { color: colors.text }]}>
              {t('chats.qrMyCode')}
            </Text>
          </PressableScale>
        </View>
      </View>

      {error ? (
        <View style={[styles.notice, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="alert-circle" size={16} color={colors.danger} />
          <Text style={[styles.noticeText, { color: colors.danger }]}>{error}</Text>
        </View>
      ) : null}

      {target ? (
        <FadeIn>
          <View style={[styles.card, styles.resultCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <PressableScale
              scaleTo={0.98}
              style={styles.resultRow}
              onPress={() => router.push(`/(app)/profile/${target.id}`)}
              accessibilityRole="button"
              accessibilityLabel={`${target.username} — ${t('chats.qrProfile')}`}
            >
              <TargetAvatar target={target} colors={colors} />
              <View style={styles.resultBody}>
                <Text style={[styles.resultName, { color: colors.text }]} numberOfLines={1}>
                  {target.username}
                </Text>
                <Text style={[styles.resultHint, { color: colors.muted }]}>
                  {target.isFollowing ? t('chats.qrFollowingHint') : t('chats.qrFollowHint')}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.muted} />
            </PressableScale>

            <View style={styles.actionRow}>
              <PressableScale
                scaleTo={0.97}
                style={[
                  styles.actionButton,
                  {
                    backgroundColor: target.isFollowing ? colors.cardMuted : colors.accent,
                    borderColor: target.isFollowing ? colors.border : colors.accent,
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
                    color={target.isFollowing ? colors.text : colors.onAccent}
                  />
                ) : (
                  <Ionicons
                    name={target.isFollowing ? 'person-remove-outline' : 'person-add-outline'}
                    size={17}
                    color={target.isFollowing ? colors.text : colors.onAccent}
                  />
                )}
                <Text
                  style={[
                    styles.actionButtonText,
                    { color: target.isFollowing ? colors.text : colors.onAccent },
                  ]}
                >
                  {target.isFollowing ? t('profile.unfollow') : t('profile.follow')}
                </Text>
              </PressableScale>

              <PressableScale
                scaleTo={0.97}
                style={[
                  styles.actionButton,
                  { backgroundColor: colors.cardMuted, borderColor: colors.border },
                  isChatBusy && styles.disabled,
                ]}
                onPress={startChat}
                disabled={isChatBusy}
                accessibilityRole="button"
              >
                {isChatBusy ? (
                  <ActivityIndicator size="small" color={colors.text} />
                ) : (
                  <Ionicons name="chatbubble-ellipses-outline" size={17} color={colors.text} />
                )}
                <Text style={[styles.actionButtonText, { color: colors.text }]}>
                  {t('chats.message')}
                </Text>
              </PressableScale>
            </View>

            <PressableScale
              scaleTo={0.96}
              style={styles.scanAgainButton}
              onPress={clearTarget}
              accessibilityRole="button"
            >
              <Ionicons name="qr-code-outline" size={16} color={colors.accent} />
              <Text style={[styles.scanAgainText, { color: colors.accent }]}>
                {t('chats.qrScanAgain')}
              </Text>
            </PressableScale>
          </View>
        </FadeIn>
      ) : null}
    </View>
  );
}

function TargetAvatar({ target, colors }: { target: QrTarget; colors: ThemeColors }) {
  if (target.avatarUrl) {
    return <Image source={{ uri: target.avatarUrl }} style={styles.avatar} resizeMode="cover" />;
  }

  return (
    <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
      <Text style={[styles.avatarInitial, { color: colors.accent }]}>
        {target.username.slice(0, 1).toUpperCase()}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginBottom: 4 },
  sectionTitle: { fontSize: 18, fontWeight: '700', marginTop: 12 },
  sectionHint: { fontSize: 12, marginTop: 4, marginBottom: 10, lineHeight: 17 },
  card: { borderRadius: 18, borderWidth: 1, overflow: 'hidden' },
  qrBody: { padding: 14, gap: 12 },
  manualRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  input: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 15,
  },
  manualInput: { flex: 1 },
  lookupButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.6 },
  myQrButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 12,
    minHeight: 44,
  },
  myQrButtonText: { fontSize: 14, fontWeight: '700' },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 10,
  },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  resultCard: { padding: 14, gap: 12, marginTop: 12 },
  resultRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  resultBody: { flex: 1, gap: 2 },
  resultName: { fontSize: 16, fontWeight: '700' },
  resultHint: { fontSize: 12, lineHeight: 17 },
  avatar: { width: 44, height: 44, borderRadius: 22 },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 17, fontWeight: '700' },
  actionRow: { flexDirection: 'row', gap: 10 },
  actionButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 12,
    minHeight: 44,
  },
  actionButtonText: { fontSize: 14, fontWeight: '700' },
  scanAgainButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
  },
  scanAgainText: { fontSize: 13, fontWeight: '700' },
});
