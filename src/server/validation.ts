/**
 * Server-side validators (handoff R1.1, R1.2, R2.3, R2.4, R3.8, R4.4, R4.5, A-3).
 * The client has mirrors in src/client/components/shared/validation.ts; the server is authoritative.
 */
import type { FieldErrors } from './errors.js';

export const LIMITS = {
  email_max: 254,
  password_min: 8,
  password_max: 128,
  display_name_max: 50,
  weight_kg: { min: 20, max: 300 },
  height_cm: { min: 50, max: 272 },
  weekly_goal_km: { min: 1, max: 200 },
  dob_min: '1900-01-01',
} as const;

export const GENDERS = ['female', 'male', 'non_binary', 'prefer_not_to_say'] as const;
export type Gender = (typeof GENDERS)[number];

export const MAX_INT4 = 2_147_483_647;

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Request body as an object; anything else (undefined, array, scalar) becomes {}. */
export function bodyOf(body: unknown): Record<string, unknown> {
  return isPlainObject(body) ? body : {};
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** R1.2: trim + lowercase. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function emailError(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return 'Email is required.';
  const v = raw.trim();
  if (v.length > LIMITS.email_max) return `Email must be ${LIMITS.email_max} characters or fewer.`;
  if (!EMAIL_RE.test(v)) return 'Invalid email.';
  return undefined;
}

/** R1.1 (length measured in UTF-16 code units, matching the client validator). */
export function passwordPolicyError(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw === '') return 'Password is required.';
  if (raw.length > LIMITS.password_max) return `Password must be ${LIMITS.password_max} characters or fewer.`;
  if (raw.length < LIMITS.password_min || !/[A-Z]/.test(raw) || !/[0-9]/.test(raw)) {
    return 'Password must have at least 8 characters, 1 uppercase letter and 1 number.';
  }
  return undefined;
}

export function displayNameError(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return 'Display name is required.';
  if (raw.trim().length > LIMITS.display_name_max) return `Display name must be ${LIMITS.display_name_max} characters or fewer.`;
  return undefined;
}

function isRealIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** R2.4: valid YYYY-MM-DD, >= 1900-01-01, strictly before the server's CURRENT_DATE (A-10). */
export function dateOfBirthError(raw: unknown, today: string): string | undefined {
  if (typeof raw !== 'string' || raw === '') return 'Date of birth is required.';
  if (!isRealIsoDate(raw)) return 'Date of birth must be a valid date (YYYY-MM-DD).';
  if (raw < LIMITS.dob_min) return 'Date of birth must be on or after 1900-01-01.';
  if (raw >= today) return 'Date of birth must be in the past.';
  return undefined;
}

/** Strict JSON number in range; the value is checked after NUMERIC(5,1) rounding so the DB CHECK can never fire. */
export function numberFieldError(raw: unknown, label: string, range: { min: number; max: number }): string | undefined {
  if (raw === undefined || raw === null || raw === '') return `${label} is required.`;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return `${label} must be a number.`;
  const rounded = Math.round(raw * 10) / 10;
  if (rounded < range.min || rounded > range.max) return `${label} must be between ${range.min} and ${range.max}.`;
  return undefined;
}

export function genderError(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined; // optional; defaults to prefer_not_to_say
  if (typeof raw !== 'string' || !(GENDERS as readonly string[]).includes(raw)) return 'Gender must be one of: ' + GENDERS.join(', ') + '.';
  return undefined;
}

/** Positive INT4 from a route param ("abc", "0", "-1", "99999999999" are rejected before SQL). */
export function parseIdParam(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[0-9]{1,10}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= MAX_INT4 ? n : null;
}

/** Positive INT4 JSON number. */
export function isPositiveInt4(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_INT4;
}

export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** R11.1 (Sprint 4 E11): the redemptions_voucher_code_fmt CHECK; the QR payload is exactly voucher_code (R5.9). */
export const VOUCHER_CODE_RE = /^RUN-[A-Z0-9]{3}-[0-9]{4}$/;
export const VOUCHER_CODE_MAX_RAW = 64;
export const VOUCHER_CODE_FIELD_ERROR = 'Enter a code like RUN-ABC-1234.';

/** R11.1: trim + upper-case; null if missing, non-string, longer than 64 characters or not RUN-XXX-9999. */
export function normaliseVoucherCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > VOUCHER_CODE_MAX_RAW) return null;
  const code = raw.trim().toUpperCase();
  return VOUCHER_CODE_RE.test(code) ? code : null;
}

export const ADDRESS_LIMITS = { name: 100, street: 200, city: 100, postal_code: 20, country: 56 } as const;
export type AddressField = keyof typeof ADDRESS_LIMITS;
export type ShippingAddress = Record<AddressField, string>;

/** R4.5: five trimmed, non-empty fields within their max lengths. Keys use `address.<field>`. */
export function validateAddress(raw: unknown): { address: ShippingAddress | null; fields: FieldErrors } {
  const fields: FieldErrors = {};
  const src = isPlainObject(raw) ? raw : {};
  const out = {} as ShippingAddress;
  for (const key of Object.keys(ADDRESS_LIMITS) as AddressField[]) {
    const v = src[key];
    if (typeof v !== 'string' || v.trim() === '') {
      fields[`address.${key}`] = 'Required';
      continue;
    }
    const t = v.trim();
    if (t.length > ADDRESS_LIMITS[key]) {
      fields[`address.${key}`] = `Must be ${ADDRESS_LIMITS[key]} characters or fewer`;
      continue;
    }
    out[key] = t;
  }
  return Object.keys(fields).length ? { address: null, fields } : { address: out, fields };
}

/* ------------------------------------------------------------------ E6 runs (R6.1, R6.2) */

export const RUN_LIMITS = {
  distance_m: { min: 100, max: 250_000 }, // 0.1 km .. 250 km
  duration_seconds: { min: 1, max: 86_400 },
  max_speed_kmh: 25,
} as const;

export interface RunInput {
  /** Integer metres: Math.round(distance_km * 1000) (R6.2). */
  distance_m: number;
  duration_seconds: number;
  /** Normalized ISO-8601 UTC string of the start instant (safe to pass as $n::timestamptz). */
  started_at: string;
  /** The start instant in epoch milliseconds (for idempotent payload comparison). */
  started_at_ms: number;
}

/** R6.1/R6.2: strict JSON number, at most 3 decimals, 0.1..250 km. Returns integer metres or an error. */
export function parseDistanceKm(raw: unknown): { value: number } | { error: string } {
  if (raw === undefined || raw === null) return { error: 'Distance is required.' };
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return { error: 'Distance must be a number (km).' };
  const scaled = raw * 1000;
  const metres = Math.round(scaled);
  if (Math.abs(scaled - metres) >= 1e-9) return { error: 'Distance can have at most 3 decimal places.' };
  if (metres < RUN_LIMITS.distance_m.min || metres > RUN_LIMITS.distance_m.max) {
    return { error: 'Distance must be between 0.1 and 250 km.' };
  }
  return { value: metres };
}

/** R6.1: strict JSON integer, 1..86400 seconds. */
export function durationSecondsError(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return 'Duration is required.';
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 'Duration must be a whole number of seconds.';
  if (!Number.isInteger(raw)) return 'Duration must be a whole number of seconds.';
  if (raw < RUN_LIMITS.duration_seconds.min || raw > RUN_LIMITS.duration_seconds.max) {
    return 'Duration must be between 1 second and 24 hours.';
  }
  return undefined;
}

// YYYY-MM-DDTHH:MM[:SS[.fff]] followed by Z or ±hh:mm (an explicit offset is mandatory).
const STARTED_AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;
// Sanity bounds before the DB time window (R6.10) runs: keeps absurd years away from timestamptz parsing.
const STARTED_AT_MIN_MS = Date.UTC(2000, 0, 1);
const STARTED_AT_MAX_MS = Date.UTC(9000, 0, 1);

/** R6.1: ISO-8601 with an explicit offset, a real calendar date and time. Returns the instant or an error. */
export function parseStartedAt(raw: unknown): { ms: number; iso: string } | { error: string } {
  if (raw === undefined || raw === null || raw === '') return { error: 'Start time is required.' };
  const invalid = { error: 'Start time must be an ISO-8601 date and time with an offset, e.g. 2026-12-05T07:30:00+01:00.' };
  if (typeof raw !== 'string') return invalid;
  const m = STARTED_AT_RE.exec(raw);
  if (!m) return invalid;
  const [y, mo, d, h, mi] = [1, 2, 3, 4, 5].map((i) => Number(m[i]));
  const s = m[6] === undefined ? 0 : Number(m[6]);
  const ms = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0'));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return invalid;
  const local = new Date(Date.UTC(2000, mo - 1, d, h, mi, s, ms));
  local.setUTCFullYear(y); // avoids Date.UTC's 0..99 => 1900.. year mapping
  if (local.getUTCFullYear() !== y || local.getUTCMonth() !== mo - 1 || local.getUTCDate() !== d) return invalid; // e.g. Feb 30
  let offsetMin = 0;
  if (m[8] !== 'Z') {
    const oh = Number(m[10]);
    const om = Number(m[11]);
    if (oh > 23 || om > 59) return invalid;
    offsetMin = (m[9] === '-' ? -1 : 1) * (oh * 60 + om);
  }
  const instant = local.getTime() - offsetMin * 60_000;
  if (instant < STARTED_AT_MIN_MS) return { error: 'Run must have started within the last 30 days.' };
  if (instant > STARTED_AT_MAX_MS) return { error: "Run can't end in the future." };
  return { ms: instant, iso: new Date(instant).toISOString() };
}

/** R6.1/R6.2: validates the whole body, collecting every field error. */
export function validateRunInput(body: Record<string, unknown>): { input: RunInput | null; fields: FieldErrors } {
  const fields: FieldErrors = {};
  const dist = parseDistanceKm(body.distance_km);
  if ('error' in dist) fields.distance_km = dist.error;
  const durErr = durationSecondsError(body.duration_seconds);
  if (durErr) fields.duration_seconds = durErr;
  const start = parseStartedAt(body.started_at);
  if ('error' in start) fields.started_at = start.error;
  if (Object.keys(fields).length || 'error' in dist || 'error' in start) return { input: null, fields };
  return {
    input: {
      distance_m: dist.value,
      duration_seconds: body.duration_seconds as number,
      started_at: start.iso,
      started_at_ms: start.ms,
    },
    fields,
  };
}

/** R6.3: exact integer anti-cheat test. True iff the average speed is strictly above 25 km/h. */
export function exceedsSpeedLimit(distance_m: number, duration_seconds: number): boolean {
  return distance_m * 18 > duration_seconds * 125;
}

/** R6.5: 1 point per full 50 m (= FLOOR(distance_km * 20)), never rounded up. */
export function runPoints(distance_m: number): number {
  return Math.floor(distance_m / 50);
}
