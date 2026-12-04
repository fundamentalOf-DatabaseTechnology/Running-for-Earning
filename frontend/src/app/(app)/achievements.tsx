import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useState } from 'react';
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

import { FadeIn } from '@/components/animations';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { formatRunDate } from '@/lib/format';
import { fetchMyBadges, type EarnedBadge } from '@/services/api';

export default function AchievementsScreen() {
  const { token } = useAuth();
  const { colors } = useTheme();
  const { t, language } = useI18n();

  const [badges, setBadges] = useState<EarnedBadge[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setBadges(await fetchMyBadges(token));
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('achievements.errorTitle'));
    } finally {
      setIsLoading(false);
    }
  }, [token, t]);

  useEffect(() => {
    let active = true;

    fetchMyBadges(token)
      .then((next) => {
        if (!active) return;
        setBadges(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error && err.message ? err.message : t('achievements.errorTitle'));
      })
      .finally(() => {
        if (!active) return;
        setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token, t]);

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>
          {t('achievements.loading')}
        </Text>
      </View>
    );
  }

  if (error && badges.length === 0) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <View style={[styles.errorIcon, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
        </View>
        <Text style={[styles.errorTitle, { color: colors.text }]}>
          {t('achievements.errorTitle')}
        </Text>
        <Text style={[styles.centeredText, { color: colors.muted }]}>{error}</Text>
        <Pressable
          style={({ pressed }) => [
            styles.retryButton,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
          onPress={() => {
            setIsLoading(true);
            load();
          }}
          accessibilityRole="button"
        >
          <Text style={[styles.retryText, { color: colors.onAccent }]}>
            {t('achievements.retry')}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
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

      {badges.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.emptyIcon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name="ribbon-outline" size={28} color={colors.accent} />
          </View>
          <Text style={[styles.emptyTitle, { color: colors.text }]}>
            {t('achievements.empty')}
          </Text>
          <Text style={[styles.emptyBody, { color: colors.muted }]}>
            {t('achievements.emptyHint')}
          </Text>
        </View>
      ) : (
        <>
          <Text style={[styles.summary, { color: colors.muted }]}>
            {t('achievements.count', { count: badges.length })}
          </Text>

          <View style={styles.grid}>
            {badges.map((badge, index) => (
              <FadeIn key={`${badge.id}-${badge.awardedAt}`} delay={Math.min(index, 8) * 45} style={styles.cell}>
                <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <View style={[styles.badgePlate, { backgroundColor: colors.accentSoft }]}>
                    {badge.iconUrl ? (
                      <Image source={{ uri: badge.iconUrl }} style={styles.badgeImage} />
                    ) : (
                      <Ionicons name="ribbon" size={26} color={colors.accent} />
                    )}
                  </View>
                  <Text style={[styles.badgeName, { color: colors.text }]} numberOfLines={2}>
                    {badge.name}
                  </Text>
                  {badge.description ? (
                    <Text style={[styles.badgeDescription, { color: colors.muted }]} numberOfLines={3}>
                      {badge.description}
                    </Text>
                  ) : null}
                  <Text style={[styles.badgeDate, { color: colors.muted }]}>
                    {formatRunDate(badge.awardedAt, language)}
                  </Text>
                </View>
              </FadeIn>
            ))}
          </View>
        </>
      )}
    </ScrollView>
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
  retryText: { fontSize: 15, fontWeight: '600' },
  pressed: { opacity: 0.85 },
  content: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  inlineErrorText: { flex: 1, fontSize: 13 },
  summary: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 12,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  cell: {
    width: '47%',
    flexGrow: 1,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    minHeight: 168,
  },
  badgePlate: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  badgeImage: { width: 32, height: 32, borderRadius: 8 },
  badgeName: { fontSize: 15, fontWeight: '700' },
  badgeDescription: { fontSize: 12, lineHeight: 17, marginTop: 4 },
  badgeDate: { fontSize: 11, marginTop: 'auto', paddingTop: 8 },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 28,
    alignItems: 'center',
    gap: 8,
  },
  emptyIcon: {
    width: 60,
    height: 60,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700' },
  emptyBody: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
});
