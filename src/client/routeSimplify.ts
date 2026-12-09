/**
 * Sprint 5 E12 (D12.7, R12.5a): pure route simplification for the optional `route_data` of POST /api/runs.
 * No React, no Leaflet, no Capacitor, so QA can unit-test it in the node environment.
 *
 *   1. Ramer–Douglas–Peucker on a local equirectangular projection (metres, relative to the first point),
 *      tolerance 3 m. Point-to-SEGMENT distance, so every dropped point lies within the tolerance of the
 *      simplified polyline.
 *   2. If the result has > maxPoints, double the tolerance and repeat: at most 8 tolerances (3 … 384 m).
 *   3. If still > maxPoints, uniform decimation to maxPoints.
 *   4. Round lat/lng to 6 decimals.
 * First and last points are always kept; order and `ts` are preserved. Iterative (explicit stack): tracks can
 * reach 86 400 points. Deterministic for the same input.
 */
import type { RoutePoint, TrackState } from './liveRunTrack';
import { EARTH_RADIUS_M } from './liveRunTrack';

export type { RoutePoint } from './liveRunTrack';

export const ROUTE_SIMPLIFY_TOLERANCE_M = 3;
export const ROUTE_MAX_POINTS = 2000;
export const ROUTE_COORD_DECIMALS = 6;
/** Number of RDP passes (tolerance 3, 6, 12, … 384 m). */
export const ROUTE_SIMPLIFY_MAX_PASSES = 8;

const COORD_SCALE = 10 ** ROUTE_COORD_DECIMALS;

/** Rounds a coordinate to 6 decimals (never -0). */
export function roundCoord(v: number): number {
  const r = Math.round(v * COORD_SCALE) / COORD_SCALE;
  return r === 0 ? 0 : r;
}

/** Local equirectangular projection relative to the first point, in metres. */
function project(points: readonly RoutePoint[]): { xs: Float64Array; ys: Float64Array } {
  const n = points.length;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const rad = Math.PI / 180;
  const lat0 = points[0].lat;
  const lng0 = points[0].lng;
  const kx = EARTH_RADIUS_M * rad * Math.cos(lat0 * rad);
  const ky = EARTH_RADIUS_M * rad;
  for (let i = 0; i < n; i++) {
    xs[i] = (points[i].lng - lng0) * kx;
    ys[i] = (points[i].lat - lat0) * ky;
  }
  return { xs, ys };
}

/** Squared distance from point p to the segment a–b (all in projected metres). */
function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const ex = px - (ax + t * dx);
  const ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

/** Iterative RDP. Returns the kept indices in ascending order (always includes 0 and n-1). */
function rdpIndices(xs: Float64Array, ys: Float64Array, toleranceM: number): number[] {
  const n = xs.length;
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const tol2 = toleranceM * toleranceM;
  const stack: number[] = [0, n - 1];
  while (stack.length) {
    const last = stack.pop() as number;
    const first = stack.pop() as number;
    let maxD = -1;
    let idx = -1;
    const ax = xs[first];
    const ay = ys[first];
    const bx = xs[last];
    const by = ys[last];
    for (let i = first + 1; i < last; i++) {
      const d = segDist2(xs[i], ys[i], ax, ay, bx, by);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx !== -1 && maxD > tol2) {
      keep[idx] = 1;
      stack.push(first, idx, idx, last);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Uniform decimation of an ascending index list to exactly `max` entries (first and last kept). */
function decimate(indices: number[], max: number): number[] {
  const n = indices.length;
  if (n <= max) return indices;
  const out: number[] = new Array(max);
  for (let i = 0; i < max; i++) out[i] = indices[Math.round((i * (n - 1)) / (max - 1))];
  return out;
}

/**
 * R12.5(a): simplifies a route to at most `maxPoints` points (min 2), coordinates rounded to 6 decimals.
 * The input is not modified. Fewer than 2 input points are returned rounded, unchanged otherwise.
 */
export function simplifyRoute(points: readonly RoutePoint[], maxPoints: number = ROUTE_MAX_POINTS): RoutePoint[] {
  const max = Math.max(2, Math.floor(maxPoints));
  const round = (p: RoutePoint): RoutePoint => ({ lat: roundCoord(p.lat), lng: roundCoord(p.lng), ts: p.ts });
  if (points.length <= 2) return points.map(round);

  const { xs, ys } = project(points);
  let tolerance = ROUTE_SIMPLIFY_TOLERANCE_M;
  let kept = rdpIndices(xs, ys, tolerance);
  for (let pass = 1; pass < ROUTE_SIMPLIFY_MAX_PASSES && kept.length > max; pass++) {
    tolerance *= 2;
    kept = rdpIndices(xs, ys, tolerance);
  }
  kept = decimate(kept, max);
  return kept.map((i) => round(points[i]));
}

/**
 * R12.4: the `route_data` to send for a finished live run, or null (field omitted) when the track has
 * fewer than 2 points.
 */
export function toRouteData(state: Pick<TrackState, 'route'>): RoutePoint[] | null {
  if (state.route.length < 2) return null;
  const route = simplifyRoute(state.route);
  return route.length >= 2 ? route : null;
}
