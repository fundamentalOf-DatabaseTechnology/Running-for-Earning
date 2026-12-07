/**
 * Idempotent POST with the Sprint 2 retry policy (D9.5), shared by `LogRunContainer`, the live GPS run
 * (`useLiveRun`) and the staff voucher scanner: up to 3 attempts on NETWORK_ERROR only, back-off
 * 800 ms × (attempt − 1), 15 s timeout per request, and the SAME key on every attempt.
 */
import type { RunLogResult, RunPayload } from '../components';
import { api, ApiFailure, type ApiResponse } from '../api';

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
 * POST /api/runs (Sprint 2 contract, unchanged): body `{ distance_km, duration_seconds, started_at,
 * idempotency_key }` + the `Idempotency-Key` header. 201 and 200 replay both resolve the result.
 */
export async function submitRun(payload: RunPayload, key: string, opts: SubmitOptions = {}): Promise<RunLogResult | null> {
  const res = await postIdempotent<RunLogResult>('/api/runs', { ...payload, idempotency_key: key }, key, opts);
  return res ? res.data : null;
}

/** Codes after which a run key must not be reused (the next submit gets a fresh key). */
export const DROP_KEY_CODES: ReadonlySet<string> = new Set(['IDEMPOTENCY_KEY_MISMATCH', 'IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_KEY_INVALID']);
