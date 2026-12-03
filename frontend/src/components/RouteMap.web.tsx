import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, Text, View } from 'react-native';

import type { LatLng } from '@/lib/geo';

type RouteMapProps = {
  points: LatLng[];
  accentColor: string;
  height?: number;
  showMarkers?: boolean;
  label: string;
  sublabel?: string;
};

/**
 * react-native-maps has no web implementation, so the browser build shows a
 * compact summary instead of the map. Native platforms use RouteMap.tsx.
 */
export default function RouteMap({
  points,
  accentColor,
  height = 260,
  showMarkers = false,
  label,
  sublabel,
}: RouteMapProps) {
  return (
    <View style={[styles.container, { height, borderColor: accentColor }]}>
      <Ionicons name="map-outline" size={30} color={accentColor} />
      <Text style={[styles.label, { color: accentColor }]}>{label}</Text>
      {sublabel ? <Text style={styles.sublabel}>{sublabel}</Text> : null}
      {showMarkers && points.length > 1 ? (
        <View style={styles.markers}>
          <View style={[styles.dot, styles.start]} />
          <Text style={styles.markerText}>→</Text>
          <View style={[styles.dot, styles.finish]} />
        </View>
      ) : null}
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
    gap: 8,
  },
  label: { fontSize: 13, fontWeight: '700' },
  sublabel: { fontSize: 12, color: '#8a97a8' },
  markers: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  start: { backgroundColor: '#2e9e5b' },
  finish: { backgroundColor: '#d9534f' },
  markerText: { fontSize: 12, color: '#8a97a8' },
});
