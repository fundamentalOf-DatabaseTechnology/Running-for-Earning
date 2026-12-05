import MapView, { Marker } from 'react-native-maps';
import { StyleSheet } from 'react-native';

import type { EventCoordinates } from '@/services/api';

type EventMapProps = {
  coordinates: EventCoordinates;
  accentColor: string;
  isDark: boolean;
  title: string;
  height?: number;
  // Used by the web fallback; the native map ignores them.
  label?: string;
  sublabel?: string;
  openLabel?: string;
};

const DELTA = 0.015;

/** Static single-pin map styled for the active theme. */
export default function EventMap({
  coordinates,
  accentColor,
  isDark,
  title,
  height = 180,
}: EventMapProps) {
  return (
    <MapView
      style={[styles.map, { height }]}
      initialRegion={{
        latitude: coordinates.latitude,
        longitude: coordinates.longitude,
        latitudeDelta: DELTA,
        longitudeDelta: DELTA,
      }}
      userInterfaceStyle={isDark ? 'dark' : 'light'}
      scrollEnabled={false}
      zoomEnabled={false}
      pitchEnabled={false}
      rotateEnabled={false}
      toolbarEnabled={false}
    >
      <Marker
        coordinate={coordinates}
        title={title}
        pinColor={accentColor}
      />
    </MapView>
  );
}

const styles = StyleSheet.create({
  map: { width: '100%', borderRadius: 16 },
});
