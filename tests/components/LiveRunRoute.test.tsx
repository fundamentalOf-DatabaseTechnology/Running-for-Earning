// @vitest-environment jsdom
/**
 * Sprint 5 Dev (D12.8): the live GPS run sends a simplified `route_data` with its POST, keeps it in memory only,
 * falls back to a route-less re-send (same key) when the server rejects only the route (R12.7), and drives
 * `LiveRunScreen.routeSaved` (R12.13). Real `useLiveRun` + `runSubmit` + `api()`; `fetch` and the GeoSource are
 * faked; the Leaflet map is stubbed. Also: `LogRunContainer`-style `submitRun` without a route keeps the S2 body.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setGeoSource, type GeoSource } from '../../src/client/geo';
import type { GeoFix } from '../../src/client/liveRunTrack';
import { LIVE_RUN_COPY } from '../../src/client/components/LiveRun/LiveRunScreen';
import LiveRunContainer from '../../src/client/views/LiveRunContainer';
import { pendingRunStorageKey, savePendingRun } from '../../src/client/views/pendingRun';
import { isRouteOnlyRejection, submitRun } from '../../src/client/views/runSubmit';
import { ApiFailure } from '../../src/client/api';
import type { RunLogResult } from '../../src/client/components/types';

vi.mock('../../src/client/components/LiveRun/LiveRunMap', () => ({
  default: () => <div data-testid="map-stub" />,
  LiveRunMap: () => <div data-testid="map-stub" />,
}));

/** Node >= 25 shadows jsdom's Storage (QA note O-3): in-memory Storage shim. */
class MemoryStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  clear() {
    this.m.clear();
  }
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
}
const memoryStorage = new MemoryStorage();
Object.defineProperty(window, 'localStorage', { value: memoryStorage, configurable: true });
Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true });

const USER_ID = 42;
const PENDING_KEY = pendingRunStorageKey(USER_ID);
const S2_KEYS = ['distance_km', 'duration_seconds', 'idempotency_key', 'started_at'];

/* ------------------------------------------------------------------ fetch fake */
type Reply = { status: number; body?: unknown } | 'network';
let replies: Reply[];
let calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }>;

function fakeFetch(url: string, init: RequestInit) {
  calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
  const r = replies.shift() ?? 'network';
  if (r === 'network') return Promise.reject(new TypeError('Failed to fetch'));
  return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body ?? null, headers: new Headers() });
}

function okResult(): RunLogResult {
  return {
    run: { id: 7, distance_km: 0.2, duration_seconds: 60, started_at: new Date().toISOString(), points_awarded: 4, ledger_id: 9, created_at: new Date().toISOString() },
    balance: 504,
    replayed: false,
  };
}
const OK: Reply = { status: 201, body: okResult() };
const ROUTE_400: Reply = { status: 400, body: { code: 'VALIDATION_ERROR', error: 'Invalid input.', fields: { route_data: 'Route can have at most 2000 points.' } } };
const TOO_LARGE: Reply = { status: 413, body: { code: 'PAYLOAD_TOO_LARGE', error: 'Request body too large.' } };

/* ------------------------------------------------------------------ geo fake */
let onFix: ((f: GeoFix) => void) | null;
function installFakeGeo() {
  onFix = null;
  const geo: GeoSource = {
    platform: () => 'android',
    supported: () => true,
    check: async () => 'granted',
    request: async () => 'granted',
    watch: async (fix) => {
      onFix = fix;
      return async () => undefined;
    },
  };
  setGeoSource(geo);
}

let fixT = 0;
function sendFix(northM: number, eastM = 0) {
  fixT += 10_000;
  const lat = 52 + northM / 111_195.08;
  const lng = 13 + eastM / (111_195.08 * Math.cos((52 * Math.PI) / 180));
  return act(async () => onFix!({ lat, lng, accuracy: 5, timestamp: Date.now() + fixT }));
}

async function toRunning() {
  fixT = 0;
  await waitFor(() => expect(onFix).not.toBeNull());
  await sendFix(0);
  fireEvent.click(await screen.findByRole('button', { name: 'Start run' }));
  await screen.findByRole('button', { name: 'Finish run' });
}

/** Anchor, then an L-shaped 200 m route (the corner survives simplification → 3 points). */
async function runL() {
  await sendFix(0);
  await sendFix(100);
  await sendFix(100, 100);
}

async function finish() {
  fireEvent.click(screen.getByRole('button', { name: 'Finish run' }));
  expect(screen.getByText(LIVE_RUN_COPY.finishRouteNote)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
}

function renderLive() {
  const onLogged = vi.fn();
  render(<LiveRunContainer userId={USER_ID} onLogged={onLogged} onExit={() => undefined} onOpenManualLog={() => undefined} />);
  return { onLogged };
}

/** No localStorage value may contain coordinates (AC-12.18, R12.10). */
function expectStorageCoordinateFree() {
  for (let i = 0; i < memoryStorage.length; i++) {
    const v = memoryStorage.getItem(memoryStorage.key(i)!) ?? '';
    expect(v).not.toMatch(/"lat"|"lng"|route_data/);
  }
}

beforeEach(() => {
  replies = [];
  calls = [];
  installFakeGeo();
  memoryStorage.clear();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 30)); // let the deferred history.back() of the live run settle
  setGeoSource(null);
  vi.unstubAllGlobals();
  memoryStorage.clear();
});

describe('D12.8 live run sends route_data', () => {
  it('happy path: one POST with the S2 keys + route_data (simplified, ordered, 6 decimals); routeSaved line shown; storage coordinate-free', async () => {
    replies = [OK];
    const { onLogged } = renderLive();
    await toRunning();
    await runL();
    await finish();
    await screen.findByText(LIVE_RUN_COPY.routeSaved);
    expect(onLogged).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    const body = calls[0].body;
    expect(Object.keys(body).sort()).toEqual([...S2_KEYS, 'route_data'].sort());
    expect(calls[0].headers['Idempotency-Key']).toBe(body.idempotency_key);
    const route = body.route_data as Array<{ lat: number; lng: number; ts: number }>;
    expect(route).toHaveLength(3);
    for (const p of route) {
      expect(Object.keys(p).sort()).toEqual(['lat', 'lng', 'ts']);
      expect(Math.round(p.lat * 1e6) / 1e6).toBe(p.lat);
      expect(Math.round(p.lng * 1e6) / 1e6).toBe(p.lng);
      expect(Number.isInteger(p.ts)).toBe(true);
    }
    expect(route[0].ts).toBeLessThan(route[1].ts);
    expect(route[1].ts).toBeLessThan(route[2].ts);
    expectStorageCoordinateFree();
    expect(memoryStorage.getItem(PENDING_KEY)).toBeNull(); // cleared on success
  });

  it('pending entry written before the POST holds only the 3 S2 payload fields + key (never the route)', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined))); // stays "submitting"
    renderLive();
    await toRunning();
    await runL();
    await finish();
    await screen.findAllByText('Saving your run…');
    const stored = JSON.parse(memoryStorage.getItem(PENDING_KEY)!);
    expect(Object.keys(stored).sort()).toEqual(['idempotency_key', 'payload', 'saved_at']);
    expect(Object.keys(stored.payload).sort()).toEqual(['distance_km', 'duration_seconds', 'started_at']);
    expectStorageCoordinateFree();
  });

  it('network retries (NETWORK_ERROR ×2 then 201) send identical bodies including the identical route', async () => {
    replies = ['network', 'network', OK];
    renderLive();
    await toRunning();
    await runL();
    await finish();
    await screen.findByText(LIVE_RUN_COPY.routeSaved, undefined, { timeout: 5000 });
    expect(calls).toHaveLength(3);
    expect(calls[1].body).toEqual(calls[0].body);
    expect(calls[2].body).toEqual(calls[0].body);
    expect(calls[0].body.route_data).toBeDefined();
  });

  it('a straight 2-point track sends 2 points; a route with < 2 points omits the route_data key', async () => {
    replies = [OK];
    renderLive();
    await toRunning();
    await sendFix(0);
    await sendFix(110);
    await finish();
    await screen.findByText(/PTS credited/);
    expect((calls[0].body.route_data as unknown[]).length).toBe(2);
    // A live run that reaches 0.1 km always has >= 2 route points, so the < 2 case is checked at the submit layer.
    calls = [];
    replies = [OK, OK];
    const payload = { distance_km: 1, duration_seconds: 600, started_at: '2026-12-01T07:00:00+00:00' };
    await submitRun(payload, 'k-1', {}, [{ lat: 1, lng: 1, ts: 1 }]);
    await submitRun(payload, 'k-2', {}, null);
    expect(Object.keys(calls[0].body).sort()).toEqual(S2_KEYS);
    expect(Object.keys(calls[1].body).sort()).toEqual(S2_KEYS);
  });
});

describe('R12.7 route fallback', () => {
  it('400 with fields = { route_data } → one re-send, same key, same S2 fields, no route_data → success WITHOUT the "Route saved" line', async () => {
    replies = [ROUTE_400, OK];
    const { onLogged } = renderLive();
    await toRunning();
    await runL();
    await finish();
    await screen.findByText(/PTS credited/);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
    expect(onLogged).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    expect(calls[0].body.route_data).toBeDefined();
    expect(Object.keys(calls[1].body).sort()).toEqual(S2_KEYS);
    expect(calls[1].headers['Idempotency-Key']).toBe(calls[0].headers['Idempotency-Key']);
    expect(calls[1].body.idempotency_key).toBe(calls[0].body.idempotency_key);
    const { route_data: _r, ...s2 } = calls[0].body;
    expect(calls[1].body).toEqual(s2);
  });

  it('413 PAYLOAD_TOO_LARGE → same fallback', async () => {
    replies = [TOO_LARGE, OK];
    renderLive();
    await toRunning();
    await runL();
    await finish();
    await screen.findByText(/PTS credited/);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
    expect(calls).toHaveLength(2);
    expect(calls[1].body.route_data).toBeUndefined();
    expect(calls[1].headers['Idempotency-Key']).toBe(calls[0].headers['Idempotency-Key']);
  });

  it('400 with fields.distance_km (even together with route_data) → terminal, no second POST, pending entry removed', async () => {
    replies = [{ status: 400, body: { code: 'VALIDATION_ERROR', error: 'Invalid input.', fields: { distance_km: 'x', route_data: 'y' } } }];
    renderLive();
    await toRunning();
    await runL();
    await finish();
    await waitFor(() => expect(memoryStorage.getItem(PENDING_KEY)).toBeNull());
    await new Promise((r) => setTimeout(r, 50)); // a fallback re-send would have happened by now
    expect(calls).toHaveLength(1);
    expect(screen.queryByText(/PTS credited/)).not.toBeInTheDocument();
  });

  it('fallback re-send fails (500) → error; Try again uses the same key and no route (the server rejected it)', async () => {
    replies = [ROUTE_400, { status: 500, body: { code: 'ROLLED_BACK', error: 'x' } }, OK];
    renderLive();
    await toRunning();
    await runL();
    await finish();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText(/PTS credited/);
    expect(calls).toHaveLength(3);
    expect(calls[2].body.route_data).toBeUndefined();
    expect(new Set(calls.map((c) => c.headers['Idempotency-Key'])).size).toBe(1);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
  });

  it('isRouteOnlyRejection: only 413 or 400 VALIDATION_ERROR with exactly fields.route_data', () => {
    const f = (status: number, body: Record<string, unknown>) => new ApiFailure(status, { code: 'VALIDATION_ERROR', error: 'x', ...body });
    expect(isRouteOnlyRejection(f(400, { fields: { route_data: 'bad' } }))).toBe(true);
    expect(isRouteOnlyRejection(new ApiFailure(413, { code: 'PAYLOAD_TOO_LARGE' }))).toBe(true);
    expect(isRouteOnlyRejection(new ApiFailure(413, { code: 'INTERNAL_ERROR' }))).toBe(true); // proxy HTML 413
    expect(isRouteOnlyRejection(f(400, { fields: { route_data: 'a', started_at: 'b' } }))).toBe(false);
    expect(isRouteOnlyRejection(f(400, { fields: {} }))).toBe(false);
    expect(isRouteOnlyRejection(f(400, {}))).toBe(false);
    expect(isRouteOnlyRejection(new ApiFailure(422, { code: 'SPEED_LIMIT_EXCEEDED' }))).toBe(false);
    expect(isRouteOnlyRejection(new ApiFailure(0, { code: 'NETWORK_ERROR' }))).toBe(false);
  });
});

describe('Save now (S5-A-2)', () => {
  it('a stored pending run is sent with exactly the four S2 keys and the stored key; routeSaved stays false', async () => {
    savePendingRun(USER_ID, {
      payload: { distance_km: 1.5, duration_seconds: 600, started_at: '2026-12-08T07:00:00+00:00' },
      idempotency_key: 'pending-key-1',
      saved_at: new Date().toISOString(),
    });
    replies = [OK];
    renderLive();
    await waitFor(() => expect(onFix).not.toBeNull()); // the screen re-renders from "checking" to "acquiring" first
    fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
    await screen.findByText(/PTS credited/);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0].body).sort()).toEqual(S2_KEYS);
    expect(calls[0].headers['Idempotency-Key']).toBe('pending-key-1');
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
  });
});

/* ================================================================== QA additions (Sprint 5, 2026-12-09) */

describe('QA: R12.7 fallback edge cases and routeSaved (AC-12.18 / AC-12.19, Dev deviation 2)', () => {
  const NET = 'network' as const;
  const keysOf = () => calls.map((c) => c.headers['Idempotency-Key']);
  const hasRoute = () => calls.map((c) => 'route_data' in c.body);

  async function finishedRun() {
    const r = renderLive();
    await toRunning();
    await runL();
    await finish();
    return r;
  }

  it('route-only 400 → the re-send hits NETWORK_ERROR once → retried with the same key, still no route → success, no "Route saved"', async () => {
    replies = [ROUTE_400, NET, OK];
    const { onLogged } = await finishedRun();
    await screen.findByText(/PTS credited/, undefined, { timeout: 5000 });
    expect(hasRoute()).toEqual([true, false, false]);
    expect(new Set(keysOf()).size).toBe(1);
    expect(calls[2].body).toEqual(calls[1].body);
    expect(onLogged).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
    expectStorageCoordinateFree();
  });

  it('route-only 400 → re-send NETWORK_ERROR ×3 → error with Try again (pending kept) → Try again: same key, no route → success, no "Route saved"', async () => {
    replies = [ROUTE_400, NET, NET, NET, OK];
    await finishedRun();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }, { timeout: 6000 }));
    await screen.findByText(/PTS credited/, undefined, { timeout: 5000 });
    expect(hasRoute()).toEqual([true, false, false, false, false]);
    expect(new Set(keysOf()).size).toBe(1);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
    expect(memoryStorage.getItem(PENDING_KEY)).toBeNull();
    expectStorageCoordinateFree();
  }, 20_000);

  it('NETWORK_ERROR first, then a route-only 400 on the network retry → fallback still happens once: [route, route, no route]', async () => {
    replies = [NET, ROUTE_400, OK];
    await finishedRun();
    await screen.findByText(/PTS credited/, undefined, { timeout: 5000 });
    expect(hasRoute()).toEqual([true, true, false]);
    expect(calls[1].body).toEqual(calls[0].body);
    expect(new Set(keysOf()).size).toBe(1);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
  });

  it('413 → re-send 500 → Try again goes without the route, same key (deviation 2 for 413 too)', async () => {
    replies = [TOO_LARGE, { status: 500, body: { code: 'ROLLED_BACK', error: 'x' } }, OK];
    await finishedRun();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText(/PTS credited/);
    expect(hasRoute()).toEqual([true, false, false]);
    expect(new Set(keysOf()).size).toBe(1);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
  });

  it('route-only 400 → re-send 409 RUN_ALREADY_LOGGED → terminal: exactly 2 POSTs, no Try again, pending cleared', async () => {
    replies = [ROUTE_400, { status: 409, body: { code: 'RUN_ALREADY_LOGGED', error: 'dup' } }];
    await finishedRun();
    await waitFor(() => expect(memoryStorage.getItem(PENDING_KEY)).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.queryByText(/PTS credited/)).not.toBeInTheDocument();
  });

  it.each([
    ['400 fields.started_at only', { status: 400, body: { code: 'VALIDATION_ERROR', error: 'x', fields: { started_at: 'bad' } } }],
    ['400 VALIDATION_ERROR without fields', { status: 400, body: { code: 'VALIDATION_ERROR', error: 'x' } }],
    ['400 MALFORMED_JSON', { status: 400, body: { code: 'MALFORMED_JSON', error: 'x' } }],
    ['422 SPEED_LIMIT_EXCEEDED', { status: 422, body: { code: 'SPEED_LIMIT_EXCEEDED', error: 'x', speed_kmh: 30, max_speed_kmh: 25 } }],
    ['422 IDEMPOTENCY_KEY_MISMATCH', { status: 422, body: { code: 'IDEMPOTENCY_KEY_MISMATCH', error: 'x' } }],
  ] as Array<[string, Reply]>)('%s on a route-carrying POST → terminal, exactly 1 POST (no route-less re-send)', async (_name, reply) => {
    replies = [reply, OK];
    await finishedRun();
    await waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 150)); // a route-less re-send would have happened by now
    expect(calls).toHaveLength(1);
    expect(screen.queryByText(/PTS credited/)).not.toBeInTheDocument();
  });

  it('NETWORK_ERROR ×3 (route kept in memory) → Try again re-sends the identical body WITH the route → "Route saved" shown', async () => {
    replies = [NET, NET, NET, OK];
    await finishedRun();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }, { timeout: 6000 }));
    await screen.findByText(LIVE_RUN_COPY.routeSaved, undefined, { timeout: 5000 });
    expect(calls).toHaveLength(4);
    for (const c of calls) expect(c.body).toEqual(calls[0].body);
    expect(calls[0].body.route_data).toBeDefined();
    expectStorageCoordinateFree();
  }, 20_000);

  it('a 200 replay of a route-carrying POST counts as success with "Route saved" (201 and 200 are the same success)', async () => {
    replies = [{ status: 200, body: { ...okResult(), replayed: true } }];
    await finishedRun();
    await screen.findByText(LIVE_RUN_COPY.routeSaved);
    expect(calls).toHaveLength(1);
  });

  it('after a fallback run, "Start another run" gets a new key and sends its own route again; "Route saved" follows the new run', async () => {
    replies = [ROUTE_400, OK];
    await finishedRun();
    await screen.findByText(/PTS credited/);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
    const firstKey = calls[0].headers['Idempotency-Key'];
    fireEvent.click(screen.getByRole('button', { name: 'Start another run' }));
    replies = [OK];
    await screen.findByRole('button', { name: 'Start run' });
    await sendFix(0);
    fireEvent.click(screen.getByRole('button', { name: 'Start run' }));
    await screen.findByRole('button', { name: 'Finish run' });
    await runL();
    await finish();
    await screen.findByText(LIVE_RUN_COPY.routeSaved);
    expect(calls).toHaveLength(3);
    expect(calls[2].body.route_data).toBeDefined();
    expect(calls[2].headers['Idempotency-Key']).not.toBe(firstKey);
  });
});
