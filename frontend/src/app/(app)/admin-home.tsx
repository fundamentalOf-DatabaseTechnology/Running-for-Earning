import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { PageFadeIn, PressableScale } from '@/components/animations';
import type { ThemeColors } from '@/lib/theme';
import { fetchAdminStats, type AdminStats } from '@/services/api';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

export default function AdminHomeScreen() {
  const { token, signOut } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStats(await fetchAdminStats(token));
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Request failed');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [token]);

  useFocusEffect(
    useCallback(() => {
      let active = true;

      fetchAdminStats(token)
        .then((next) => {
          if (!active) return;
          setStats(next);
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

  const handleLogout = async () => {
    await signOut();
    router.replace('/(auth)/login');
  };

  if (isLoading) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.centeredText, { color: colors.muted }]}>{t('admin.loading')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (!stats) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
        <View style={styles.centered}>
          <Text style={[styles.errorTitle, { color: colors.text }]}>{t('admin.errorTitle')}</Text>
          <Text style={[styles.centeredText, { color: colors.muted }]}>{error ?? ''}</Text>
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
            <Text style={[styles.retryText, { color: colors.onAccent }]}>{t('admin.retry')}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const cards: { key: string; label: string; value: string; icon: IoniconName }[] = [
    { key: 'users', label: t('admin.totalUsers'), value: String(stats.totalUsers), icon: 'people-outline' },
    { key: 'activities', label: t('admin.totalActivities'), value: String(stats.totalActivities), icon: 'walk-outline' },
    {
      key: 'distance',
      label: t('admin.totalDistance'),
      value: `${stats.totalDistanceKm} ${t('dashboard.units.km')}`,
      icon: 'map-outline',
    },
    { key: 'redemptions', label: t('admin.totalRedemptions'), value: String(stats.totalRedemptions), icon: 'gift-outline' },
    { key: 'orgs', label: t('admin.totalOrganizations'), value: String(stats.totalOrganizations), icon: 'business-outline' },
    { key: 'events', label: t('admin.totalEvents'), value: String(stats.totalEvents), icon: 'calendar-outline' },
  ];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <PageFadeIn>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              setIsRefreshing(true);
              load();
            }}
            tintColor={colors.accent}
            colors={[colors.accent]}
          />
        }
      >
        <Text style={[styles.screenTitle, { color: colors.text }]}>{t('admin.title')}</Text>
        <Text style={[styles.subtitle, { color: colors.muted }]}>{t('admin.subtitle')}</Text>

        <View style={styles.grid}>
          {cards.map((card) => (
            <StatCard key={card.key} card={card} colors={colors} />
          ))}
        </View>

        <PressableScale
          style={({ pressed }) => [
            styles.manageButton,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/admin/users')}
          accessibilityRole="button"
        >
          <Ionicons name="people-outline" size={19} color={colors.onAccent} />
          <Text style={[styles.manageText, { color: colors.onAccent }]}>{t('admin.manageUsers')}</Text>
        </PressableScale>

        <View style={styles.shortcutRow}>
          <PressableScale
            style={({ pressed }) => [
              styles.shortcut,
              { backgroundColor: colors.card, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
            onPress={() => router.push('/(app)/clubs')}
            accessibilityRole="button"
          >
            <Ionicons name="people-outline" size={18} color={colors.accent} />
            <Text style={[styles.shortcutText, { color: colors.text }]}>{t('clubs.title')}</Text>
          </PressableScale>

          <PressableScale
            style={({ pressed }) => [
              styles.shortcut,
              { backgroundColor: colors.card, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
            onPress={() => router.push('/(app)/events')}
            accessibilityRole="button"
          >
            <Ionicons name="calendar-outline" size={18} color={colors.accent} />
            <Text style={[styles.shortcutText, { color: colors.text }]}>{t('events.title')}</Text>
          </PressableScale>
        </View>

        <PressableScale
          style={({ pressed }) => [
            styles.scanButton,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
          onPress={() => router.push('/(app)/scanner')}
          accessibilityRole="button"
        >
          <Ionicons name="qr-code-outline" size={19} color={colors.onAccent} />
          <Text style={[styles.scanButtonText, { color: colors.onAccent }]}>
            {t('scanner.title')}
          </Text>
        </PressableScale>

        <Pressable
          style={({ pressed }) => [styles.logoutButton, pressed && styles.pressed]}
          onPress={handleLogout}
          accessibilityRole="button"
        >
          <Ionicons name="log-out-outline" size={18} color={colors.danger} />
          <Text style={[styles.logoutText, { color: colors.danger }]}>{t('admin.logout')}</Text>
        </Pressable>
      </ScrollView>
      </PageFadeIn>
    </SafeAreaView>
  );
}

function StatCard({
  card,
  colors,
}: {
  card: { key: string; label: string; value: string; icon: IoniconName };
  colors: ThemeColors;
}) {
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={[styles.cardIcon, { backgroundColor: colors.accentSoft }]}>
        <Ionicons name={card.icon} size={18} color={colors.accent} />
      </View>
      <Text style={[styles.cardValue, { color: colors.text }]} numberOfLines={1}>
        {card.value}
      </Text>
      <Text style={[styles.cardLabel, { color: colors.muted }]}>{card.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  scanButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    paddingVertical: 14,
    marginTop: 12,
  },
  scanButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },  shortcutRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 12,
  },
  shortcut: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 14,
  },
  shortcutText: {
    fontSize: 14,
    fontWeight: '600',
  },
  safe: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  centeredText: { fontSize: 14, textAlign: 'center', marginTop: 12, lineHeight: 20 },
  errorTitle: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  retryButton: { borderRadius: 10, paddingVertical: 12, paddingHorizontal: 28, marginTop: 20 },
  retryText: { fontSize: 15, fontWeight: '600' },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 40 },
  screenTitle: { fontSize: 26, fontWeight: '700', letterSpacing: -0.3 },
  subtitle: { fontSize: 14, marginTop: 4, marginBottom: 20 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  card: { flexGrow: 1, flexBasis: '46%', borderRadius: 18, borderWidth: 1, padding: 16 },
  cardIcon: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  cardValue: { fontSize: 20, fontWeight: '700' },
  cardLabel: { fontSize: 12, marginTop: 2 },
  manageButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    paddingVertical: 15,
    marginTop: 24,
  },
  manageText: { fontSize: 15, fontWeight: '700' },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    marginTop: 12,
  },
  logoutText: { fontSize: 15, fontWeight: '600' },
  pressed: { opacity: 0.8 },
});
