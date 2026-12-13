import { heatmapWeight } from '@/lib/heatmap';
import type { HeatmapCell } from '@/services/api';

/** One intensity sample the map smears into a soft blob. */
export type HeatSpot = {
  key: string;
  latitude: number;
  longitude: number;
  weight: number;
};

/**
 * Drawing every cell is pointless: the faintest ones add nothing but views to
 * render. Keep the busiest, which the API already sorts by.
 */
const MAX_SPOTS = 600;

/**
 * Turns cell aggregates into heat samples, normalised 0..1.
 *
 * The cells arrive already aggregated, so no further smoothing maths is needed
 * here — the soft look comes from how each spot is painted (concentric,
 * low-alpha rings), not from this list.
 */
export function buildHeatSpots(
  cells: HeatmapCell[],
  range: { min: number; max: number }
): HeatSpot[] {
  return cells.slice(0, MAX_SPOTS).map((cell) => ({
    key: `${cell.center_lat},${cell.center_lng}`,
    latitude: cell.center_lat,
    longitude: cell.center_lng,
    weight: heatmapWeight(cell.point_count, range.min, range.max)
  }));
}

/**
 * Concentric rings that fake a radial falloff.
 *
 * A single circle has a hard edge; stacking a wide faint disc, a mid disc and a
 * bright core gives a gradient-like glow, and because several cells overlap the
 * result blends into a continuous cloud rather than distinct dots.
 *
 * Radii are **multiples of the median gap between neighbouring cells**, computed
 * from the data. Fixed radii cannot work: an absolute size that looks smooth in
 * one city merges an entire neighbourhood into a single blob in another (and
 * merged a whole 2 km loop into one blob in this project's own test data).
 */
export const HEAT_RINGS = [
  { radiusFactor: 0.8, alpha: 0.05 },
  { radiusFactor: 0.55, alpha: 0.075 },
  { radiusFactor: 0.32, alpha: 0.11 }
] as const;

type Point2D = { x: number; y: number };

/**
 * Median distance from each point to its nearest neighbour.
 *
 * The median (not the mean) is deliberate: a few outlying cells in another city
 * would drag a mean far away from the spacing of the actual clusters.
 */
export function medianNeighbourSpacing(points: Point2D[]): number {
  if (points.length < 2) return 1;

  const nearest: number[] = [];

  for (let i = 0; i < points.length; i += 1) {
    let best = Number.POSITIVE_INFINITY;

    for (let j = 0; j < points.length; j += 1) {
      if (i === j) continue;
      const dx = points[i].x - points[j].x;
      const dy = points[i].y - points[j].y;
      const distance = Math.hypot(dx, dy);
      if (distance > 0 && distance < best) best = distance;
    }

    if (Number.isFinite(best)) nearest.push(best);
  }

  if (nearest.length === 0) return 1;

  nearest.sort((a, b) => a - b);
  return nearest[Math.floor(nearest.length / 2)];
}

const METRES_PER_DEG_LAT = 110_540;

/** Projects lat/lng to metres so spacing can be measured with `Math.hypot`. */
export function spotsToMetres(spots: HeatSpot[]): Point2D[] {
  const midLat = spots.reduce((sum, spot) => sum + spot.latitude, 0) / (spots.length || 1);
  const metresPerDegLng = 111_320 * Math.cos((midLat * Math.PI) / 180);

  return spots.map((spot) => ({
    x: spot.longitude * metresPerDegLng,
    y: spot.latitude * METRES_PER_DEG_LAT
  }));
}
