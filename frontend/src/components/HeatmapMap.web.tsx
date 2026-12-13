import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, RadialGradient, Stop } from 'react-native-svg';

import { useTheme } from '@/context/ThemeContext';
import { heatmapHexAt } from '@/lib/heatmap';
import { buildHeatSpots, medianNeighbourSpacing } from '@/lib/heatmapGeometry';
import type { HeatmapCell } from '@/services/api';

type HeatmapMapProps = {
  cells: HeatmapCell[];
  isDark: boolean;
  range: { min: number; max: number };
  initialRegion: {
    latitude: number;
    longitude: number;
    latitudeDelta: number;
    longitudeDelta: number;
  };
};

const VIEWBOX = 100;
const EDGE = 4;

/**
 * Gradients are defined once per intensity bucket and shared by every spot:
 * `radialGradient` per spot would mean hundreds of <Defs> nodes. Twelve buckets
 * are far below what the eye can separate once the blobs overlap.
 */
const BUCKETS = 12;

/**
 * How far one spot's glow reaches, as a multiple of the median gap between
 * neighbouring cells, so the cloud stays continuous without swallowing the shape.
 * A fixed size would merge a whole neighbourhood into one blob.
 */
const BLOB_FACTOR = 0.6;

/**
 * Web twin of HeatmapMap.tsx — react-native-maps has no web build, so the same
 * cloud is drawn as SVG. Radial gradients give a genuinely smooth falloff (a flat
 * circle would band), and overlapping translucency accumulates into a ramp.
 */
export default function HeatmapMap({ cells, range }: HeatmapMapProps) {
  const { colors } = useTheme();
  const spots = buildHeatSpots(cells, range);

  const latitudes = cells.map((cell) => cell.center_lat);
  const longitudes = cells.map((cell) => cell.center_lng);
  const minLat = Math.min(...latitudes);
  const maxLat = Math.max(...latitudes);
  const minLng = Math.min(...longitudes);
  const maxLng = Math.max(...longitudes);

  // Guarded because a single cell (or a straight line of them) has zero span.
  const spanLat = maxLat - minLat || 1e-6;
  const spanLng = maxLng - minLng || 1e-6;
  const size = VIEWBOX - EDGE * 2;

  const projected = spots.map((spot) => ({
    ...spot,
    x: EDGE + ((spot.longitude - minLng) / spanLng) * size,
    // Latitude grows north, screen y grows down.
    y: EDGE + (1 - (spot.latitude - minLat) / spanLat) * size
  }));

  const spacing = medianNeighbourSpacing(projected);
  const blobRadius = Math.max(2, Math.min(16, spacing * BLOB_FACTOR));

  return (
    <View style={[styles.container, { backgroundColor: colors.cardMuted }]}>
      <Svg
        width="100%"
        height="100%"
        viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`}
        preserveAspectRatio="xMidYMid meet"
      >
        <Defs>
          {Array.from({ length: BUCKETS }, (_, index) => {
            const weight = index / (BUCKETS - 1);
            return (
              <RadialGradient key={index} id={`heat-${index}`} cx="50%" cy="50%" r="50%">
                <Stop offset="0%" stopColor={heatmapHexAt(weight)} stopOpacity={0.55} />
                <Stop offset="55%" stopColor={heatmapHexAt(weight)} stopOpacity={0.22} />
                <Stop offset="100%" stopColor={heatmapHexAt(weight)} stopOpacity={0} />
              </RadialGradient>
            );
          })}
        </Defs>

        {projected.map((spot) => {
          const bucket = Math.round(spot.weight * (BUCKETS - 1));
          // Hotter spots bloom slightly wider, which is what makes the popular
          // routes swell out of the cloud instead of looking like identical dots.
          const radius = blobRadius * (0.7 + spot.weight * 0.6);

          return (
            <Circle
              key={spot.key}
              cx={spot.x}
              cy={spot.y}
              r={radius}
              fill={`url(#heat-${bucket})`}
            />
          );
        })}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    overflow: 'hidden'
  }
});
