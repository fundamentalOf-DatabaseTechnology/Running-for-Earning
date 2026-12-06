/**
 * Minimal API client. Every request uses `credentials: 'include'` (handoff §0) so the httpOnly
 * rr_session cookie is sent; the client never reads or stores the token.
 *
 * Errors are thrown as ApiFailure with the server envelope `{ code, error, fields, ... }` as `body`.
 * A rejected fetch / timeout becomes the client-only code NETWORK_ERROR (status 0).
 * Every failure creates a NEW body object, so components keyed on error identity (e.g. the 423
 * lockout countdown) restart on each response.
 */
import type { ApiError } from './components';

/** Production API on Render. Used when the build sets no API base variable. */
const PRODUCTION_API = 'https://running-for-earning.onrender.com';
// MODE, not DEV: `vite build` always has MODE 'production' (or 'mobile'), but DEV turns true whenever
// NODE_ENV=development is in the environment or .env, which would ship localhost:4000 in a release bundle.
const DEFAULT_BASE = import.meta.env.MODE === 'development' ? 'http://localhost:4000' : PRODUCTION_API;

/**
 * API origin, read at build time (Vite inlines import.meta.env.VITE_* when it bundles).
 * - VITE_API_BASE: the original name. An explicit empty value means same origin (the Docker/nginx
 *   build sets `VITE_API_BASE=` and proxies /api itself), so `??` keeps the empty string.
 * - VITE_API_URL: also accepted (the name used in the Render dashboard). Empty is treated as unset.
 * - Otherwise: localhost:4000 in dev, the Render API in production builds.
 * A trailing slash is dropped so `API_BASE + '/api/...'` never produces `//api`.
 */
const envBase = import.meta.env.VITE_API_BASE as string | undefined;
const envUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
export const API_BASE: string = (envBase ?? (envUrl || DEFAULT_BASE)).replace(/\/+$/, '');

export type ApiErrorBody = ApiError<string> & Record<string, unknown>;

export class ApiFailure extends Error {
  constructor(
    public readonly status: number,
    public readonly body: ApiErrorBody,
  ) {
    super(body.error ?? body.code);
    this.name = 'ApiFailure';
  }
  get code(): string {
    return this.body.code;
  }
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  /** Abort after this many ms and report NETWORK_ERROR. */
  timeoutMs?: number;
  /**
   * When true, a 401 does NOT trigger the global "session expired" handler. Used for the boot-time
   * /auth/me probe, login (401 INVALID_CREDENTIALS) and logout.
   */
  authOptional?: boolean;
}

export interface ApiResponse<T> {
  status: number;
  data: T;
  headers: Headers;
}

let sessionExpiredHandler: (() => void) | null = null;
/** App registers this once: any 401 UNAUTHENTICATED from a guarded call shows the session-expired notice. */
export function setSessionExpiredHandler(fn: (() => void) | null): void {
  sessionExpiredHandler = fn;
}

export async function api<T>(path: string, opts: ApiOptions = {}): Promise<ApiResponse<T>> {
  const controller = new AbortController();
  const timer = opts.timeoutMs ? setTimeout(() => controller.abort(), opts.timeoutMs) : null;
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method: opts.method ?? 'GET',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...opts.headers,
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new ApiFailure(0, { code: 'NETWORK_ERROR' });
  } finally {
    if (timer) clearTimeout(timer);
  }

  let parsed: unknown = null;
  if (res.status !== 204) {
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const body: ApiErrorBody =
      parsed && typeof parsed === 'object' && typeof (parsed as ApiErrorBody).code === 'string'
        ? { ...(parsed as ApiErrorBody) }
        : { code: 'INTERNAL_ERROR', error: 'Unexpected server response.' };
    if (res.status === 401 && body.code === 'UNAUTHENTICATED' && !opts.authOptional) {
      sessionExpiredHandler?.();
    }
    throw new ApiFailure(res.status, body);
  }
  return { status: res.status, data: parsed as T, headers: res.headers };
}

/** Normalizes anything thrown by `api()` into a fresh error envelope for component `error` props. */
export function toApiError<E extends ApiError<string> = ApiErrorBody>(err: unknown): E {
  if (err instanceof ApiFailure) return { ...err.body } as unknown as E;
  return { code: 'INTERNAL_ERROR', error: 'Something went wrong.' } as E;
}
