import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Polyline } from 'react-native-svg';

import { useTheme } from '@/context/ThemeContext';
import type { LatLng } from '@/lib/geo';

type RouteMapProps = {
  points: LatLng[];
  accentColor: string;
  height?: number;
  showMarkers?: boolean;
  fill?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Latest GPS fix — drawn as a dot so the browser shows where you are. */
  currentPosition?: LatLng | null;
  centerSignal?: number;
  label?: string;
  sublabel?: string;
};

const VIEWBOX = 100;
const EDGE = 8;

type Projector = (point: LatLng) => { x: number; y: number };

/**
 * Map latitude/longitude into a 0..100 box so the track fills whatever surface
 * it is on. The current fix is part of the bounding box, so the dot stays in view.
 */
function makeProjector(frame: LatLng[]): Projector {
  if (frame.length < 2) {
    return () => ({ x: VIEWBOX / 2, y: VIEWBOX / 2 });
  }

  const latitudes = frame.map((point) => point.latitude);
  const longitudes = frame.map((point) => point.longitude);
  const minLat = Math.min(...latitudes);
  const maxLat = Math.max(...latitudes);
  const minLng = Math.min(...longitudes);
  const maxLng = Math.max(...longitudes);
  const spanLat = maxLat - minLat || 1e-6;
  const spanLng = maxLng - minLng || 1e-6;
  const size = VIEWBOX - EDGE * 2;

  return (point) => ({
    x: EDGE + ((point.longitude - minLng) / spanLng) * size,
    // Latitude grows north, screen y grows down.
    y: EDGE + (1 - (point.latitude - minLat) / spanLat) * size,
  });
}

/**
 * react-native-maps has no web implementation, so the browser build draws the
 * recorded track itself — enough to see the route take shape while testing.
 */
export default function RouteMap({
  points,
  accentColor,
  height = 260,
  fill = false,
  style,
  currentPosition = null,
  label,
  sublabel,
}: RouteMapProps) {
  const { colors } = useTheme();
  const hasRoute = points.length > 1;

  const frame = currentPosition ? [...points, currentPosition] : points;
  const project = makeProjector(frame);
  const polyline = points
    .map((point) => {
      const { x, y } = project(point);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');
  const dot = currentPosition ? project(currentPosition) : null;

  return (
    <View
      style={[
        styles.container,
        fill ? styles.fill : { height },
        { backgroundColor: colors.cardMuted, borderColor: colors.border },
        style,
      ]}
    >
      {hasRoute || dot ? (
        <Svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`}
          preserveAspectRatio="none"
          style={styles.canvas}
        >
          {hasRoute ? (
            <Polyline
              points={polyline}
              fill="none"
              stroke={accentColor}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
          {dot ? (
            <>
              <Circle cx={dot.x} cy={dot.y} r={4.5} fill={accentColor} opacity={0.25} />
              <Circle cx={dot.x} cy={dot.y} r={2} fill={accentColor} />
            </>
          ) : null}
        </Svg>
      ) : null}

      <View style={styles.center} pointerEvents="none">
        <Ionicons name="map-outline" size={30} color={accentColor} />
        {label ? (
          <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
        ) : null}
        {sublabel ? (
          <Text style={[styles.sublabel, { color: colors.muted }]}>{sublabel}</Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  canvas: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  fill: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 0,
    borderWidth: 0,
  },
  center: { alignItems: 'center', gap: 6, paddingHorizontal: 16 },
  label: { fontSize: 13, fontWeight: '700', textAlign: 'center' },
  sublabel: { fontSize: 12, textAlign: 'center' },
});
