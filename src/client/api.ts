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

const DEFAULT_BASE = import.meta.env.DEV ? 'http://localhost:4000' : '';
export const API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? DEFAULT_BASE;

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
