import type { PositionSample, PositionWatcher } from './location';

/**
 * Web uses the standard Geolocation API directly: expo-location's web build
 * does not reliably forward watch updates in browsers.
 */
export async function requestLocationPermission(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return false;
  }

  if (navigator.permissions?.query) {
    try {
      const status = await navigator.permissions.query({ name: 'geolocation' });
      if (status.state === 'granted') return true;
    } catch {
      // Permission queries are not supported everywhere; fall through.
    }
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      () => resolve(true),
      () => resolve(false),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });
}

/** One-shot position fix (used to prefill a coordinate field). */
export async function getCurrentPosition(): Promise<{
  latitude: number;
  longitude: number;
} | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return null;
  if (!(await requestLocationPermission())) return null;

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });
}

export async function watchPosition(  onSample: (sample: PositionSample) => void
): Promise<PositionWatcher> {
  const watchId = navigator.geolocation.watchPosition(
    (position) => {
      onSample({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        at: position.timestamp ?? Date.now(),
      });
    },
    undefined,
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
  );

  return { remove: () => navigator.geolocation.clearWatch(watchId) };
}
