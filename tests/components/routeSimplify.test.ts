/**
 * QA, Sprint 5 (E12): AC-12.15 `simplifyRoute` / `toRouteData` (src/client/routeSimplify.ts) and AC-12.16 the
 * `route` mirror in `liveRunTrack.addFix`. Node environment. The oracle is the spec (R12.5a): RDP on a local
 * equirectangular projection, tolerance 3 m doubled up to 8 passes (≤ 384 m), then uniform decimation to 2 000;
 * first/last kept; order and ts preserved; 6 decimals.
 */
import { describe, expect, it } from 'vitest';
import { simplifyRoute, toRouteData, ROUTE_MAX_POINTS, ROUTE_SIMPLIFY_TOLERANCE_M, ROUTE_COORD_DECIMALS } from '../../src/client/routeSimplify';
import { addFix, createTrackState, toPayload, type GeoFix, type RoutePoint } from '../../src/client/liveRunTrack';

const R = 6_371_008.8;
const M_PER_DEG = (R * Math.PI) / 180;
const T0 = 1_765_000_000_000;

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** n fixes at 1 Hz, ~3 m/s on a wandering heading, ±2 m noise, around (lat0, lng0). */
function noisyTrack(n: number, seed = 1, lat0 = 52.52, lng0 = 13.405): RoutePoint[] {
  const rand = rng(seed);
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
  let x = 0;
  let y = 0;
  let heading = 0;
  const out: RoutePoint[] = [];
  for (let i = 0; i < n; i++) {
    heading += (rand() - 0.5) * 0.3;
    x += 3 * Math.cos(heading);
    y += 3 * Math.sin(heading);
    const nx = (rand() - 0.5) * 4;
    const ny = (rand() - 0.5) * 4;
    out.push({ lat: lat0 + (y + ny) / M_PER_DEG, lng: lng0 + (x + nx) / kx, ts: T0 + i * 1000 });
  }
  return out;
}

/** Projected metres (same projection as the spec: relative to the first point). */
function projector(first: RoutePoint) {
  const kx = M_PER_DEG * Math.cos((first.lat * Math.PI) / 180);
  return (p: RoutePoint) => ({ x: (p.lng - first.lng) * kx, y: (p.lat - first.lat) * M_PER_DEG });
}

function segDist(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Max distance of every dropped input point from the simplified segment that spans it (by ts). */
function maxDeviation(input: RoutePoint[], out: RoutePoint[]): number {
  const proj = projector(input[0]);
  let j = 0;
  let max = 0;
  for (const p of input) {
    while (j < out.length - 2 && out[j + 1].ts <= p.ts) j++;
    if (p.ts === out[j].ts || p.ts === out[j + 1].ts) continue;
    max = Math.max(max, segDist(proj(p), proj(out[j]), proj(out[j + 1])));
  }
  return max;
}

const decimals = (v: number) => (String(v).split('.')[1] ?? '').length;

function expectWellFormed(input: RoutePoint[], out: RoutePoint[], max = ROUTE_MAX_POINTS) {
  expect(out.length).toBeGreaterThanOrEqual(2);
  expect(out.length).toBeLessThanOrEqual(max);
  expect(out[0].ts).toBe(input[0].ts);
  expect(out[out.length - 1].ts).toBe(input[input.length - 1].ts);
  const byTs = new Map(input.map((p) => [p.ts, p]));
  for (let i = 0; i < out.length; i++) {
    if (i > 0) expect(out[i].ts).toBeGreaterThan(out[i - 1].ts);
    expect(Object.keys(out[i]).sort()).toEqual(['lat', 'lng', 'ts']);
    expect(decimals(out[i].lat)).toBeLessThanOrEqual(6);
    expect(decimals(out[i].lng)).toBeLessThanOrEqual(6);
    const src = byTs.get(out[i].ts)!; // every output point is an input point (rounded), never invented
    expect(src).toBeDefined();
    expect(Math.abs(out[i].lat - src.lat)).toBeLessThanOrEqual(5e-7 + 1e-12);
    expect(Math.abs(out[i].lng - src.lng)).toBeLessThanOrEqual(5e-7 + 1e-12);
    expect(Object.is(out[i].lat, -0) || Object.is(out[i].lng, -0)).toBe(false);
  }
}

describe('AC-12.15 simplifyRoute (R12.5a)', () => {
  it('constants match the spec', () => {
    expect([ROUTE_SIMPLIFY_TOLERANCE_M, ROUTE_MAX_POINTS, ROUTE_COORD_DECIMALS]).toEqual([3, 2000, 6]);
  });

  it('a 10 000-point straight line → exactly 2 points (first and last), north-south and diagonal', () => {
    for (const [dLat, dLng] of [
      [1e-5, 0],
      [1e-5, 1.3e-5],
    ]) {
      const line = Array.from({ length: 10_000 }, (_, i) => ({ lat: 48.1 + i * dLat, lng: 11.5 + i * dLng, ts: T0 + i * 1000 }));
      const out = simplifyRoute(line);
      expect(out).toHaveLength(2);
      expect(out[0]).toEqual({ lat: 48.1, lng: 11.5, ts: T0 });
      expect(out[1].ts).toBe(line[9999].ts);
    }
  });

  it('1 h noisy track (3 600 points): first pass at 3 m; every dropped point within 3 m (+0.2 m rounding slack)', () => {
    const input = noisyTrack(3600, 11);
    const out = simplifyRoute(input);
    expectWellFormed(input, out);
    expect(out.length).toBeLessThan(input.length);
    const dev = maxDeviation(input, out);
    expect(dev).toBeLessThanOrEqual(3 + 0.2);
  });

  it('24 h noisy track (86 400 points, 1 Hz) → ≤ 2 000 points, well-formed, deviation ≤ 384 m, < 1 s, deterministic, input untouched', () => {
    const input = noisyTrack(86_400, 7);
    const copy = JSON.stringify(input);
    const t0 = performance.now();
    const out = simplifyRoute(input);
    const ms = performance.now() - t0;
    console.log(`[qa] simplifyRoute 86 400 → ${out.length} points in ${ms.toFixed(0)} ms, max deviation ${maxDeviation(input, out).toFixed(1)} m`);
    expect(ms).toBeLessThan(1000);
    expectWellFormed(input, out);
    expect(maxDeviation(input, out)).toBeLessThanOrEqual(384 + 0.2);
    expect(simplifyRoute(input)).toEqual(out);
    expect(JSON.stringify(input)).toBe(copy);
  });

  it('pathological zig-zag (amplitude 1 km, 5 000 corners) survives 384 m → uniform decimation to exactly 2 000, first/last kept', () => {
    const input = Array.from({ length: 5000 }, (_, i) => ({ lat: 45 + (i % 2) * 0.009, lng: 7 + i * 0.0001, ts: T0 + i * 1000 }));
    const out = simplifyRoute(input);
    expect(out).toHaveLength(2000);
    expectWellFormed(input, out);
  });

  it('maxPoints argument: 10 → ≤ 10; values < 2 are clamped to 2; ≤ 2 input points are only rounded', () => {
    const input = noisyTrack(3600, 3);
    expect(simplifyRoute(input, 10).length).toBeLessThanOrEqual(10);
    const two = simplifyRoute(input, 1);
    expect(two).toHaveLength(2);
    expect([two[0].ts, two[1].ts]).toEqual([input[0].ts, input[3599].ts]);
    expect(simplifyRoute([{ lat: 1.23456789, lng: -0.00000001, ts: 5 }])).toEqual([{ lat: 1.234568, lng: 0, ts: 5 }]);
    expect(simplifyRoute([])).toEqual([]);
  });

  it('out-and-back route keeps the turn-around point', () => {
    const out1 = Array.from({ length: 500 }, (_, i) => ({ lat: 50 + i * 1e-5, lng: 8, ts: T0 + i * 1000 }));
    const back = Array.from({ length: 500 }, (_, i) => ({ lat: 50 + (499 - i) * 1e-5, lng: 8.00001, ts: T0 + (500 + i) * 1000 }));
    const out = simplifyRoute([...out1, ...back]);
    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...out.map((p) => p.lat))).toBeCloseTo(50 + 499e-5, 5);
  });
});

describe('AC-12.15 toRouteData', () => {
  it('< 2 route points → null; 2 points → 2; a long state → simplified', () => {
    expect(toRouteData({ route: [] })).toBeNull();
    expect(toRouteData({ route: [{ lat: 1, lng: 1, ts: 1 }] })).toBeNull();
    expect(toRouteData({ route: [{ lat: 1, lng: 1, ts: 1 }, { lat: 1.0000001, lng: 1, ts: 2 }] })).toEqual([
      { lat: 1, lng: 1, ts: 1 },
      { lat: 1, lng: 1, ts: 2 },
    ]);
    const big = noisyTrack(10_000, 5);
    const r = toRouteData({ route: big })!;
    expect(r.length).toBeLessThanOrEqual(2000);
    expectWellFormed(big, r);
  });
});

/* ------------------------------------------------------------------ AC-12.16 liveRunTrack route mirror */

describe('AC-12.16 liveRunTrack: route mirrors track with the accepted fix timestamps', () => {
  const BASE = { lat: 51.5, lng: -0.12 };
  const fixAt = (northM: number, t: number, accuracy = 5, eastM = 0): GeoFix => ({
    lat: BASE.lat + northM / M_PER_DEG,
    lng: BASE.lng + eastM / (M_PER_DEG * Math.cos((BASE.lat * Math.PI) / 180)),
    accuracy,
    timestamp: T0 + t * 1000,
  });

  it('route.length === track.length after EVERY addFix across accept / jitter / accuracy / stale / order / jump / gap / re-anchor', () => {
    const fixes: Array<[GeoFix, number?]> = [
      [fixAt(0, 0)], // first anchor
      [fixAt(10, 3)], // normal
      [fixAt(12, 4)], // jitter (2 m)
      [fixAt(20, 5, 40)], // accuracy > 25 → dropped
      [fixAt(25, 6), T0 + 6000 + 20_000], // stale → dropped
      [fixAt(25, 6)], // normal
      [fixAt(26, 6)], // equal timestamp → order drop
      [fixAt(400, 7)], // jump 1
      [fixAt(800, 8)], // jump 2
      [fixAt(900, 9)], // jump 3
      [fixAt(1000, 10)], // jump 4
      [fixAt(1100, 11)], // jump 5
      [fixAt(1200, 12)], // re-anchor (0 m)
      [fixAt(1210, 13)], // normal after re-anchor
      [fixAt(1600, 113)], // gap 100 s, 390 m (3.9 m/s) → gap-accepted
      [fixAt(1610, 114, 5, 5)], // normal
    ];
    let s = createTrackState();
    const accepted: GeoFix[] = [];
    const reasons: Array<string | undefined> = [];
    for (const [f, now] of fixes) {
      const r = addFix(s, f, now ?? f.timestamp);
      s = r.state;
      reasons.push(r.accepted ? r.reason ?? 'ok' : r.reason);
      if (r.accepted) accepted.push(f);
      expect(s.route.length).toBe(s.track.length);
    }
    expect(reasons).toEqual(['ok', 'ok', 'jitter', 'accuracy', 'stale', 'ok', 'order', 'jump', 'jump', 'jump', 'jump', 'jump', 'reanchor', 'ok', 'gap-accepted', 'ok']);
    expect(s.route).toHaveLength(accepted.length);
    s.route.forEach((p, i) => {
      expect(p).toEqual({ lat: accepted[i].lat, lng: accepted[i].lng, ts: accepted[i].timestamp });
      expect([p.lat, p.lng]).toEqual(s.track[i]);
    });
    // ts strictly increasing (the server rule R12.2) is guaranteed by the order check
    for (let i = 1; i < s.route.length; i++) expect(s.route[i].ts).toBeGreaterThan(s.route[i - 1].ts);
  });

  it('toPayload key set is unchanged (no route, no coordinates)', () => {
    let s = createTrackState();
    s = addFix(s, fixAt(0, 0), T0).state;
    s = addFix(s, fixAt(200, 60), T0 + 60_000).state;
    const p = toPayload(s, T0, 60);
    expect(Object.keys(p).sort()).toEqual(['distance_km', 'duration_seconds', 'started_at']);
  });

  it('a rejected fix returns a state whose route is the SAME array (no copy, nothing appended)', () => {
    const s1 = addFix(createTrackState(), fixAt(0, 0), T0).state;
    const s2 = addFix(s1, fixAt(1, 1), T0 + 1000).state; // jitter
    expect(s2.route).toBe(s1.route);
  });
});
