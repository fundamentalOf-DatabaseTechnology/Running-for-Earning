import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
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
import { useAuth } from '@/lib/auth';
import { FadeIn, PageFadeIn, PressableScale } from '@/components/animations';
import type { ThemeColors } from '@/lib/theme';
import { fetchOrganizations, type OrganizationSummary } from '@/services/api';

export default function ClubsScreen() {
  const { user, token } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);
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
        setOrganizations(await fetchOrganizations(token));
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'Request failed');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [token]
  );

  // Refetch on focus so a newly created club appears on return.
  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchOrganizations(token)
        .then((next) => {
          if (!active) return;
          setOrganizations(next);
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

  const canCreate = user?.role === 'admin' || user?.role === 'third_party';

  if (isLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={[styles.centeredText, { color: colors.muted }]}>{t('clubs.loading')}</Text>
      </View>
    );
  }

  if (error && organizations.length === 0) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <View style={[styles.errorIcon, { backgroundColor: colors.dangerSoft }]}>
          <Ionicons name="cloud-offline-outline" size={28} color={colors.danger} />
        </View>
        <Text style={[styles.errorTitle, { color: colors.text }]}>{t('clubs.errorTitle')}</Text>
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
        {error ? (
          <View style={[styles.inlineError, { backgroundColor: colors.dangerSoft }]}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
            <Text style={[styles.inlineErrorText, { color: colors.danger }]}>{error}</Text>
          </View>
        ) : null}

        {organizations.length === 0 ? (
          <View
            style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <View style={[styles.emptyIcon, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="people-outline" size={26} color={colors.accent} />
            </View>
            <Text style={[styles.emptyTitle, { color: colors.text }]}>{t('clubs.empty')}</Text>
            <Text style={[styles.emptyBody, { color: colors.muted }]}>{t('clubs.emptyHint')}</Text>
          </View>
        ) : (
          organizations.map((organization, index) => (
            <FadeIn key={organization.id} delay={Math.min(index, 8) * 45}>
              <ClubCard organization={organization} colors={colors} />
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
          onPress={() => router.push('/(app)/clubs/new')}
          accessibilityRole="button"
          accessibilityLabel={t('clubs.createTitle')}
        >
          <Ionicons name="add" size={22} color={colors.onAccent} />
          <Text style={[styles.fabText, { color: colors.onAccent }]}>{t('clubs.createTitle')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

type ClubCardProps = {
  organization: OrganizationSummary;
  colors: ThemeColors;
};

function ClubCard({ organization, colors }: ClubCardProps) {
  const { t } = useI18n();

  return (
    <PressableScale
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: colors.card, borderColor: colors.border },
        pressed && styles.pressed,
      ]}
      onPress={() => router.push(`/(app)/clubs/${organization.id}`)}
      accessibilityRole="button"
    >
      {organization.logoUrl ? (
        <Image source={{ uri: organization.logoUrl }} style={styles.logo} resizeMode="cover" />
      ) : (
        <View style={[styles.logo, styles.logoPlaceholder, { backgroundColor: colors.accentSoft }]}>
          <Ionicons name="people" size={22} color={colors.accent} />
        </View>
      )}

      <View style={styles.cardBody}>
        <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={1}>
          {organization.name}
        </Text>
        {organization.description ? (
          <Text style={[styles.cardDescription, { color: colors.muted }]} numberOfLines={2}>
            {organization.description}
          </Text>
        ) : null}
        <View style={styles.cardMeta}>
          <Ionicons name="person-outline" size={13} color={colors.muted} />
          <Text style={[styles.metaText, { color: colors.muted }]}>
            {t('clubs.members', { count: organization.memberCount })}
          </Text>
          <Text style={[styles.metaDot, { color: colors.muted }]}>·</Text>
          <Text
            style={[styles.metaText, styles.metaCreator, { color: colors.muted }]}
            numberOfLines={1}
          >
            {t('clubs.createdBy', { name: organization.creatorUsername })}
          </Text>
        </View>
      </View>

      <Ionicons name="chevron-forward" size={18} color={colors.muted} />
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
    paddingBottom: 32,
  },
  contentWithFab: {
    paddingBottom: 108,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  inlineErrorText: {
    flex: 1,
    fontSize: 13,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    marginBottom: 12,
  },
  logo: {
    width: 56,
    height: 56,
    borderRadius: 16,
  },
  logoPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBody: {
    flex: 1,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  cardDescription: {
    fontSize: 13,
    marginTop: 3,
    lineHeight: 18,
  },
  cardMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 6,
  },
  metaText: {
    fontSize: 12,
  },
  metaCreator: {
    flexShrink: 1,
  },
  metaDot: {
    fontSize: 12,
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
  fabText: {
    fontSize: 15,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.8,
  },
});
