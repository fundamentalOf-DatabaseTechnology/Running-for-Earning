/**
 * Sprint 4 QA (E9): the pure GPS track module `src/client/liveRunTrack.ts`, node environment.
 * AC-9.1 – AC-9.8 plus every R9.4 – R9.12 threshold at and just past its boundary. The oracle is the spec
 * (handoff.md E9 business rules), written out as literal numbers here, not the module's constants.
 */
import { describe, expect, it } from 'vitest';
import {
  addFix,
  checkFix,
  createTrackState,
  distanceKmFor,
  durationSecondsFor,
  elapsedSecondsBetween,
  flooredMeters,
  gpsQualityFor,
  haversineMeters,
  isValidFix,
  MIN_RUN_M,
  paceSecondsPerKm,
  startedAtFor,
  toPayload,
  type GeoFix,
  type TrackState,
} from '../../src/client/liveRunTrack';
import { RUN_LIMITS } from '../../src/client/components/constants';

/* ------------------------------------------------------------------ spec oracle (literal numbers) */
const SPEC = {
  R: 6_371_008.8, // R9.6
  maxAccuracy: 25, // R9.7 (a)
  staleMs: 15_000, // R9.7 (c)
  minSegment: 5, // R9.8
  maxSegmentSpeed: 12, // R9.9 (dt <= 30 s)
  maxGapSpeed: 125 / 18, // R9.9 (dt > 30 s) = 25 km/h
  gapSeconds: 30,
  reanchorAfter: 5,
  maxDuration: 86_400, // R9.4
  minRunM: 100, // R9.12
  goodAccuracy: 10, // R9.11
  noFixMs: 10_000, // R9.11
};

/** Metres per degree of latitude on the spec sphere (a meridian arc: haversine = R·Δφ exactly). */
const M_PER_DEG = (SPEC.R * Math.PI) / 180;
const T0 = 1_765_000_000_000; // a fixed epoch ms
const BASE = { lat: 51.5, lng: -0.12 };

/** A fix `northM` metres north of BASE, `t` seconds after T0. */
function fixAt(northM: number, t: number, accuracy = 5, eastM = 0): GeoFix {
  const lat = BASE.lat + northM / M_PER_DEG;
  const lng = BASE.lng + eastM / (M_PER_DEG * Math.cos((BASE.lat * Math.PI) / 180));
  return { lat, lng, accuracy, timestamp: T0 + t * 1000 };
}

/** Feeds fixes in order; `now` = the fix's own timestamp (fresh on arrival) unless given. */
function feed(fixes: GeoFix[], state: TrackState = createTrackState()) {
  const reasons: Array<string | undefined> = [];
  let s = state;
  for (const f of fixes) {
    const r = addFix(s, f, f.timestamp);
    reasons.push(r.accepted ? r.reason ?? 'ok' : r.reason);
    s = r.state;
  }
  return { state: s, reasons };
}

/** Deterministic PRNG (mulberry32) so the jitter fixture is reproducible. */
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

/* ------------------------------------------------------------------ R9.6 haversine */
describe('AC-9.1 haversine (R9.6, R = 6 371 008.8 m)', () => {
  it('(0,0)→(1,0) and (0,0)→(0,1) = 111 195 m ± 1 m; both equal π·R/180', () => {
    const expected = (Math.PI * SPEC.R) / 180; // 111 195.08 m
    expect(expected).toBeCloseTo(111_195.08, 1);
    expect(Math.abs(haversineMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }) - 111_195)).toBeLessThan(1);
    expect(Math.abs(haversineMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 111_195)).toBeLessThan(1);
    expect(haversineMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(expected, 6);
  });

  it('identical points = 0 (several locations, incl. the poles and the antimeridian)', () => {
    for (const p of [{ lat: 0, lng: 0 }, BASE, { lat: 90, lng: 0 }, { lat: -90, lng: 45 }, { lat: 10, lng: 180 }, { lat: -33.9, lng: -180 }]) {
      expect(haversineMeters(p, p)).toBe(0);
    }
  });

  it('is symmetric and matches known distances (quarter meridian, antipodes, London→Paris)', () => {
    const a = { lat: 51.5074, lng: -0.1278 };
    const b = { lat: 48.8566, lng: 2.3522 };
    expect(haversineMeters(a, b)).toBeCloseTo(haversineMeters(b, a), 9);
    // Equator → pole is a quarter of the circumference on the sphere.
    expect(haversineMeters({ lat: 0, lng: 0 }, { lat: 90, lng: 0 })).toBeCloseTo((Math.PI / 2) * SPEC.R, 3);
    // Antipodes: half the circumference (asin clamp keeps it finite).
    expect(haversineMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 180 })).toBeCloseTo(Math.PI * SPEC.R, 3);
    // London → Paris ≈ 343.5 km on this sphere.
    expect(Math.abs(haversineMeters(a, b) - 343_550)).toBeLessThan(1_000);
  });

  it('a generated 400 m straight track (1 m/s steps of 4 m) sums to 400 m ± 0.5 %', () => {
    const fixes: GeoFix[] = [];
    for (let i = 0; i <= 100; i++) fixes.push(fixAt(i * 4, i * 2, 4));
    const { state } = feed(fixes);
    expect(Math.abs(state.totalM - 400) / 400).toBeLessThan(0.005);
  });
});

/* ------------------------------------------------------------------ R9.7 acceptance */
describe('AC-9.2 / AC-9.3 fix acceptance (R9.7)', () => {
  it('accuracy 25 is accepted; 25.0001 and 25.1 are dropped with reason "accuracy" and add no distance', () => {
    let s = feed([fixAt(0, 0)]).state;
    const ok = addFix(s, fixAt(30, 10, SPEC.maxAccuracy), T0 + 10_000);
    expect(ok.accepted).toBe(true);
    expect(ok.state.totalM).toBeCloseTo(30, 6);
    s = feed([fixAt(0, 0)]).state;
    for (const acc of [25.0001, 25.1, 1000]) {
      const r = addFix(s, fixAt(30, 10, acc), T0 + 10_000);
      expect(r).toMatchObject({ accepted: false, reason: 'accuracy' });
      expect(r.state.totalM).toBe(0);
      expect(r.state.track).toBe(s.track);
      expect(r.state.counts.dropped).toBe(1);
    }
    expect(checkFix(fixAt(0, 0, 25), T0)).toBeNull();
    expect(checkFix(fixAt(0, 0, 25.1), T0)).toBe('accuracy');
  });

  it('stale: now − timestamp = 15 000 ms passes, 15 001 ms → "stale" (also for the very first fix)', () => {
    const f = fixAt(0, 0);
    expect(checkFix(f, f.timestamp + SPEC.staleMs)).toBeNull();
    expect(checkFix(f, f.timestamp + SPEC.staleMs + 1)).toBe('stale');
    expect(addFix(createTrackState(), f, f.timestamp + SPEC.staleMs).accepted).toBe(true);
    const r = addFix(createTrackState(), f, f.timestamp + SPEC.staleMs + 1);
    expect(r).toMatchObject({ accepted: false, reason: 'stale' });
    expect(r.state.anchor).toBeNull();
  });

  it('order: a timestamp equal to or older than the last passed fix → "order"; 1 ms newer passes', () => {
    const s = feed([fixAt(0, 0), fixAt(20, 5)]).state;
    const same = addFix(s, { ...fixAt(40, 0), timestamp: T0 + 5_000 }, T0 + 6_000);
    expect(same).toMatchObject({ accepted: false, reason: 'order' });
    const older = addFix(s, { ...fixAt(40, 0), timestamp: T0 + 4_999 }, T0 + 6_000);
    expect(older).toMatchObject({ accepted: false, reason: 'order' });
    expect(older.state.totalM).toBe(s.totalM);
    const newer = addFix(s, { ...fixAt(40, 0), timestamp: T0 + 5_001 }, T0 + 6_000);
    expect(newer.reason).not.toBe('order');
  });

  it('invalid: NaN/±Infinity coordinates, |lat| > 90, |lng| > 180, NaN timestamp, negative/NaN accuracy → "invalid"', () => {
    const good = fixAt(0, 0);
    const bad: GeoFix[] = [
      { ...good, lat: NaN },
      { ...good, lng: NaN },
      { ...good, lat: Infinity },
      { ...good, lng: -Infinity },
      { ...good, lat: 90.000001 },
      { ...good, lat: -90.5 },
      { ...good, lng: 180.000001 },
      { ...good, lng: -181 },
      { ...good, timestamp: NaN },
      { ...good, accuracy: NaN },
      { ...good, accuracy: -1 },
    ];
    for (const f of bad) {
      expect(isValidFix(f)).toBe(false);
      const r = addFix(createTrackState(), f, T0);
      expect(r).toMatchObject({ accepted: false, reason: 'invalid' });
      expect(r.state.anchor).toBeNull();
    }
    // The range edges themselves are valid.
    for (const f of [{ ...good, lat: 90 }, { ...good, lat: -90 }, { ...good, lng: 180 }, { ...good, lng: -180 }, { ...good, accuracy: 0 }]) {
      expect(isValidFix(f)).toBe(true);
    }
  });

  it('check order: invalid wins over accuracy and stale; accuracy wins over stale', () => {
    expect(checkFix({ ...fixAt(0, 0, 99), lat: NaN }, T0 + 99_999)).toBe('invalid');
    expect(checkFix(fixAt(0, 0, 99), T0 + 99_999)).toBe('accuracy');
  });

  it('addFix is pure: the input state is never mutated', () => {
    const s = feed([fixAt(0, 0)]).state;
    const snapshot = JSON.stringify(s);
    addFix(s, fixAt(30, 10), T0 + 10_000);
    addFix(s, fixAt(30, 10, 99), T0 + 10_000);
    expect(JSON.stringify(s)).toBe(snapshot);
  });
});

/* ------------------------------------------------------------------ R9.8 jitter */
describe('AC-9.4 jitter (R9.8: d ≥ max(5 m, fix.accuracy))', () => {
  it('min move 5 m: 4.99 m → "jitter" (anchor kept), 5.01 m → accepted (+5.01 m)', () => {
    const s = feed([fixAt(0, 0, 3)]).state;
    const under = addFix(s, fixAt(4.99, 1, 3), T0 + 1_000);
    expect(under).toMatchObject({ accepted: false, reason: 'jitter' });
    expect(under.state.anchor).toBe(s.anchor);
    const over = addFix(s, fixAt(5.01, 1, 3), T0 + 1_000);
    expect(over.accepted).toBe(true);
    expect(over.reason).toBeUndefined();
    expect(over.state.totalM).toBeCloseTo(5.01, 6);
  });

  it('the threshold grows with the fix accuracy: accuracy 20 → 19.9 m is jitter, 20.1 m is counted', () => {
    const s = feed([fixAt(0, 0, 20)]).state;
    expect(addFix(s, fixAt(19.9, 5, 20), T0 + 5_000).reason).toBe('jitter');
    const ok = addFix(s, fixAt(20.1, 5, 20), T0 + 5_000);
    expect(ok.accepted).toBe(true);
    expect(ok.state.totalM).toBeCloseTo(20.1, 6);
  });

  it('60 fixes randomly within 4 m of one point (accuracy 5 m) → total 0 m', () => {
    const rand = rng(42);
    const fixes: GeoFix[] = [fixAt(0, 0, 5)];
    for (let i = 1; i <= 60; i++) {
      const r = rand() * 4;
      const a = rand() * 2 * Math.PI;
      fixes.push(fixAt(r * Math.cos(a), i, 5, r * Math.sin(a)));
    }
    const { state, reasons } = feed(fixes);
    expect(state.totalM).toBe(0);
    expect(reasons.slice(1).every((x) => x === 'jitter')).toBe(true);
    expect(state.track).toHaveLength(1);
  });

  it('a runner moving 3 m per fix for 10 fixes → 30 m ± 5 m (the anchor holds, slow movement is not lost)', () => {
    const fixes: GeoFix[] = [];
    for (let i = 0; i <= 10; i++) fixes.push(fixAt(i * 3, i, 3));
    const { state } = feed(fixes);
    expect(Math.abs(state.totalM - 30)).toBeLessThanOrEqual(5);
  });
});

/* ------------------------------------------------------------------ R9.9 jumps and gaps */
describe('AC-9.5 / AC-9.6 jump and gap filter (R9.9)', () => {
  it('max speed 12 m/s for dt ≤ 30 s: 12.0 m/s and 11.9 m/s accepted; 12.01 and 13 m/s → "jump"', () => {
    const s = feed([fixAt(0, 0)]).state;
    expect(addFix(s, fixAt(119, 10), T0 + 10_000).accepted).toBe(true); // 11.9 m/s
    expect(addFix(s, fixAt(119.99, 10), T0 + 10_000).accepted).toBe(true); // 11.999 m/s
    expect(addFix(s, fixAt(120.1, 10), T0 + 10_000).reason).toBe('jump'); // 12.01 m/s
    const j = addFix(s, fixAt(130, 10), T0 + 10_000); // 13 m/s
    expect(j).toMatchObject({ accepted: false, reason: 'jump' });
    expect(j.state.anchor).toBe(s.anchor);
    expect(j.state.totalM).toBe(0);
    expect(j.state.consecutiveJumps).toBe(1);
  });

  it('dt = exactly 30 s still uses 12 m/s (350 m accepted, not a gap); dt = 30.001 s switches to 25 km/h (350 m → jump)', () => {
    const s = feed([fixAt(0, 0)]).state;
    const at30 = addFix(s, { ...fixAt(350, 0), timestamp: T0 + 30_000 }, T0 + 30_000); // 11.67 m/s
    expect(at30.accepted).toBe(true);
    expect(at30.reason).toBeUndefined();
    expect(at30.state.counts.gaps).toBe(0);
    const past = addFix(s, { ...fixAt(350, 0), timestamp: T0 + 30_001 }, T0 + 30_001); // 11.67 m/s > 6.944
    expect(past.reason).toBe('jump');
  });

  it('30 s gap cap at 25 km/h: dt 120 s, 800 m (6.67 m/s) → "gap-accepted" +800 m; 900 m (7.5 m/s) → "jump"', () => {
    const s = feed([fixAt(0, 0)]).state;
    const ok = addFix(s, fixAt(800, 120), T0 + 120_000);
    expect(ok).toMatchObject({ accepted: true, reason: 'gap-accepted' });
    expect(ok.state.totalM).toBeCloseTo(800, 6);
    expect(ok.state.counts.gaps).toBe(1);
    expect(addFix(s, fixAt(900, 120), T0 + 120_000)).toMatchObject({ accepted: false, reason: 'jump' });
  });

  it('gap boundary at exactly 25 km/h: 833.3 m / 120 s passes, 833.4 m / 120 s is a jump', () => {
    const limit = SPEC.maxGapSpeed * 120; // 833.33 m
    const s = feed([fixAt(0, 0)]).state;
    expect(addFix(s, fixAt(limit - 0.03, 120), T0 + 120_000).reason).toBe('gap-accepted');
    expect(addFix(s, fixAt(limit + 0.07, 120), T0 + 120_000).reason).toBe('jump');
  });

  it('a 1 s-spaced 3 m/s track with one fix offset 200 m sideways → that fix is "jump" and the total equals the clean track ± 1 m', () => {
    const clean: GeoFix[] = [];
    for (let i = 0; i <= 60; i++) clean.push(fixAt(i * 3, i, 3));
    const noisy = clean.map((f, i) => (i === 30 ? fixAt(i * 3, i, 3, 200) : f));
    const without = clean.filter((_, i) => i !== 30); // the spec's oracle: "the track without it"
    const a = feed(without);
    const b = feed(noisy);
    expect(b.reasons[30]).toBe('jump');
    expect(b.state.counts.jumps).toBe(1);
    expect(Math.abs(a.state.totalM - b.state.totalM)).toBeLessThanOrEqual(1);
    // And it never adds distance compared with the clean track (an underestimate at most).
    expect(b.state.totalM).toBeLessThanOrEqual(feed(clean).state.totalM + 1e-9);
  });
});

describe('AC-9.7 re-anchor after 5 consecutive jumps (R9.9)', () => {
  it('a first anchor 1 km off, then true fixes: 5 × "jump", the 6th re-anchors with 0 m added, then accumulates normally', () => {
    const bad = fixAt(1000, 0, 5); // the first anchor, 1 km north of the true position
    const trueFixes: GeoFix[] = [];
    for (let i = 1; i <= 12; i++) trueFixes.push(fixAt(i * 3, i, 3));
    const { state, reasons } = feed([bad, ...trueFixes]);
    expect(reasons[0]).toBe('ok');
    expect(reasons.slice(1, 6)).toEqual(['jump', 'jump', 'jump', 'jump', 'jump']);
    expect(reasons[6]).toBe('reanchor');
    expect(state.counts.reanchors).toBe(1);
    expect(state.counts.jumps).toBe(5);
    // After the re-anchor at fix 6 (18 m), fixes 7…12 move 3 m each → 18 m from the new anchor, counted
    // once each step reaches ≥ 5 m (every 2nd fix: 6 m), so ≈ 18 m total; nothing from the 1 km jump.
    expect(state.totalM).toBeGreaterThan(12);
    expect(state.totalM).toBeLessThanOrEqual(18.000001);
  });

  it('the re-anchor itself adds 0 m and resets the counter', () => {
    let s = feed([fixAt(0, 0)]).state;
    for (let i = 1; i <= SPEC.reanchorAfter; i++) {
      const r = addFix(s, fixAt(5000 + i, i), T0 + i * 1000);
      expect(r.reason).toBe('jump');
      s = r.state;
    }
    expect(s.consecutiveJumps).toBe(5);
    const re = addFix(s, fixAt(5000 + 6, 6), T0 + 6_000);
    expect(re).toMatchObject({ accepted: true, reason: 'reanchor' });
    expect(re.state.totalM).toBe(0);
    expect(re.state.consecutiveJumps).toBe(0);
    expect(re.state.anchor?.timestamp).toBe(T0 + 6_000);
  });

  it('4 jumps then a normal segment resets the counter: 5 more jumps are needed before a re-anchor', () => {
    let s = feed([fixAt(0, 0)]).state;
    for (let i = 1; i <= 4; i++) s = addFix(s, fixAt(5000, i), T0 + i * 1000).state;
    expect(s.consecutiveJumps).toBe(4);
    s = addFix(s, fixAt(10, 5), T0 + 5_000).state; // 10 m in 5 s: normal
    expect(s.consecutiveJumps).toBe(0);
    const r = addFix(s, fixAt(5000, 6), T0 + 6_000);
    expect(r.reason).toBe('jump');
    expect(r.state.consecutiveJumps).toBe(1);
  });

  it('dropped fixes (accuracy/stale/order/invalid) do not trigger the re-anchor; only a fix that passes R9.7 does', () => {
    let s = feed([fixAt(0, 0)]).state;
    for (let i = 1; i <= 5; i++) s = addFix(s, fixAt(5000, i), T0 + i * 1000).state;
    const dropped = addFix(s, fixAt(5000, 6, 99), T0 + 6_000);
    expect(dropped.reason).toBe('accuracy');
    expect(dropped.state.consecutiveJumps).toBe(5);
    expect(addFix(dropped.state, fixAt(5000, 7), T0 + 7_000).reason).toBe('reanchor');
  });
});

/* ------------------------------------------------------------------ R9.5 distance, R9.4 duration, payload */
describe('AC-9.8 payload, distance flooring (R9.5) and duration clamps (R9.4)', () => {
  it('flooredMeters / distanceKmFor floor and never round up', () => {
    expect(flooredMeters(5049.9)).toBe(5049);
    expect(distanceKmFor(5049.9)).toBe(5.049);
    expect(distanceKmFor(5049.9999999)).toBe(5.049);
    expect(distanceKmFor(1001.9999)).toBe(1.001);
    expect(distanceKmFor(99.999)).toBe(0.099);
    expect(distanceKmFor(100)).toBe(0.1);
    expect(distanceKmFor(0.4)).toBe(0);
    expect(distanceKmFor(-3)).toBe(0);
    expect(flooredMeters(-0.5)).toBe(0);
  });

  it('distance_km always has ≤ 3 decimals and floor(km·1000) never exceeds the true metres (0…50 km sweep)', () => {
    const rand = rng(7);
    for (let i = 0; i < 5000; i++) {
      const m = rand() * 50_000;
      const km = distanceKmFor(m);
      const dec = String(km).split('.')[1] ?? '';
      expect(dec.length).toBeLessThanOrEqual(3);
      expect(km * 1000).toBeLessThanOrEqual(m + 1e-6);
      expect(Math.round(km * 1000)).toBe(Math.floor(m));
    }
  });

  it('durationSecondsFor: ≥ 1, rounded, capped at 86 400', () => {
    expect(durationSecondsFor(0)).toBe(1);
    expect(durationSecondsFor(-5_000)).toBe(1);
    expect(durationSecondsFor(499)).toBe(1);
    expect(durationSecondsFor(1_499)).toBe(1);
    expect(durationSecondsFor(1_500)).toBe(2);
    expect(durationSecondsFor(420_000)).toBe(420);
    expect(durationSecondsFor(SPEC.maxDuration * 1000)).toBe(86_400);
    expect(durationSecondsFor(SPEC.maxDuration * 1000 + 499)).toBe(86_400);
    expect(durationSecondsFor(SPEC.maxDuration * 1000 + 60_000)).toBe(86_400);
    expect(durationSecondsFor(1e12)).toBe(86_400);
  });

  it('elapsedSecondsBetween floors and never goes negative', () => {
    expect(elapsedSecondsBetween(1000, 1999)).toBe(0);
    expect(elapsedSecondsBetween(1000, 2000)).toBe(1);
    expect(elapsedSecondsBetween(5000, 1000)).toBe(0);
  });

  it('toPayload: floored distance, integer duration clamped to 1 … 86 400, started_at = floored second with offset, no coordinates', () => {
    const startMs = new Date(2026, 11, 7, 7, 30, 15, 987).getTime();
    const p = toPayload({ totalM: 5049.9 }, startMs, 1800.4);
    expect(Object.keys(p).sort()).toEqual(['distance_km', 'duration_seconds', 'started_at']);
    expect(p.distance_km).toBe(5.049);
    expect(p.duration_seconds).toBe(1800);
    expect(p.started_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    expect(Date.parse(p.started_at)).toBe(Math.floor(startMs / 1000) * 1000);
    expect(toPayload({ totalM: 200 }, startMs, 0).duration_seconds).toBe(1);
    expect(toPayload({ totalM: 200 }, startMs, 0.4).duration_seconds).toBe(1);
    expect(toPayload({ totalM: 200 }, startMs, 1e9).duration_seconds).toBe(86_400);
    expect(JSON.stringify(p)).not.toMatch(/lat|lng|latitude|longitude|\[/);
  });

  it('startedAtFor floors to the second (999 ms never rounds up into the next second)', () => {
    const ms = new Date(2026, 0, 1, 23, 59, 59, 999).getTime();
    expect(Date.parse(startedAtFor(ms))).toBe(Math.floor(ms / 1000) * 1000);
    expect(startedAtFor(ms)).toMatch(/T23:59:59[+-]/);
  });

  it('a 1 km straight fixture (335 fixes, 3 m/s) floors to distance_km ≤ the true distance, within 0.5 %', () => {
    const fixes: GeoFix[] = [];
    for (let i = 0; i <= 333; i++) fixes.push(fixAt(i * 3, i, 4));
    const { state } = feed(fixes);
    const p = toPayload(state, T0, 333);
    expect(p.distance_km).toBeLessThanOrEqual(0.999);
    expect(Math.abs(p.distance_km - 0.999)).toBeLessThan(0.005);
  });
});

/* ------------------------------------------------------------------ R9.12 / R6.1 minimum, pace, quality */
describe('minimum run, pace and GPS quality (R9.12, R9.11)', () => {
  it('runs under 100 m are not sent: MIN_RUN_M = 100 = the server minimum (RUN_LIMITS 0.1 km); 99.999 m floors to 0.099 km', () => {
    expect(MIN_RUN_M).toBe(SPEC.minRunM);
    expect(RUN_LIMITS.distance_m.min).toBe(SPEC.minRunM);
    expect(flooredMeters(99.999) < MIN_RUN_M).toBe(true);
    expect(flooredMeters(100.0) < MIN_RUN_M).toBe(false);
    expect(distanceKmFor(99.999)).toBeLessThan(0.1);
  });

  it('pace: null under 100 m and for 0 s; otherwise round(s × 1000 / m)', () => {
    expect(paceSecondsPerKm(0, 60)).toBeNull();
    expect(paceSecondsPerKm(99, 60)).toBeNull();
    expect(paceSecondsPerKm(99.99, 60)).toBeNull();
    expect(paceSecondsPerKm(100, 0)).toBeNull();
    expect(paceSecondsPerKm(100, 30)).toBe(300);
    expect(paceSecondsPerKm(1200, 420)).toBe(350);
    expect(paceSecondsPerKm(5000, 1501)).toBe(300); // 300.2 → 300
  });

  it('quality bands: ≤ 10 good, ≤ 25 fair, > 25 weak, none without a fix or after > 10 s', () => {
    const now = 1_000_000;
    expect(gpsQualityFor(0, now, now)).toBe('good');
    expect(gpsQualityFor(10, now, now)).toBe('good');
    expect(gpsQualityFor(10.01, now, now)).toBe('fair');
    expect(gpsQualityFor(25, now, now)).toBe('fair');
    expect(gpsQualityFor(25.01, now, now)).toBe('weak');
    expect(gpsQualityFor(800, now, now)).toBe('weak');
    expect(gpsQualityFor(null, now, now)).toBe('none');
    expect(gpsQualityFor(5, null, now)).toBe('none');
    expect(gpsQualityFor(5, now - SPEC.noFixMs, now)).toBe('good'); // exactly 10 s: still a fix
    expect(gpsQualityFor(5, now - SPEC.noFixMs - 1, now)).toBe('none');
  });
});

describe('track array identity (map memoisation)', () => {
  it('track is a new array only when a point is appended', () => {
    const s = feed([fixAt(0, 0)]).state;
    expect(addFix(s, fixAt(1, 1), T0 + 1_000).state.track).toBe(s.track); // jitter
    expect(addFix(s, fixAt(500, 1), T0 + 1_000).state.track).toBe(s.track); // jump
    expect(addFix(s, fixAt(0, 1, 99), T0 + 1_000).state.track).toBe(s.track); // dropped
    const ok = addFix(s, fixAt(10, 2), T0 + 2_000);
    expect(ok.state.track).not.toBe(s.track);
    expect(ok.state.track).toHaveLength(2);
    expect(s.track).toHaveLength(1);
  });
});
