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
