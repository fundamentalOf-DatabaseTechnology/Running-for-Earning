import MapView, { Marker, Polyline } from 'react-native-maps';
import { useEffect, useRef } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import type { LatLng } from '@/lib/geo';

type RouteMapProps = {
  points: LatLng[];
  accentColor: string;
  height?: number;
  showMarkers?: boolean;
  /** Fill the parent instead of using a fixed height (map-as-background). */
  fill?: boolean;
  /** Extra styling for the container — only used together with `fill`. */
  style?: StyleProp<ViewStyle>;
  /** Latest GPS fix, used to start the map at the runner's position. */
  currentPosition?: LatLng | null;
  /** Bumped by the screen to re-centre the map on `currentPosition`. */
  centerSignal?: number;
  // Used by the web fallback; the native map ignores them.
  label?: string;
  sublabel?: string;
};

const DEFAULT_DELTA = 0.01;
// Shown before the first GPS fix so the map is never blank.
const FALLBACK_REGION = { latitude: 52.52, longitude: 13.405 };

/** Native map (iOS/Android). The web build uses RouteMap.web.tsx instead. */
export default function RouteMap({
  points,
  accentColor,
  height = 260,
  showMarkers = false,
  fill = false,
  style,
  currentPosition = null,
  centerSignal = 0,
}: RouteMapProps) {
  const mapRef = useRef<MapView | null>(null);
  const positionRef = useRef<LatLng | null>(currentPosition);

  const first = points[0] ?? currentPosition ?? FALLBACK_REGION;
  const last = points[points.length - 1] ?? FALLBACK_REGION;

  useEffect(() => {
    positionRef.current = currentPosition;
  }, [currentPosition]);

  useEffect(() => {
    const target = positionRef.current;
    if (!centerSignal || !target) return;

    mapRef.current?.animateToRegion(
      {
        latitude: target.latitude,
        longitude: target.longitude,
        latitudeDelta: DEFAULT_DELTA,
        longitudeDelta: DEFAULT_DELTA,
      },
      400
    );
  }, [centerSignal]);

  return (
    <MapView
      ref={mapRef}
      style={[styles.map, fill ? styles.fill : { height }, style]}
      initialRegion={{
        latitude: first.latitude,
        longitude: first.longitude,
        latitudeDelta: DEFAULT_DELTA,
        longitudeDelta: DEFAULT_DELTA,
      }}
      // The OS renders the live "you are here" dot and accuracy ring.
      showsUserLocation
      showsMyLocationButton={false}
    >
      {points.length > 1 ? (
        <Polyline coordinates={points} strokeColor={accentColor} strokeWidth={4} />
      ) : null}

      {showMarkers && points.length > 1 ? (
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
  fill: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 0,
  },
});
