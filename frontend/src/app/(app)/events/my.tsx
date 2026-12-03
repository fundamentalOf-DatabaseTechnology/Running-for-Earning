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
import { PageFadeIn } from '@/components/animations';
import { useAuth } from '@/lib/auth';
import { formatRunDate } from '@/lib/format';
import { fetchMyEvents, type EventSummary } from '@/services/api';

export default function MyEventsScreen() {
  const { token } = useAuth();
  const { colors } = useTheme();
  const { t, language } = useI18n();

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setEvents(await fetchMyEvents(token));
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Request failed');
    } finally {
      setIsLoading(false);
    }
  }, [token]);

  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchMyEvents(token)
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

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('events.loading')}</Text>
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
          onRefresh={async () => {
            setIsRefreshing(true);
            await load();
            setIsRefreshing(false);
          }}
          tintColor={colors.accent}
          colors={[colors.accent]}
        />
      }
    >
      {error ? (
        <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
          <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{error}</Text>
        </View>
      ) : null}

      {events.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Ionicons name="bookmark-outline" size={26} color={colors.muted} />
          <Text style={[styles.emptyTitle, { color: colors.text }]}>{t('events.myEmpty')}</Text>
          <Text style={[styles.emptyBody, { color: colors.muted }]}>{t('events.myEmptyHint')}</Text>
        </View>
      ) : (
        events.map((event) => (
          <Pressable
            key={event.id}
            style={({ pressed }) => [
              styles.card,
              { backgroundColor: colors.card, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
            onPress={() => router.push(`/(app)/events/${event.id}`)}
            accessibilityRole="button"
          >
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>
              {event.title}
            </Text>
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
          </Pressable>
        ))
      )}
    </ScrollView>
      </PageFadeIn>
  );
}

const styles = StyleSheet.create({
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  centeredText: { fontSize: 14, textAlign: 'center', marginTop: 12 },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 32 },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  inlineErrorText: { flex: 1, fontSize: 13 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginBottom: 10 },
  title: { fontSize: 16, fontWeight: '700' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 8 },
  metaText: { fontSize: 12, flexShrink: 1 },
  dot: { fontSize: 12 },
  emptyCard: { borderRadius: 16, borderWidth: 1, padding: 28, alignItems: 'center', gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: '600' },
  emptyBody: { fontSize: 13, textAlign: 'center' },
  pressed: { opacity: 0.8 },
});
