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

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { PageFadeIn, PressableScale } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import type { ThemeColors } from '@/lib/theme';
import {
  ApiError,
  fetchOrganization,
  joinOrganization,
  leaveOrganization,
  type OrganizationDetail,
  type OrganizationMemberInfo,
} from '@/services/api';

type Banner = { type: 'success' | 'error'; message: string };

export default function ClubDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const orgId = Array.isArray(params.id) ? params.id[0] : params.id;

  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [detail, setDetail] = useState<OrganizationDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isActing, setIsActing] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const reload = useCallback(
    async (mode: 'initial' | 'refresh' | 'silent' = 'silent') => {
      if (mode === 'refresh') setIsRefreshing(true);
      if (mode === 'initial') setIsLoading(true);

      try {
        const next = await fetchOrganization(token, orgId);
        setDetail(next);
        setError(null);
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Request failed');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [token, orgId]
  );

  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchOrganization(token, orgId)
        .then((next) => {
          if (!active) return;
          setDetail(next);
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
    }, [token, orgId])
  );

  const handleJoin = async () => {
    if (isActing) return;

    setIsActing(true);
    setBanner(null);

    try {
      await joinOrganization(token, orgId);
      await reload();
      setBanner({ type: 'success', message: t('clubs.joinSuccess') });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await reload();
        setBanner({ type: 'error', message: t('clubs.pending') });
      } else {
        setBanner({
          type: 'error',
          message: err instanceof Error && err.message ? err.message : t('clubs.genericError'),
        });
      }
    } finally {
      setIsActing(false);
    }
  };

  const handleLeave = async () => {
    if (isActing) return;

    setIsActing(true);
    setBanner(null);

    try {
      await leaveOrganization(token, orgId);
      await reload();
      setConfirmLeave(false);
      setBanner({ type: 'success', message: t('clubs.leaveSuccess') });
    } catch (err) {
      setConfirmLeave(false);
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('clubs.genericError'),
      });
    } finally {
      setIsActing(false);
    }
  };

  const myId = user?._id ?? user?.id ?? '';

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('clubs.loading')}</Text>
      </View>
    );
  }

  if (!detail) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <View style={[styles.errorIcon, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
        </View>
        <Text style={[styles.errorTitle, { color: colors.text }]}>{t('clubs.errorTitle')}</Text>
        <Text style={[styles.centeredText, { color: colors.muted }]}>{error ?? ''}</Text>
        <Pressable
          style={({ pressed }) => [
            styles.retryButton,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
          onPress={() => reload('initial')}
          accessibilityRole="button"
        >
          <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('clubs.retry')}</Text>
        </Pressable>
      </View>
    );
  }

  const organization = detail.organization;
  const myStatus = detail.myStatus;
  const isMember = myStatus === 'approved';
  const isPending = myStatus === 'pending';
  const isCreator = Boolean(myId && organization.creatorId === myId);
  const canManage = user?.role === 'admin' || isCreator;
  const canRequest = user?.role === 'runner' && !isMember && !isPending;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen options={{ title: organization.name }} />

      <PageFadeIn>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => reload('refresh')}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        <View style={[styles.headerCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {organization.logoUrl ? (
            <Image source={{ uri: organization.logoUrl }} style={styles.logo} resizeMode="cover" />
          ) : (
            <View style={[styles.logo, styles.logoPlaceholder, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="people" size={28} color={colors.accent} />
            </View>
          )}

          <Text style={[styles.name, { color: colors.text }]}>{organization.name}</Text>

          {organization.description ? (
            <Text style={[styles.description, { color: colors.muted }]}>
              {organization.description}
            </Text>
          ) : null}

          <View style={styles.headerMeta}>
            <Ionicons name="person-circle-outline" size={14} color={colors.muted} />
            <Text style={[styles.metaText, { color: colors.muted }]}>
              {t('clubs.createdBy', { name: organization.creatorUsername })}
            </Text>
            <Text style={[styles.metaDot, { color: colors.muted }]}>·</Text>
            <Ionicons name="people-outline" size={14} color={colors.muted} />
            <Text style={[styles.metaText, { color: colors.muted }]}>
              {t('clubs.members', { count: organization.memberCount })}
            </Text>
          </View>
        </View>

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

        {canManage ? (
          <Pressable
            style={({ pressed }) => [
              styles.secondaryButton,
              { borderColor: colors.accent },
              pressed && styles.pressed,
            ]}
            onPress={() => router.push(`/(app)/clubs/${orgId}/requests`)}
            accessibilityRole="button"
          >
            <Ionicons name="checkmark-done-outline" size={18} color={colors.accent} />
            <Text style={[styles.secondaryText, { color: colors.accent }]}>
              {t('clubs.manageRequests')}
            </Text>
          </Pressable>
        ) : null}

        {isPending ? (
          <View
            style={[
              styles.disabledButton,
              { backgroundColor: colors.cardMuted, borderColor: colors.border },
            ]}
          >
            <Ionicons name="time-outline" size={18} color={colors.muted} />
            <Text style={[styles.disabledText, { color: colors.muted }]}>{t('clubs.pending')}</Text>
          </View>
        ) : null}

        {canRequest ? (
          <Pressable
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: colors.accent },
              (pressed || isActing) && styles.pressed,
              isActing && styles.disabled,
            ]}
            onPress={handleJoin}
            disabled={isActing}
            accessibilityRole="button"
          >
            {isActing ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Ionicons name="add-circle-outline" size={18} color={colors.onAccent} />
            )}
            <Text style={[styles.primaryText, { color: colors.onAccent }]}>
              {isActing ? t('clubs.requesting') : t('clubs.requestToJoin')}
            </Text>
          </Pressable>
        ) : null}

        {isMember ? (
          <Pressable
            style={({ pressed }) => [
              styles.dangerButton,
              { borderColor: colors.danger },
              pressed && styles.pressed,
            ]}
            onPress={() => setConfirmLeave(true)}
            accessibilityRole="button"
          >
            <Ionicons name="exit-outline" size={18} color={colors.danger} />
            <Text style={[styles.dangerText, { color: colors.danger }]}>{t('clubs.leave')}</Text>
          </Pressable>
        ) : null}

        {confirmLeave ? (
          <View
            style={[styles.confirmCard, { backgroundColor: colors.card, borderColor: colors.danger }]}
          >
            <Text style={[styles.confirmTitle, { color: colors.text }]}>
              {t('clubs.leaveConfirmTitle')}
            </Text>
            <Text style={[styles.confirmBody, { color: colors.muted }]}>
              {t('clubs.leaveConfirmBody')}
            </Text>
            <View style={styles.confirmActions}>
              <Pressable
                style={({ pressed }) => [
                  styles.confirmCancel,
                  { borderColor: colors.border },
                  pressed && styles.pressed,
                ]}
                onPress={() => setConfirmLeave(false)}
                disabled={isActing}
                accessibilityRole="button"
              >
                <Text style={[styles.confirmCancelText, { color: colors.text }]}>
                  {t('clubs.cancel')}
                </Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.confirmLeave,
                  { backgroundColor: colors.danger },
                  (pressed || isActing) && styles.pressed,
                ]}
                onPress={handleLeave}
                disabled={isActing}
                accessibilityRole="button"
              >
                {isActing ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.confirmLeaveText}>
                    {isActing ? t('clubs.leaving') : t('clubs.leave')}
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        ) : null}

        <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('clubs.membersTitle')}</Text>

        {detail.members.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>{t('clubs.membersEmpty')}</Text>
          </View>
        ) : (
          detail.members.map((member) => (
            <MemberRow key={member.id} member={member} colors={colors} />
          ))
        )}
      </ScrollView>
      </PageFadeIn>
    </View>
  );
}

type MemberRowProps = {
  member: OrganizationMemberInfo;
  colors: ThemeColors;
};

function MemberRow({ member, colors }: MemberRowProps) {
  return (
    <PressableScale
      scaleTo={0.98}
      style={styles.memberRow}
      onPress={() => router.push(`/(app)/profile/${member.userId}`)}
      disabled={!member.userId}
      accessibilityRole="button"
      accessibilityLabel={member.username}
    >
      {member.avatarUrl ? (
        <Image source={{ uri: member.avatarUrl }} style={styles.avatar} resizeMode="cover" />
      ) : (
        <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
          <Text style={[styles.avatarInitial, { color: colors.accent }]}>
            {member.username.slice(0, 1).toUpperCase()}
          </Text>
        </View>
      )}
      <Text style={[styles.memberName, { color: colors.text }]} numberOfLines={1}>
        {member.username}
      </Text>
      <Ionicons name="chevron-forward" size={16} color={colors.muted} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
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
  errorTitle: {
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
  },
  retryButton: {
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 28,
    marginTop: 20,
  },
  retryText: {
    fontSize: 15,
    fontWeight: '600',
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 40,
  },
  headerCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
    alignItems: 'center',
  },
  logo: {
    width: 72,
    height: 72,
    borderRadius: 22,
  },
  logoPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: {
    fontSize: 22,
    fontWeight: '700',
    marginTop: 12,
    textAlign: 'center',
  },
  description: {
    fontSize: 14,
    marginTop: 6,
    textAlign: 'center',
    lineHeight: 20,
  },
  headerMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 12,
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  metaText: {
    fontSize: 12,
  },
  metaDot: {
    fontSize: 12,
    marginHorizontal: 2,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 16,
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 16,
  },
  primaryText: {
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 13,
    marginTop: 16,
  },
  secondaryText: {
    fontSize: 15,
    fontWeight: '600',
  },
  dangerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 13,
    marginTop: 12,
  },
  dangerText: {
    fontSize: 15,
    fontWeight: '600',
  },
  disabledButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 14,
    marginTop: 16,
  },
  disabledText: {
    fontSize: 15,
    fontWeight: '600',
  },
  confirmCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    marginTop: 12,
  },
  confirmTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  confirmBody: {
    fontSize: 13,
    marginTop: 4,
    lineHeight: 18,
  },
  confirmActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  confirmCancel: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 11,
  },
  confirmCancelText: {
    fontSize: 14,
    fontWeight: '600',
  },
  confirmLeave: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingVertical: 11,
  },
  confirmLeaveText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#ffffff',
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.6,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginTop: 28,
    marginBottom: 12,
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 13,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  avatarPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitial: {
    fontSize: 15,
    fontWeight: '700',
  },
  memberName: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
  },
});
