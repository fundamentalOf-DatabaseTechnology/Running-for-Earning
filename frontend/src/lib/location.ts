import * as Location from 'expo-location';

export type PositionSample = {
  latitude: number;
  longitude: number;
  at: number;
};

export type PositionWatcher = { remove: () => void };

/** Foreground location permission; resolves true when granted. */
export async function requestLocationPermission(): Promise<boolean> {
  const { status } = await Location.requestForegroundPermissionsAsync();
  return status === 'granted';
}

/** One-shot position fix (used to prefill a coordinate field). */
export async function getCurrentPosition(): Promise<{
  latitude: number;
  longitude: number;
} | null> {
  if (!(await requestLocationPermission())) return null;

  const position = await Location.getCurrentPositionAsync({
    accuracy: Location.Accuracy.Balanced,
  });

  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
  };
}

/** Streams GPS samples. Native implementation backed by expo-location. */
export async function watchPosition(
  onSample: (sample: PositionSample) => void
): Promise<PositionWatcher> {
  const subscription = await Location.watchPositionAsync(
    {
      accuracy: Location.Accuracy.High,
      distanceInterval: 3,
      timeInterval: 2000,
    },
    (update) => {
      onSample({
        latitude: update.coords.latitude,
        longitude: update.coords.longitude,
        at: update.timestamp,
      });
    }
  );

  return { remove: () => subscription.remove() };
}
