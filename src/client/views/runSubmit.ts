/**
 * Idempotent POST with the Sprint 2 retry policy (D9.5), shared by `LogRunContainer`, the live GPS run
 * (`useLiveRun`) and the staff voucher scanner: up to 3 attempts on NETWORK_ERROR only, back-off
 * 800 ms × (attempt − 1), 15 s timeout per request, and the SAME key on every attempt.
 */
import type { RunLogResult, RunPayload } from '../components';
import { api, ApiFailure, type ApiResponse } from '../api';
import type { RoutePoint } from '../liveRunTrack';

export const MAX_ATTEMPTS = 3;
export const REQUEST_TIMEOUT_MS = 15_000;
export const RETRY_BACKOFF_MS = 800;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SubmitOptions {
  /** Called before attempt 2 and 3 (show "retrying, attempt n of 3"). */
  onRetry?: (attempt: number) => void;
  /** Return false when the caller was reset/unmounted: the loop stops and resolves `null`. */
  isCurrent?: () => boolean;
}

/**
 * Sends `body` with `Idempotency-Key: key`, retrying network failures with the same key.
 * Resolves the response, or `null` if `isCurrent()` turned false. Throws the last `ApiFailure` otherwise.
 */
export async function postIdempotent<T>(path: string, body: unknown, key: string, opts: SubmitOptions = {}): Promise<ApiResponse<T> | null> {
  const isCurrent = opts.isCurrent ?? (() => true);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      opts.onRetry?.(attempt);
      await sleep(RETRY_BACKOFF_MS * (attempt - 1));
      if (!isCurrent()) return null;
    }
    try {
      const res = await api<T>(path, {
        method: 'POST',
        body,
        headers: { 'Idempotency-Key': key },
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      if (!isCurrent()) return null;
      return res;
    } catch (err) {
      if (!isCurrent()) return null;
      const isNetwork = err instanceof ApiFailure && err.code === 'NETWORK_ERROR';
      if (isNetwork && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }
  return null; // unreachable
}

/**
 * POST /api/runs (Sprint 2 contract): body `{ distance_km, duration_seconds, started_at, idempotency_key }` + the
 * `Idempotency-Key` header. 201 and 200 replay both resolve the result. Sprint 5 (D12.8): an optional `routeData`
 * adds `route_data` to the body (live GPS runs only); without it the body is exactly the four S2 keys.
 */
export async function submitRun(
  payload: RunPayload,
  key: string,
  opts: SubmitOptions = {},
  routeData: RoutePoint[] | null = null,
): Promise<RunLogResult | null> {
  const outcome = await submitRunWithRoute(payload, key, routeData, opts);
  return outcome ? outcome.result : null;
}

export interface RunSubmitOutcome {
  result: RunLogResult;
  /** True only when the request that succeeded carried `route_data` (R12.13 "Route saved" line). */
  routeSaved: boolean;
}

export interface RouteSubmitOptions extends SubmitOptions {
  /** Called when the server rejected the route (R12.7) and the run is re-sent without it. */
  onRouteRejected?: () => void;
}

/**
 * R12.7: true when a POST that carried `route_data` was rejected because of the route only: 413
 * PAYLOAD_TOO_LARGE, or 400 VALIDATION_ERROR whose `fields` has exactly the one key `route_data`.
 */
export function isRouteOnlyRejection(err: unknown): boolean {
  if (!(err instanceof ApiFailure)) return false;
  if (err.status === 413) return true;
  if (err.status !== 400 || err.code !== 'VALIDATION_ERROR') return false;
  const fields = err.body.fields;
  if (!fields || typeof fields !== 'object') return false;
  const keys = Object.keys(fields);
  return keys.length === 1 && keys[0] === 'route_data';
}

/**
 * Live-run save (D12.8). Sends the run with `route_data` when `routeData` has ≥ 2 points; if the server rejects
 * only the route (R12.7), re-sends ONCE with the same key and the same S2 fields and no `route_data` (legal: the
 * rejected request persisted nothing and did not consume the key). Every other outcome is handled exactly as
 * `submitRun` (network retries with the same key; any other failure throws).
 */
export async function submitRunWithRoute(
  payload: RunPayload,
  key: string,
  routeData: RoutePoint[] | null,
  opts: RouteSubmitOptions = {},
): Promise<RunSubmitOutcome | null> {
  const base = { ...payload, idempotency_key: key };
  const withRoute = routeData != null && routeData.length >= 2;
  if (!withRoute) {
    const res = await postIdempotent<RunLogResult>('/api/runs', base, key, opts);
    return res ? { result: res.data, routeSaved: false } : null;
  }
  try {
    const res = await postIdempotent<RunLogResult>('/api/runs', { ...base, route_data: routeData }, key, opts);
    return res ? { result: res.data, routeSaved: true } : null;
  } catch (err) {
    const isCurrent = opts.isCurrent ?? (() => true);
    if (!isRouteOnlyRejection(err) || !isCurrent()) throw err;
    opts.onRouteRejected?.();
    const res = await postIdempotent<RunLogResult>('/api/runs', base, key, opts);
    return res ? { result: res.data, routeSaved: false } : null;
  }
}

/** Codes after which a run key must not be reused (the next submit gets a fresh key). */
export const DROP_KEY_CODES: ReadonlySet<string> = new Set(['IDEMPOTENCY_KEY_MISMATCH', 'IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_KEY_INVALID']);
