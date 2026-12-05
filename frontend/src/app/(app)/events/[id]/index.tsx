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
import { formatRunDate } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import {
  ApiError,
  cancelEventRegistration,
  fetchEvent,
  registerForEvent,
  type EventDetail,
  type EventParticipantInfo,
} from '@/services/api';

type Banner = { type: 'success' | 'error'; message: string };

export default function EventDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;

  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t, language } = useI18n();

  const [detail, setDetail] = useState<EventDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isActing, setIsActing] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const reload = useCallback(async () => {
    const next = await fetchEvent(token, eventId);
    setDetail(next);
    setError(null);
  }, [token, eventId]);

  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchEvent(token, eventId)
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
    }, [token, eventId])
  );

  const describeError = (err: unknown) => {
    if (err instanceof ApiError) {
      if (err.status === 409) return t('events.full');
      if (err.status === 400) return t('events.past');
    }
    return err instanceof Error && err.message ? err.message : t('events.genericError');
  };

  const handleRegister = async () => {
    if (isActing) return;

    setIsActing(true);
    setBanner(null);

    try {
      await registerForEvent(token, eventId);
      await reload();
      setBanner({ type: 'success', message: t('events.registerSuccess') });
    } catch (err) {
      setBanner({ type: 'error', message: describeError(err) });
      await reload().catch(() => {});
    } finally {
      setIsActing(false);
    }
  };

  const handleCancel = async () => {
    if (isActing) return;

    setIsActing(true);
    setBanner(null);

    try {
      await cancelEventRegistration(token, eventId);
      await reload();
      setConfirmCancel(false);
      setBanner({ type: 'success', message: t('events.cancelSuccess') });
    } catch (err) {
      setConfirmCancel(false);
      setBanner({ type: 'error', message: describeError(err) });
    } finally {
      setIsActing(false);
    }
  };

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('events.loading')}</Text>
      </View>
    );
  }

  if (!detail) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <Text style={[styles.errorTitle, { color: colors.text }]}>{t('events.errorTitle')}</Text>
        <Text style={[styles.centeredText, { color: colors.muted }]}>{error ?? ''}</Text>
        <Pressable
          style={({ pressed }) => [
            styles.retryButton,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
          onPress={() => {
            setIsLoading(true);
            reload()
              .catch((err: unknown) =>
                setError(err instanceof Error ? err.message : 'Request failed')
              )
              .finally(() => setIsLoading(false));
          }}
          accessibilityRole="button"
        >
          <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('events.retry')}</Text>
        </Pressable>
      </View>
    );
  }

  const { event, participants, myStatus } = detail;
  const isRegistered = myStatus === 'registered';
  const isRunner = user?.role === 'runner';
  const isCreator = event.creatorUsername === user?.username;
  const canManage = user?.role === 'admin' || isCreator;
  const isFull = event.maxParticipants > 0 && event.participantCount >= event.maxParticipants;
  const canRegister = isRunner && !isRegistered && !isFull;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen options={{ title: event.title }} />

      <PageFadeIn>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={async () => {
              setIsRefreshing(true);
              await reload().catch(() => {});
              setIsRefreshing(false);
            }}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        <View style={[styles.headerCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.title, { color: colors.text }]}>{event.title}</Text>
          {event.description ? (
            <Text style={[styles.description, { color: colors.muted }]}>{event.description}</Text>
          ) : null}

          <View style={styles.infoRow}>
            <Ionicons name="calendar-outline" size={14} color={colors.muted} />
            <Text style={[styles.infoText, { color: colors.muted }]}>
              {formatRunDate(event.date, language)}
            </Text>
          </View>
          <View style={styles.infoRow}>
            <Ionicons name="location-outline" size={14} color={colors.muted} />
            <Text style={[styles.infoText, { color: colors.muted }]}>{event.location}</Text>
          </View>
          <View style={styles.infoRow}>
            <Ionicons name="trail-sign-outline" size={14} color={colors.muted} />
            <Text style={[styles.infoText, { color: colors.muted }]}>
              {event.distanceKm} {t('dashboard.units.km')}
            </Text>
          </View>
          {event.organizationName ? (
            <PressableScale
              style={[styles.infoRow, { opacity: event.organizationId ? 1 : 0.8 }]}
              disabled={!event.organizationId}
              onPress={() => router.push(`/(app)/clubs/${event.organizationId}`)}
              accessibilityRole="button"
            >
              <Ionicons name="people-outline" size={14} color={colors.accent} />
              <Text style={[styles.infoText, { color: colors.accent }]}>
                {event.organizationName}
              </Text>
              {event.organizationId ? (
                <Ionicons name="chevron-forward" size={14} color={colors.accent} />
              ) : null}
            </PressableScale>
          ) : null}
          <View style={styles.infoRow}>
            <Ionicons name="person-add-outline" size={14} color={colors.muted} />
            <Text style={[styles.infoText, { color: colors.muted }]}>
              {event.maxParticipants > 0
                ? t('events.participantsOf', {
                    count: event.participantCount,
                    max: event.maxParticipants,
                  })
                : t('events.unlimited', { count: event.participantCount })}
            </Text>
          </View>

          {canManage ? (
            <View style={[styles.creatorBadge, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="shield-checkmark-outline" size={14} color={colors.accent} />
              <Text style={[styles.creatorText, { color: colors.accent }]}>
                {t('events.creatorBadge')}
              </Text>
            </View>
          ) : null}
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

        {isRegistered ? (
          <Pressable
            style={({ pressed }) => [
              styles.dangerButton,
              { borderColor: colors.danger },
              pressed && styles.pressed,
            ]}
            onPress={() => setConfirmCancel(true)}
            accessibilityRole="button"
          >
            <Ionicons name="close-circle-outline" size={18} color={colors.danger} />
            <Text style={[styles.dangerText, { color: colors.danger }]}>
              {t('events.cancelRegistration')}
            </Text>
          </Pressable>
        ) : null}

        {canRegister ? (
          <Pressable
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: colors.accent },
              (pressed || isActing) && styles.pressed,
              isActing && styles.disabled,
            ]}
            onPress={handleRegister}
            disabled={isActing}
            accessibilityRole="button"
          >
            {isActing ? (
              <ActivityIndicator size="small" color={colors.onAccent} />
            ) : (
              <Ionicons name="add-circle-outline" size={18} color={colors.onAccent} />
            )}
            <Text style={[styles.primaryText, { color: colors.onAccent }]}>
              {isActing ? t('events.registering') : t('events.register')}
            </Text>
          </Pressable>
        ) : null}

        {isRunner && !isRegistered && isFull ? (
          <View style={[styles.disabledButton, { backgroundColor: colors.cardMuted, borderColor: colors.border }]}>
            <Ionicons name="lock-closed-outline" size={16} color={colors.muted} />
            <Text style={[styles.disabledText, { color: colors.muted }]}>{t('events.full')}</Text>
          </View>
        ) : null}

        {confirmCancel ? (
          <View style={[styles.confirmCard, { backgroundColor: colors.card, borderColor: colors.danger }]}>
            <Text style={[styles.confirmTitle, { color: colors.text }]}>
              {t('events.cancelConfirmTitle')}
            </Text>
            <Text style={[styles.confirmBody, { color: colors.muted }]}>
              {t('events.cancelConfirmBody')}
            </Text>
            <View style={styles.confirmActions}>
              <Pressable
                style={({ pressed }) => [
                  styles.confirmCancel,
                  { borderColor: colors.border },
                  pressed && styles.pressed,
                ]}
                onPress={() => setConfirmCancel(false)}
                disabled={isActing}
                accessibilityRole="button"
              >
                <Text style={[styles.confirmCancelText, { color: colors.text }]}>
                  {t('events.cancel')}
                </Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.confirmLeave,
                  { backgroundColor: colors.danger },
                  (pressed || isActing) && styles.pressed,
                ]}
                onPress={handleCancel}
                disabled={isActing}
                accessibilityRole="button"
              >
                {isActing ? (
                  <ActivityIndicator size="small" color="#ffffff" />
                ) : (
                  <Text style={styles.confirmLeaveText}>{t('events.cancelRegistration')}</Text>
                )}
              </Pressable>
            </View>
          </View>
        ) : null}

        <Text style={[styles.sectionTitle, { color: colors.text }]}>
          {t('events.participantsTitle')}
        </Text>

        {participants.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              {t('events.participantsEmpty')}
            </Text>
          </View>
        ) : (
          participants.map((participant) => (
            <ParticipantRow key={participant.id} participant={participant} colors={colors} />
          ))
        )}
      </ScrollView>
      </PageFadeIn>
    </View>
  );
}

type ParticipantRowProps = { participant: EventParticipantInfo; colors: ThemeColors };

function ParticipantRow({ participant, colors }: ParticipantRowProps) {
  return (
    <PressableScale
      scaleTo={0.98}
      style={styles.participantRow}
      onPress={() => router.push(`/(app)/profile/${participant.userId}`)}
      disabled={!participant.userId}
      accessibilityRole="button"
      accessibilityLabel={participant.username}
    >
      {participant.avatarUrl ? (
        <Image source={{ uri: participant.avatarUrl }} style={styles.avatar} resizeMode="cover" />
      ) : (
        <View style={[styles.avatar, styles.avatarPlaceholder, { backgroundColor: colors.accentSoft }]}>
          <Text style={[styles.avatarInitial, { color: colors.accent }]}>
            {participant.username.slice(0, 1).toUpperCase()}
          </Text>
        </View>
      )}
      <Text style={[styles.participantName, { color: colors.text }]} numberOfLines={1}>
        {participant.username}
      </Text>
      <Ionicons name="chevron-forward" size={16} color={colors.muted} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  centeredText: { fontSize: 14, textAlign: 'center', marginTop: 12, lineHeight: 20 },
  errorTitle: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  retryButton: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 28, marginTop: 20 },
  retryText: { fontSize: 15, fontWeight: '600' },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 },
  headerCard: { borderRadius: 18, borderWidth: 1, padding: 18 },
  title: { fontSize: 22, fontWeight: '700' },
  description: { fontSize: 14, marginTop: 6, lineHeight: 20 },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  infoText: { fontSize: 13, flexShrink: 1 },
  creatorBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    borderRadius: 999,
    paddingVertical: 5,
    paddingHorizontal: 10,
    marginTop: 14,
  },
  creatorText: { fontSize: 12, fontWeight: '700' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginTop: 16,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 16,
  },
  primaryText: { fontSize: 15, fontWeight: '700' },
  dangerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 13,
    marginTop: 16,
  },
  dangerText: { fontSize: 15, fontWeight: '600' },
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
  disabledText: { fontSize: 14, fontWeight: '600' },
  confirmCard: { borderRadius: 16, borderWidth: 1, padding: 16, marginTop: 12 },
  confirmTitle: { fontSize: 15, fontWeight: '700' },
  confirmBody: { fontSize: 13, marginTop: 4, lineHeight: 18 },
  confirmActions: { flexDirection: 'row', gap: 10, marginTop: 14 },
  confirmCancel: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 11,
  },
  confirmCancelText: { fontSize: 14, fontWeight: '600' },
  confirmLeave: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    paddingVertical: 11,
  },
  confirmLeaveText: { fontSize: 14, fontWeight: '700', color: '#ffffff' },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.6 },
  sectionTitle: { fontSize: 18, fontWeight: '700', marginTop: 28, marginBottom: 12 },
  emptyCard: { borderRadius: 16, borderWidth: 1, padding: 20, alignItems: 'center' },
  emptyText: { fontSize: 13 },
  participantRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  avatar: { width: 38, height: 38, borderRadius: 19 },
  avatarPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  avatarInitial: { fontSize: 15, fontWeight: '700' },
  participantName: { flex: 1, fontSize: 15, fontWeight: '600' },
});
