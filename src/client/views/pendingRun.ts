/**
 * R9.15: one unsent GPS run per user in localStorage, under `rr.liveRun.pending.v1.<userId>`.
 * Stored: `{ payload: { distance_km, duration_seconds, started_at }, idempotency_key, saved_at }`. NEVER
 * coordinates. Storage errors and corrupt / wrong-shape JSON read as "no pending run".
 */
import type { RunPayload } from '../components';

export const PENDING_RUN_PREFIX = 'rr.liveRun.pending.v1.';
const KEY_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface PendingRunEntry {
  payload: RunPayload;
  idempotency_key: string;
  /** ISO timestamp of when the entry was written. */
  saved_at: string;
}

export const pendingRunStorageKey = (userId: number | string) => `${PENDING_RUN_PREFIX}${userId}`;

function isEntry(v: unknown): v is PendingRunEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  const p = e.payload as Record<string, unknown> | null | undefined;
  return (
    !!p &&
    typeof p === 'object' &&
    typeof p.distance_km === 'number' &&
    Number.isFinite(p.distance_km) &&
    typeof p.duration_seconds === 'number' &&
    Number.isInteger(p.duration_seconds) &&
    typeof p.started_at === 'string' &&
    typeof e.idempotency_key === 'string' &&
    KEY_RE.test(e.idempotency_key) &&
    typeof e.saved_at === 'string'
  );
}

export function loadPendingRun(userId: number | string): PendingRunEntry | null {
  try {
    const raw = window.localStorage.getItem(pendingRunStorageKey(userId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isEntry(parsed)) return null;
    // Re-build from known fields only, so nothing unexpected is ever re-sent.
    const { distance_km, duration_seconds, started_at } = parsed.payload;
    return { payload: { distance_km, duration_seconds, started_at }, idempotency_key: parsed.idempotency_key, saved_at: parsed.saved_at };
  } catch {
    return null;
  }
}

/** Returns false when storage is unavailable (private mode, quota); the run is still sent. */
export function savePendingRun(userId: number | string, entry: PendingRunEntry): boolean {
  try {
    const { distance_km, duration_seconds, started_at } = entry.payload;
    const clean: PendingRunEntry = {
      payload: { distance_km, duration_seconds, started_at },
      idempotency_key: entry.idempotency_key,
      saved_at: entry.saved_at,
    };
    window.localStorage.setItem(pendingRunStorageKey(userId), JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function clearPendingRun(userId: number | string): void {
  try {
    window.localStorage.removeItem(pendingRunStorageKey(userId));
  } catch {
    /* ignore */
  }
}
