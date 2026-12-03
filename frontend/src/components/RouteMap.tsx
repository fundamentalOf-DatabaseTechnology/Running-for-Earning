import MapView, { Marker, Polyline } from 'react-native-maps';
import { StyleSheet, View } from 'react-native';

import type { LatLng } from '@/lib/geo';

type RouteMapProps = {
  points: LatLng[];
  accentColor: string;
  height?: number;
  showMarkers?: boolean;
  // Used by the web fallback; the native map ignores them.
  label?: string;
  sublabel?: string;
};

const DEFAULT_DELTA = 0.01;

/** Native map (iOS/Android). The web build uses RouteMap.web.tsx instead. */
export default function RouteMap({
  points,
  accentColor,
  height = 260,
  showMarkers = false,
}: RouteMapProps) {
  if (points.length === 0) {
    return <View style={[styles.empty, { height }]} />;
  }

  const first = points[0];
  const last = points[points.length - 1];

  return (
    <MapView
      style={[styles.map, { height }]}
      initialRegion={{
        latitude: first.latitude,
        longitude: first.longitude,
        latitudeDelta: DEFAULT_DELTA,
        longitudeDelta: DEFAULT_DELTA,
      }}
    >
      {points.length > 1 ? (
        <Polyline coordinates={points} strokeColor={accentColor} strokeWidth={4} />
      ) : null}

      {showMarkers ? (
        <>
          <Marker coordinate={first} pinColor="green" title="Start" />
          <Marker coordinate={last} pinColor="red" title="Finish" />
        </>
      ) : null}
    </MapView>
  );
}

const styles = StyleSheet.create({
  map: { width: '100%', borderRadius: 16 },
  empty: { width: '100%' },
});
