import { Ionicons } from '@expo/vector-icons';
import { Linking, Pressable, StyleSheet, Text } from 'react-native';

import type { EventCoordinates } from '@/services/api';

type EventMapProps = {
  coordinates: EventCoordinates;
  accentColor: string;
  isDark: boolean;
  title: string;
  height?: number;
  label?: string;
  sublabel?: string;
  openLabel?: string;
};

/**
 * react-native-maps has no web implementation, so the browser build shows the
 * coordinates with a link to an external map. Native uses EventMap.tsx.
 */
export default function EventMap({
  coordinates,
  accentColor,
  title,
  height = 180,
  label,
  sublabel,
  openLabel = 'Open in Maps',
}: EventMapProps) {
  const open = () => {
    const { latitude, longitude } = coordinates;
    Linking.openURL(
      `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=16/${latitude}/${longitude}`
    ).catch(() => {});
  };

  return (
    <Pressable
      style={({ pressed }) => [
        styles.container,
        { height, borderColor: accentColor },
        pressed && styles.pressed,
      ]}
      onPress={open}
      accessibilityRole="link"
      accessibilityLabel={`${title} — ${openLabel}`}
    >
      <Ionicons name="location" size={30} color={accentColor} />
      <Text style={[styles.label, { color: accentColor }]} numberOfLines={1}>
        {label ?? title}
      </Text>
      {sublabel ? <Text style={styles.sublabel}>{sublabel}</Text> : null}
      <Text style={styles.coords}>
        {coordinates.latitude.toFixed(5)}, {coordinates.longitude.toFixed(5)}
      </Text>
      <Text style={[styles.link, { color: accentColor }]}>{openLabel}</Text>
    </Pressable>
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
    gap: 6,
    paddingHorizontal: 16,
  },
  label: { fontSize: 13, fontWeight: '700' },
  sublabel: { fontSize: 12, color: '#8a97a8' },
  coords: { fontSize: 12, color: '#8a97a8' },
  link: { fontSize: 12, fontWeight: '700', marginTop: 2 },
  pressed: { opacity: 0.85 },
});
