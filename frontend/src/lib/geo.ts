export type LatLng = { latitude: number; longitude: number };

export type TrackedPoint = LatLng & { at: number };

const EARTH_RADIUS_M = 6371e3;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance between two coordinates, in kilometres. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);

  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return (2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)) * EARTH_RADIUS_M) / 1000;
}

export function totalDistanceKm(points: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += haversineKm(points[i - 1], points[i]);
  }
  return total;
}

export type Split = { km: number; pace: string };

const toPace = (secondsPerKm: number) => {
  const safe = Math.max(1, Math.round(secondsPerKm));
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${String(safe % 60).padStart(2, '0')}`;
};

/**
 * Splits one kilometre at a time. The timestamp of each kilometre boundary is
 * interpolated from the segment that crosses it, so pace stays accurate even
 * when points are several metres apart.
 */
export function computeSplits(points: TrackedPoint[]): Split[] {
  const splits: Split[] = [];
  if (points.length < 2) return splits;

  let carriedKm = 0;
  let boundaryAt = points[0].at;

  for (let i = 1; i < points.length; i += 1) {
    const previous = points[i - 1];
    const current = points[i];
    const segmentKm = haversineKm(previous, current);

    if (segmentKm <= 0) continue;

    const segmentMs = Math.max(0, current.at - previous.at);
    let distanceIntoSegment = carriedKm;
    let segmentStartAt = previous.at;

    while (distanceIntoSegment + segmentKm >= splits.length + 1) {
      const remainingKm = splits.length + 1 - distanceIntoSegment;
      const ratio = remainingKm / segmentKm;
      const boundaryTime = segmentStartAt + segmentMs * ratio;

      splits.push({ km: splits.length + 1, pace: toPace((boundaryTime - boundaryAt) / 1000) });

      boundaryAt = boundaryTime;
      distanceIntoSegment = splits.length;
      segmentStartAt = boundaryTime;
    }

    carriedKm += segmentKm;
  }

  return splits;
}

export function currentPace(points: TrackedPoint[], windowMs = 30000): string | null {
  if (points.length < 2) return null;

  const last = points[points.length - 1];
  const windowStart = last.at - windowMs;
  const recent = points.filter((point) => point.at >= windowStart);

  if (recent.length < 2) return null;

  const distance = totalDistanceKm(recent);
  const seconds = (recent[recent.length - 1].at - recent[0].at) / 1000;

  if (distance <= 0 || seconds <= 0) return null;

  return toPace(seconds / distance);
}

export function formatTimer(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return [hours, minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':');
}
