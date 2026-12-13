import MapView, { Circle } from 'react-native-maps';
import { useMemo } from 'react';
import { StyleSheet } from 'react-native';

import { heatmapFillAt } from '@/lib/heatmap';
import {
  buildHeatSpots,
  HEAT_RINGS,
  medianNeighbourSpacing,
  spotsToMetres
} from '@/lib/heatmapGeometry';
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

/**
 * A soft density cloud of where people actually run — deliberately no lines, no
 * hexagon outlines and no react-native-maps `<Heatmap>`.
 *
 * `<Heatmap>` renders a raster through the Google Maps SDK whose blur radius is
 * measured in *screen pixels*, so zooming in inflates each blob until it reads as
 * a flat coloured block. Geographic `Circle`s have a radius in metres instead, so
 * the cloud spreads out correctly as you zoom and stays smooth rather than
 * dissolving into blocks.
 *
 * Each cell is painted as a few concentric, very transparent discs; where cells
 * overlap the alpha accumulates into a continuous ramp, which is what gives the
 * soft "snap map" look without any per-pixel work.
 */
export default function HeatmapMap({ cells, isDark, range, initialRegion }: HeatmapMapProps) {
  const spots = useMemo(() => buildHeatSpots(cells, range), [cells, range]);

  // Ring radii scale with how far apart the cells actually are; see HEAT_RINGS.
  const spacingM = useMemo(() => medianNeighbourSpacing(spotsToMetres(spots)), [spots]);

  return (
    <MapView
      style={styles.fill}
      initialRegion={initialRegion}
      userInterfaceStyle={isDark ? 'dark' : 'light'}
      showsUserLocation
      showsMyLocationButton={false}
      toolbarEnabled={false}
    >
      {spots.map((spot) =>
        HEAT_RINGS.map((ring, ringIndex) => (
          <Circle
            key={`${spot.key}-${ringIndex}`}
            center={{ latitude: spot.latitude, longitude: spot.longitude }}
            // Floor keeps a ring visible when cells are metres apart (res 10
            // spacing is ~110 m); a large floor would collapse the rings into one.
            radius={Math.max(25, spacingM * ring.radiusFactor)}
            strokeWidth={0}
            // Quiet spots stay faint; the core brightens with density.
            fillColor={heatmapFillAt(spot.weight, ring.alpha * (0.5 + spot.weight * 0.9))}
          />
        ))
      )}
    </MapView>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }
});
