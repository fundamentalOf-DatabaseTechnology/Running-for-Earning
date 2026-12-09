/**
 * Sprint 4 E9: pure GPS track logic (D9.4). No React, no Leaflet, no Capacitor, no timers, so QA can
 * unit-test it in the node environment. Implements R9.5 – R9.11 exactly:
 *   R9.6  haversine with R = 6 371 008.8 m
 *   R9.7  fix acceptance: accuracy ≤ 25 m, not stale (> 15 s old on arrival), strictly newer than the last
 *         fix that passed, finite and in-range coordinates
 *   R9.8  jitter: a fix extends the track only if it is ≥ max(5 m, fix.accuracy) from the anchor
 *   R9.9  jumps: > 12 m/s when dt ≤ 30 s, > 25 km/h (125/18 m/s) when dt > 30 s (a signal gap);
 *         after 5 consecutive jump rejections the next passing fix re-anchors with 0 m added
 *   R9.5  distance_km = floor(total_m) / 1000 (never rounded up)
 *   R9.4  duration from a monotonic clock, ≥ 1 s, capped at 86 400 s
 *   R9.11 GPS quality bands
 * The state is treated as immutable: `addFix` returns a new state object, and `track` is a NEW array only
 * when a point is appended (so the map's memoised thinning does not recompute on every timer tick).
 * Coordinates live in memory only; `toPayload` returns distance/time/start, never coordinates.
 * Sprint 5 (E12, D12.6): `route` mirrors `track` with the fix timestamps (`route.length === track.length`), so
 * `routeSimplify.toRouteData` can build the optional `route_data` (R12.4). `toPayload` is unchanged.
 */
import type { GpsQuality, LatLngTuple, RunPayload } from './components/types';
import { toLocalISOWithOffset } from './components/shared/validation';

/* ------------------------------------------------------------------ constants (D9.4) */
export const EARTH_RADIUS_M = 6_371_008.8;
export const MAX_ACCURACY_M = 25;
export const MIN_SEGMENT_M = 5;
export const MAX_SEGMENT_SPEED_MPS = 12;
export const MAX_GAP_SPEED_MPS = 125 / 18;
export const GAP_SECONDS = 30;
export const STALE_FIX_MS = 15_000;
export const REANCHOR_AFTER = 5;
export const START_WAIT_MS = 30_000;
export const MAX_DURATION_S = 86_400;
/** R9.11 quality bands. */
export const GOOD_ACCURACY_M = 10;
export const NO_FIX_AFTER_MS = 10_000;
/** R9.12 / R6.1: runs under 100 m are not sent. */
export const MIN_RUN_M = 100;

/** One position fix, normalised from the plugin / browser (`timestamp` = epoch ms of the fix). */
export interface GeoFix {
  lat: number;
  lng: number;
  /** Horizontal accuracy radius in metres. */
  accuracy: number;
  timestamp: number;
}

/** E12 (R12.2): one route point; `ts` = the accepted fix's `GeoFix.timestamp` (epoch ms). */
export interface RoutePoint {
  lat: number;
  lng: number;
  ts: number;
}

export type FixReason = 'accuracy' | 'stale' | 'order' | 'invalid' | 'jitter' | 'jump' | 'gap-accepted' | 'reanchor';

export interface TrackCounts {
  /** R9.7 drops (accuracy + stale + order + invalid). */
  dropped: number;
  jitter: number;
  jumps: number;
  /** Gap segments (dt > 30 s) that passed and were counted as a straight line. */
  gaps: number;
  reanchors: number;
}

export interface TrackState {
  /** Last point added to the track (the R9.8/R9.9 anchor). */
  anchor: GeoFix | null;
  /** Timestamp of the last fix that passed R9.7 (for the order check). */
  lastPassedTs: number | null;
  /** Unfloored sum of accepted segments, metres. */
  totalM: number;
  /** Accepted points, oldest first. A new array only when a point is appended. */
  track: LatLngTuple[];
  /** E12 (D12.6): the same accepted points with their fix timestamps. Appended exactly when `track` is. */
  route: RoutePoint[];
  consecutiveJumps: number;
  counts: TrackCounts;
}

export interface AddFixResult {
  state: TrackState;
  /** True when the fix became a track point (first anchor, normal segment, gap segment or re-anchor). */
  accepted: boolean;
  reason?: FixReason;
}

/* ------------------------------------------------------------------ R9.6 */
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in metres (R9.6). */
export function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dPhi = toRad(b.lat - a.lat);
  const dLambda = toRad(b.lng - a.lng);
  const h = Math.sin(dPhi / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLambda / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* ------------------------------------------------------------------ R9.7 */
/** R9.7 (d): finite, in range. */
export function isValidFix(fix: GeoFix): boolean {
  return (
    Number.isFinite(fix.lat) &&
    Number.isFinite(fix.lng) &&
    Number.isFinite(fix.accuracy) &&
    Number.isFinite(fix.timestamp) &&
    Math.abs(fix.lat) <= 90 &&
    Math.abs(fix.lng) <= 180 &&
    fix.accuracy >= 0
  );
}

/**
 * The R9.7 checks that do not depend on track history (invalid → accuracy → stale). Also used for start
 * gating (R9.10: Start unlocks on the first fix that passes R9.7). Returns null when the fix passes.
 */
export function checkFix(fix: GeoFix, nowMs: number): 'invalid' | 'accuracy' | 'stale' | null {
  if (!isValidFix(fix)) return 'invalid';
  if (fix.accuracy > MAX_ACCURACY_M) return 'accuracy';
  if (nowMs - fix.timestamp > STALE_FIX_MS) return 'stale';
  return null;
}

/* ------------------------------------------------------------------ track state */
export function createTrackState(): TrackState {
  return {
    anchor: null,
    lastPassedTs: null,
    totalM: 0,
    track: [],
    route: [],
    consecutiveJumps: 0,
    counts: { dropped: 0, jitter: 0, jumps: 0, gaps: 0, reanchors: 0 },
  };
}

const bump = (c: TrackCounts, k: keyof TrackCounts): TrackCounts => ({ ...c, [k]: c[k] + 1 });

/**
 * Applies one fix (R9.7 → R9.9). `nowMs` = Date.now() when the fix arrived (for the stale check).
 * Pure: returns a new state; the input is not modified.
 */
export function addFix(state: TrackState, fix: GeoFix, nowMs: number): AddFixResult {
  // R9.7: acceptance filter.
  const bad = checkFix(fix, nowMs);
  if (bad) return { state: { ...state, counts: bump(state.counts, 'dropped') }, accepted: false, reason: bad };
  if (state.lastPassedTs != null && fix.timestamp <= state.lastPassedTs) {
    return { state: { ...state, counts: bump(state.counts, 'dropped') }, accepted: false, reason: 'order' };
  }
  const passed: TrackState = { ...state, lastPassedTs: fix.timestamp };
  const point: LatLngTuple = [fix.lat, fix.lng];
  const routePoint: RoutePoint = { lat: fix.lat, lng: fix.lng, ts: fix.timestamp };

  // First fix after Start becomes the first anchor (R9.10).
  if (!passed.anchor) {
    return { state: { ...passed, anchor: fix, track: [...passed.track, point], route: [...passed.route, routePoint] }, accepted: true };
  }

  // R9.9 re-anchor: after 5 consecutive jump rejections, this fix becomes the anchor with 0 m added.
  if (passed.consecutiveJumps >= REANCHOR_AFTER) {
    return {
      state: {
        ...passed,
        anchor: fix,
        track: [...passed.track, point],
        route: [...passed.route, routePoint],
        consecutiveJumps: 0,
        counts: bump(passed.counts, 'reanchors'),
      },
      accepted: true,
      reason: 'reanchor',
    };
  }

  const d = haversineMeters(passed.anchor, fix);
  // R9.8 jitter: the anchor stays where it is, so slow movement is counted once it is far enough.
  if (d < Math.max(MIN_SEGMENT_M, fix.accuracy)) {
    return { state: { ...passed, counts: bump(passed.counts, 'jitter') }, accepted: false, reason: 'jitter' };
  }

  // R9.9 jumps (dt > 0 is guaranteed: anchor.timestamp ≤ lastPassedTs < fix.timestamp).
  const dt = (fix.timestamp - passed.anchor.timestamp) / 1000;
  const gap = dt > GAP_SECONDS;
  const limit = gap ? MAX_GAP_SPEED_MPS : MAX_SEGMENT_SPEED_MPS;
  if (d / dt > limit) {
    return {
      state: { ...passed, consecutiveJumps: passed.consecutiveJumps + 1, counts: bump(passed.counts, 'jumps') },
      accepted: false,
      reason: 'jump',
    };
  }

  return {
    state: {
      ...passed,
      anchor: fix,
      totalM: passed.totalM + d,
      track: [...passed.track, point],
      route: [...passed.route, routePoint],
      consecutiveJumps: 0,
      counts: gap ? bump(passed.counts, 'gaps') : passed.counts,
    },
    accepted: true,
    reason: gap ? 'gap-accepted' : undefined,
  };
}

/* ------------------------------------------------------------------ R9.4, R9.5, payload */
/** R9.5: whole metres, floored (never overstates). */
export function flooredMeters(totalM: number): number {
  return Math.max(0, Math.floor(totalM));
}

/** R9.5: `Math.floor(total_m) / 1000` (≤ 3 decimals). */
export function distanceKmFor(totalM: number): number {
  return flooredMeters(totalM) / 1000;
}

/** Whole elapsed seconds from a monotonic clock (`performance.now()` values), not capped, ≥ 0. Used for the UI tick. */
export function elapsedSecondsBetween(startPerfMs: number, nowPerfMs: number): number {
  return Math.max(0, Math.floor((nowPerfMs - startPerfMs) / 1000));
}

/** R9.4: `Math.max(1, Math.round(ms / 1000))`, capped at 86 400 s. */
export function durationSecondsFor(elapsedMs: number): number {
  return Math.min(MAX_DURATION_S, Math.max(1, Math.round(elapsedMs / 1000)));
}

/** R9.3: the Start instant floored to the whole second, with the local offset. */
export function startedAtFor(startMs: number): string {
  return toLocalISOWithOffset(new Date(Math.floor(startMs / 1000) * 1000));
}

/**
 * R9.2 payload (the Sprint 2 contract; the idempotency key is added by the sender).
 * `durationSeconds` is normalised with the same rules as `durationSecondsFor` (integer, 1 … 86 400).
 */
export function toPayload(state: Pick<TrackState, 'totalM'>, startMs: number, durationSeconds: number): RunPayload {
  return {
    distance_km: distanceKmFor(state.totalM),
    duration_seconds: Math.min(MAX_DURATION_S, Math.max(1, Math.round(durationSeconds))),
    started_at: startedAtFor(startMs),
  };
}

/** Average pace in s/km; `null` under 100 m (UX: "–:––"). */
export function paceSecondsPerKm(distanceM: number, elapsedSeconds: number): number | null {
  if (distanceM < MIN_RUN_M || elapsedSeconds <= 0) return null;
  return Math.round((elapsedSeconds * 1000) / distanceM);
}

/** R9.11: good ≤ 10 m, fair ≤ 25 m, weak > 25 m, none = no fix yet or none for > 10 s. */
export function gpsQualityFor(accuracyM: number | null, lastFixAtMs: number | null, nowMs: number): GpsQuality {
  if (accuracyM == null || lastFixAtMs == null || nowMs - lastFixAtMs > NO_FIX_AFTER_MS) return 'none';
  if (accuracyM <= GOOD_ACCURACY_M) return 'good';
  if (accuracyM <= MAX_ACCURACY_M) return 'fair';
  return 'weak';
}
