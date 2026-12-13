import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { FadeIn, PageFadeIn } from '@/components/animations';
import { GlassCard } from '@/components/GlassCard';
import HeatmapMap from '@/components/HeatmapMap';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { heatmapColourAt, heatmapRange } from '@/lib/heatmap';
import { fetchHeatmap, type HeatmapCell } from '@/services/api';

// Shown before any data arrives, and whenever the collection is empty.
const FALLBACK_REGION = {
  latitude: 27.7172,
  longitude: 85.324,
  latitudeDelta: 0.35,
  longitudeDelta: 0.35,
};

/**
 * The legend paints the map's own ramp as many tiny steps, so it is a true
 * gradient rather than five bands that no longer match what is drawn.
 */
const LEGEND_STEPS = Array.from({ length: 24 }, (_, index) =>
  heatmapColourAt(index / 23)
);

/** Frames every cell, with a margin so the outermost patches are not clipped. */
function regionFor(cells: HeatmapCell[]) {
  if (cells.length === 0) return FALLBACK_REGION;

  const latitudes = cells.map((cell) => cell.center_lat);
  const longitudes = cells.map((cell) => cell.center_lng);
  const minLat = Math.min(...latitudes);
  const maxLat = Math.max(...latitudes);
  const minLng = Math.min(...longitudes);
  const maxLng = Math.max(...longitudes);

  // A single cell has no extent; 0.12° is roughly a city block-sized view.
  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
    latitudeDelta: Math.max(maxLat - minLat, 0.12) * 1.4,
    longitudeDelta: Math.max(maxLng - minLng, 0.12) * 1.4,
  };
}

export default function HeatmapScreen() {
  const { token } = useAuth();
  const { colors, isDark } = useTheme();
  const { t } = useI18n();

  const [cells, setCells] = useState<HeatmapCell[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // Every setState below happens after this await, so calling `load` from a
      // handler never triggers a synchronous cascading render.
      const response = await fetchHeatmap(token);
      setCells(response.cells);
      setTruncated(response.truncated);
      setError(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('heatmap.errorBody'));
    }
  }, [token, t]);

  // Fetched directly rather than through `load` so the effect body itself calls
  // no setState — the project lints against that (see achievements.tsx).
  useEffect(() => {
    let active = true;

    fetchHeatmap(token)
      .then((response) => {
        if (!active) return;
        setCells(response.cells);
        setTruncated(response.truncated);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error && err.message ? err.message : t('heatmap.errorBody'));
      })
      .finally(() => {
        if (!active) return;
        setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [token, t]);

  const refresh = useCallback(async () => {
    setIsRefreshing(true);
    await load();
    setIsRefreshing(false);
  }, [load]);

  const range = useMemo(() => heatmapRange(cells.map((cell) => cell.point_count)), [cells]);
  const region = useMemo(() => regionFor(cells), [cells]);
  const hasCells = cells.length > 0;

  // The map stays mounted underneath so a refresh does not tear down and
  // re-create the native view (which loses the user's pan/zoom position).
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      {hasCells ? (
        <HeatmapMap
          cells={cells}
          isDark={isDark}
          range={range}
          initialRegion={region}
        />
      ) : null}

      <SafeAreaView style={styles.overlay} edges={['top']} pointerEvents="box-none">
        {isLoading ? (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={[styles.centeredText, { color: colors.muted }]}>
              {t('heatmap.loading')}
            </Text>
          </View>
        ) : error ? (
          <View style={styles.centered}>
            <GlassCard radius={18} contentStyle={styles.stateCard}>
              <View style={[styles.stateIcon, { backgroundColor: colors.dangerSoft }]}>
                <Ionicons name="cloud-offline-outline" size={26} color={colors.danger} />
              </View>
              <Text style={[styles.stateTitle, { color: colors.text }]}>
                {t('heatmap.errorTitle')}
              </Text>
              <Text style={[styles.centeredText, { color: colors.muted }]}>{error}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('heatmap.retry')}
                onPress={refresh}
                disabled={isRefreshing}
                style={({ pressed }) => [
                  styles.retryButton,
                  { backgroundColor: colors.accent, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                {isRefreshing ? (
                  <ActivityIndicator size="small" color={colors.onAccent} />
                ) : (
                  <Ionicons name="refresh" size={16} color={colors.onAccent} />
                )}
                <Text style={[styles.retryLabel, { color: colors.onAccent }]}>
                  {t('heatmap.retry')}
                </Text>
              </Pressable>
            </GlassCard>
          </View>
        ) : null}

        {!isLoading && !error && !hasCells ? (
          <View style={styles.centered}>
            <GlassCard radius={18} contentStyle={styles.stateCard}>
              <View style={[styles.stateIcon, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name="map-outline" size={26} color={colors.accent} />
              </View>
              <Text style={[styles.stateTitle, { color: colors.text }]}>
                {t('heatmap.emptyTitle')}
              </Text>
              <Text style={[styles.centeredText, { color: colors.muted }]}>
                {t('heatmap.emptyBody')}
              </Text>
            </GlassCard>
          </View>
        ) : null}

        {!isLoading && !error && hasCells ? (
          <View style={styles.cards} pointerEvents="box-none">
            <PageFadeIn>
              <GlassCard radius={18} contentStyle={styles.headerCard}>
                <View style={styles.headerRow}>
                  <View style={[styles.headerIcon, { backgroundColor: colors.accentSoft }]}>
                    <Ionicons name="flame" size={20} color={colors.accent} />
                  </View>
                  <View style={styles.headerCopy}>
                    <Text style={[styles.title, { color: colors.text }]}>
                      {t('heatmap.popularRoutes')}
                    </Text>
                    <Text style={[styles.subtitle, { color: colors.muted }]}>
                      {t('heatmap.cellSummary', { count: cells.length })}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('heatmap.refresh')}
                    onPress={refresh}
                    disabled={isRefreshing}
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.refreshButton,
                      { borderColor: colors.border, opacity: pressed ? 0.85 : 1 },
                    ]}
                  >
                    {isRefreshing ? (
                      <ActivityIndicator size="small" color={colors.accent} />
                    ) : (
                      <Ionicons name="refresh" size={18} color={colors.accent} />
                    )}
                  </Pressable>
                </View>

                {truncated ? (
                  <Text style={[styles.truncated, { color: colors.muted }]}>
                    {t('heatmap.truncated')}
                  </Text>
                ) : null}
              </GlassCard>
            </PageFadeIn>

            <FadeIn delay={90}>
              <GlassCard radius={16} contentStyle={styles.legendCard}>
                <View style={styles.legendRow}>
                  <Text style={[styles.legendEdge, { color: colors.muted }]}>
                    {t('heatmap.lowActivity')}
                  </Text>
                  <View style={styles.legendBar}>
                    {LEGEND_STEPS.map((colour) => (
                      <View key={colour} style={[styles.legendStep, { backgroundColor: colour }]} />
                    ))}
                  </View>
                  <Text style={[styles.legendEdge, { color: colors.muted }]}>
                    {t('heatmap.highActivity')}
                  </Text>
                </View>
              </GlassCard>
            </FadeIn>
          </View>
        ) : null}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  overlay: { flex: 1, paddingHorizontal: 20, paddingTop: 12 },
  cards: { gap: 12 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  centeredText: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  stateCard: { alignItems: 'center', gap: 10, padding: 20, maxWidth: 340 },
  stateIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateTitle: { fontSize: 16, fontWeight: '700' },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 13,
    marginTop: 4,
  },
  retryLabel: { fontSize: 16, fontWeight: '700' },
  headerCard: { gap: 8, padding: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headerIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCopy: { flex: 1, gap: 2 },
  title: { fontSize: 20, fontWeight: '700' },
  subtitle: { fontSize: 13 },
  refreshButton: {
    width: 44,
    height: 44,
    borderRadius: 13,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  truncated: { fontSize: 12, lineHeight: 16 },
  legendCard: { paddingVertical: 10, paddingHorizontal: 14 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  legendEdge: { fontSize: 12, fontWeight: '600' },
  legendBar: { flex: 1, flexDirection: 'row', height: 8, borderRadius: 999, overflow: 'hidden' },
  legendStep: { flex: 1 },
});
