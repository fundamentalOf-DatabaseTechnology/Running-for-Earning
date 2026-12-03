import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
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
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { formatRunDate } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import {
  decideJoinRequest,
  fetchJoinRequests,
  type OrganizationMemberInfo,
} from '@/services/api';

type Banner = { type: 'success' | 'error'; message: string };

export default function JoinRequestsScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const orgId = Array.isArray(params.id) ? params.id[0] : params.id;

  const { token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [requests, setRequests] = useState<OrganizationMemberInfo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }

      setError(null);

      try {
        setRequests(await fetchJoinRequests(token, orgId));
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

      fetchJoinRequests(token, orgId)
        .then((next) => {
          if (!active) return;
          setRequests(next);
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

  const decide = async (request: OrganizationMemberInfo, status: 'approved' | 'rejected') => {
    if (busyId) return;

    setBusyId(request.id);
    setBanner(null);

    try {
      await decideJoinRequest(token, orgId, request.id, status);
      setRequests((previous) => previous.filter((item) => item.id !== request.id));
      setBanner({
        type: 'success',
        message: t(status === 'approved' ? 'clubs.approvedMessage' : 'clubs.rejectedMessage', {
          name: request.username,
        }),
      });
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error && err.message ? err.message : t('clubs.genericError'),
      });
    } finally {
      setBusyId(null);
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>
          {t('clubs.requestsLoading')}
        </Text>
      </View>
    );
  }

  if (error && requests.length === 0) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <View style={[styles.errorIcon, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
        </View>
        <Text style={[styles.errorTitle, { color: colors.text }]}>
          {t('clubs.requestsErrorTitle')}
        </Text>
        <Text style={[styles.centeredText, { color: colors.muted }]}>{error}</Text>
        <Pressable
          style={({ pressed }) => [
            styles.retryButton,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
          onPress={() => load()}
          accessibilityRole="button"
        >
          <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('clubs.retry')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <PageFadeIn>
      <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={() => load('refresh')}
          tintColor={colors.accent}
          colors={[colors.accent]}
        />
      }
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

      {requests.length === 0 ? (
        <View
          style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}
        >
          <View style={[styles.emptyIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="mail-open-outline" size={26} color={colors.accent} />
          </View>
          <Text style={[styles.emptyTitle, { color: colors.text }]}>{t('clubs.requestsEmpty')}</Text>
          <Text style={[styles.emptyBody, { color: colors.muted }]}>
            {t('clubs.requestsEmptyHint')}
          </Text>
        </View>
      ) : (
        requests.map((request) => (
          <RequestRow
            key={request.id}
            request={request}
            colors={colors}
            isBusy={busyId === request.id}
            isDisabled={busyId !== null && busyId !== request.id}
            onApprove={() => decide(request, 'approved')}
            onReject={() => decide(request, 'rejected')}
          />
        ))
      )}
    </ScrollView>
      </PageFadeIn>
  );
}

type RequestRowProps = {
  request: OrganizationMemberInfo;
  colors: ThemeColors;
  isBusy: boolean;
  isDisabled: boolean;
  onApprove: () => void;
  onReject: () => void;
};

function RequestRow({ request, colors, isBusy, isDisabled, onApprove, onReject }: RequestRowProps) {
  const { t, language } = useI18n();

  return (
    <View style={[styles.row, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={styles.rowTop}>
        {request.avatarUrl ? (
          <Image source={{ uri: request.avatarUrl }} style={styles.avatar} resizeMode="cover" />
        ) : (
          <View
            style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}
          >
            <Text style={[styles.avatarInitial, { color: colors.accent }]}>
              {request.username.slice(0, 1).toUpperCase()}
            </Text>
          </View>
        )}

        <View style={styles.rowInfo}>
          <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
            {request.username}
          </Text>
          <Text style={[styles.rowMeta, { color: colors.muted }]}>
            {t('clubs.requestedOn', { date: formatRunDate(request.joinedAt, language) })}
          </Text>
        </View>
      </View>

      <View style={styles.rowActions}>
        <Pressable
          style={({ pressed }) => [
            styles.approveButton,
            { backgroundColor: colors.accent },
            (pressed || isBusy) && styles.pressed,
            isDisabled && styles.disabled,
          ]}
          onPress={onApprove}
          disabled={isBusy || isDisabled}
          accessibilityRole="button"
          accessibilityLabel={`${t('clubs.approve')} ${request.username}`}
        >
          {isBusy ? (
            <ActivityIndicator size="small" color={colors.onAccent} />
          ) : (
            <Text style={[styles.approveText, { color: colors.onAccent }]}>
              {t('clubs.approve')}
            </Text>
          )}
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.rejectButton,
            { borderColor: colors.danger },
            (pressed || isBusy) && styles.pressed,
            isDisabled && styles.disabled,
          ]}
          onPress={onReject}
          disabled={isBusy || isDisabled}
          accessibilityRole="button"
          accessibilityLabel={`${t('clubs.reject')} ${request.username}`}
        >
          <Text style={[styles.rejectText, { color: colors.danger }]}>{t('clubs.reject')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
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
    paddingBottom: 32,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  row: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    marginBottom: 10,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowInfo: {
    flex: 1,
  },
  rowName: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowMeta: {
    fontSize: 12,
    marginTop: 3,
  },
  rowActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  approveButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingVertical: 11,
  },
  approveText: {
    fontSize: 14,
    fontWeight: '700',
  },
  rejectButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 11,
  },
  rejectText: {
    fontSize: 14,
    fontWeight: '600',
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
  },
  avatarPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitial: {
    fontSize: 16,
    fontWeight: '700',
  },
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
  emptyTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  emptyBody: {
    fontSize: 13,
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.6,
  },
});
