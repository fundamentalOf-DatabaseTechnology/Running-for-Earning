import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { FadeIn, PageFadeIn, PressableScale } from '@/components/animations';
import { formatRunDate } from '@/lib/format';
import type { ThemeColors } from '@/lib/theme';
import { fetchEvents, type EventSummary } from '@/services/api';

export default function EventsScreen() {
  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (mode: 'initial' | 'refresh' = 'initial') => {
      if (mode === 'refresh') {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }
      setError(null);

      try {
        setEvents(await fetchEvents(token));
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Request failed');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [token]
  );

  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchEvents(token)
        .then((next) => {
          if (!active) return;
          setEvents(next);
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
    }, [token])
  );

  // Anyone signed in may open the form; a runner then has to pick a club they
  // own or manage (the API enforces this and the screen explains a 403).
  const canCreate = Boolean(user);
  const isRunner = user?.role === 'runner';

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('events.loading')}</Text>
      </View>
    );
  }

  if (error && events.length === 0) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <Text style={[styles.errorTitle, { color: colors.text }]}>{t('events.errorTitle')}</Text>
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
          <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('events.retry')}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <PageFadeIn>
      <ScrollView
        contentContainerStyle={[styles.content, canCreate && styles.contentWithFab]}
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
        {isRunner ? (
          <Pressable
            style={({ pressed }) => [
              styles.myEventsLink,
              { backgroundColor: colors.card, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
            onPress={() => router.push('/(app)/events/my')}
            accessibilityRole="button"
          >
            <Ionicons name="bookmark-outline" size={18} color={colors.accent} />
            <Text style={[styles.myEventsText, { color: colors.accent }]}>
              {t('events.myTitle')}
            </Text>
            <Ionicons name="chevron-forward" size={16} color={colors.muted} />
          </Pressable>
        ) : null}

        {events.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons name="calendar-outline" size={26} color={colors.muted} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>{t('events.empty')}</Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>{t('events.emptyHint')}</Text>
          </View>
        ) : (
          events.map((event, index) => (
            <FadeIn key={event.id} delay={Math.min(index, 8) * 45}>
              <EventCard event={event} colors={colors} />
            </FadeIn>
          ))
        )}
      </ScrollView>
      </PageFadeIn>

      {canCreate ? (
        <Pressable
          style={({ pressed }) => [
            styles.fab,
            { backgroundColor: colors.accent, shadowColor: colors.shadow },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/events/new')}
          accessibilityRole="button"
          accessibilityLabel={t('events.createTitle')}
        >
          <Ionicons name="add" size={22} color={colors.onAccent} />
          <Text style={[styles.fabText, { color: colors.onAccent }]}>{t('events.createTitle')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

type EventCardProps = {
  event: EventSummary;
  colors: ThemeColors;
};

function EventCard({ event, colors }: EventCardProps) {
  const { t, language } = useI18n();

  return (
    <PressableScale
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: colors.card, borderColor: colors.border },
        pressed && styles.pressed,
      ]}
      onPress={() => router.push(`/(app)/events/${event.id}`)}
      accessibilityRole="button"
    >
      <View style={styles.cardTop}>
        <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={2}>
          {event.title}
        </Text>
        {event.isRegistered ? (
          <View style={[styles.badge, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="checkmark-circle" size={12} color={colors.accent} />
            <Text style={[styles.badgeText, { color: colors.accent }]}>
              {t('events.registered')}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={styles.metaRow}>
        <Ionicons name="calendar-outline" size={13} color={colors.muted} />
        <Text style={[styles.metaText, { color: colors.muted }]}>
          {formatRunDate(event.date, language)}
        </Text>
        <Text style={[styles.dot, { color: colors.muted }]}>·</Text>
        <Ionicons name="location-outline" size={13} color={colors.muted} />
        <Text style={[styles.metaText, { color: colors.muted }]} numberOfLines={1}>
          {event.location}
        </Text>
      </View>

      <View style={styles.metaRow}>
        <Ionicons name="trail-sign-outline" size={13} color={colors.muted} />
        <Text style={[styles.metaText, { color: colors.muted }]}>
          {event.distanceKm} {t('dashboard.units.km')}
        </Text>
        <Text style={[styles.dot, { color: colors.muted }]}>·</Text>
        <Ionicons name="people-outline" size={13} color={colors.muted} />
        <Text style={[styles.metaText, { color: colors.muted }]}>
          {event.maxParticipants > 0
            ? t('events.participantsOf', {
                count: event.participantCount,
                max: event.maxParticipants,
              })
            : t('events.participants', { count: event.participantCount })}
        </Text>
      </View>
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
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32 },
  contentWithFab: { paddingBottom: 108 },
  myEventsLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginBottom: 16,
  },
  myEventsText: { flex: 1, fontSize: 14, fontWeight: '600' },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, marginBottom: 12 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  cardTitle: { flex: 1, fontSize: 16, fontWeight: '700' },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingVertical: 3,
    paddingHorizontal: 8,
  },
  badgeText: { fontSize: 11, fontWeight: '700' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 8 },
  metaText: { fontSize: 12, flexShrink: 1 },
  dot: { fontSize: 12 },
  emptyCard: { borderRadius: 16, borderWidth: 1, padding: 28, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: '600' },
  emptyBody: { fontSize: 13, textAlign: 'center' },
  fab: {
    position: 'absolute',
    right: 20,
    bottom: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingVertical: 14,
    paddingHorizontal: 18,
    shadowOpacity: 0.3,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  fabText: { fontSize: 15, fontWeight: '700' },
  pressed: { opacity: 0.8 },
});
