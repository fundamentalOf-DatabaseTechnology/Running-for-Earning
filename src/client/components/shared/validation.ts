/**
 * Pure client-side validators. They mirror the server rules in the handoff so
 * the UI can show inline errors before submitting. The server always re-validates;
 * server `fields` errors are passed back into components via props.
 */
import { ADDRESS_FIELDS, LIMITS, RUN_LIMITS } from '../constants';
import type {
  EditProfileValues,
  FieldErrors,
  LoginFormValues,
  OnboardingPayload,
  ProfileFormValues,
  ProfilePatch,
  RegisterFormValues,
  RunLogFormValues,
  RunPayload,
  ShippingAddress,
} from '../types';

export interface PasswordPolicyResult {
  /** ≥ 8 characters */
  minLength: boolean;
  /** ≥ 1 uppercase letter A–Z */
  uppercase: boolean;
  /** ≥ 1 digit 0–9 */
  digit: boolean;
  /** ≤ 128 characters (A-3) */
  maxLength: boolean;
  valid: boolean;
}

/** R1.1 password policy. */
export function checkPasswordPolicy(password: string): PasswordPolicyResult {
  const minLength = password.length >= LIMITS.password_min;
  const uppercase = /[A-Z]/.test(password);
  const digit = /[0-9]/.test(password);
  const maxLength = password.length <= LIMITS.password_max;
  return { minLength, uppercase, digit, maxLength, valid: minLength && uppercase && digit && maxLength };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** R1.2 email format. Returns an error message or undefined. */
export function validateEmail(email: string): string | undefined {
  const v = email.trim();
  if (!v) return 'Enter your email address.';
  if (v.length > LIMITS.email_max) return `Email must be ${LIMITS.email_max} characters or fewer.`;
  if (!EMAIL_RE.test(v)) return 'Enter a valid email address, like runner@example.com.';
  return undefined;
}

export function validateDisplayName(name: string): string | undefined {
  const v = name.trim();
  if (!v) return 'Enter a display name.';
  if (v.length > LIMITS.display_name_max) return `Display name must be ${LIMITS.display_name_max} characters or fewer.`;
  return undefined;
}

export function validateLogin(values: LoginFormValues): FieldErrors {
  const errors: FieldErrors = {};
  const email = validateEmail(values.email);
  if (email) errors.email = email;
  if (!values.password) errors.password = 'Enter your password.';
  return errors;
}

export function validateRegister(values: RegisterFormValues): FieldErrors {
  const errors: FieldErrors = {};
  const name = validateDisplayName(values.display_name);
  if (name) errors.display_name = name;
  const email = validateEmail(values.email);
  if (email) errors.email = email;
  const policy = checkPasswordPolicy(values.password);
  if (!values.password) errors.password = 'Create a password.';
  else if (!policy.maxLength) errors.password = `Password must be ${LIMITS.password_max} characters or fewer.`;
  else if (!policy.valid) errors.password = 'Password must meet all the requirements below.';
  return errors;
}

/** Validates a numeric text input: required, numeric, in range, at most one decimal (NUMERIC(5,1)). */
export function validateNumberField(
  raw: string,
  opts: { label: string; min: number; max: number; unit: string },
): string | undefined {
  const v = raw.trim();
  if (!v) return `Enter your ${opts.label.toLowerCase()}.`;
  if (!/^\d+(\.\d+)?$/.test(v)) return 'Enter a number, like 68 or 68.5.';
  if (/\.\d{2,}$/.test(v)) return 'Use at most one decimal place.';
  const n = Number(v);
  if (n < opts.min || n > opts.max) return `${opts.label} must be between ${opts.min} and ${opts.max} ${opts.unit}.`;
  return undefined;
}

/** Local "today" as YYYY-MM-DD. The server compares against CURRENT_DATE (A-10). */
export function todayISO(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isRealDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** R2.4: valid YYYY-MM-DD, strictly in the past, ≥ 1900-01-01. */
export function validateDateOfBirth(dob: string, today: string = todayISO()): string | undefined {
  if (!dob) return 'Enter your date of birth.';
  if (!isRealDate(dob)) return 'Enter a valid date.';
  if (dob < LIMITS.dob_min) return 'Date of birth must be on or after 1 January 1900.';
  if (dob >= today) return 'Date of birth must be in the past.';
  return undefined;
}

const WEIGHT = { label: 'Weight', unit: 'kg', ...LIMITS.weight_kg };
const HEIGHT = { label: 'Height', unit: 'cm', ...LIMITS.height_cm };
const GOAL = { label: 'Weekly goal', unit: 'km', ...LIMITS.weekly_goal_km };

/** Onboarding step-2 validation (R2.3, R2.4). Keys match the API `fields`. */
export function validateProfile(values: ProfileFormValues, today?: string): FieldErrors {
  const errors: FieldErrors = {};
  const name = validateDisplayName(values.display_name);
  if (name) errors.display_name = name;
  const dob = validateDateOfBirth(values.date_of_birth, today);
  if (dob) errors.date_of_birth = dob;
  const weight = validateNumberField(values.weight_kg, WEIGHT);
  if (weight) errors.weight_kg = weight;
  const height = validateNumberField(values.height_cm, HEIGHT);
  if (height) errors.height_cm = height;
  const goal = validateNumberField(String(values.weekly_goal_km), GOAL);
  if (goal) errors.weekly_goal_km = goal;
  return errors;
}

/** Edit Profile validation (R3.8: same rules as onboarding). */
export function validateEditProfile(values: EditProfileValues): FieldErrors {
  const errors: FieldErrors = {};
  const name = validateDisplayName(values.display_name);
  if (name) errors.display_name = name;
  const weight = validateNumberField(values.weight_kg, WEIGHT);
  if (weight) errors.weight_kg = weight;
  const height = validateNumberField(values.height_cm, HEIGHT);
  if (height) errors.height_cm = height;
  const goal = validateNumberField(values.weekly_goal_km, GOAL);
  if (goal) errors.weekly_goal_km = goal;
  return errors;
}

/** R4.5: all five fields trimmed and non-empty. Keys use the API form `address.<field>`. */
export function validateAddress(address: ShippingAddress): FieldErrors {
  const errors: FieldErrors = {};
  for (const f of ADDRESS_FIELDS) {
    const v = address[f.key].trim();
    if (!v) errors[`address.${f.key}`] = `Enter your ${f.label.toLowerCase()}.`;
    else if (v.length > f.maxLength) errors[`address.${f.key}`] = `${f.label} must be ${f.maxLength} characters or fewer.`;
  }
  return errors;
}

export function hasErrors(errors: FieldErrors | null | undefined): boolean {
  return !!errors && Object.values(errors).some(Boolean);
}

/** Converts validated onboarding form values into the strict-typed POST /api/onboarding body. */
export function toOnboardingPayload(values: ProfileFormValues): OnboardingPayload {
  return {
    display_name: values.display_name.trim(),
    gender: values.gender,
    date_of_birth: values.date_of_birth,
    weight_kg: Number(values.weight_kg),
    height_cm: Number(values.height_cm),
    weekly_goal_km: values.weekly_goal_km,
  };
}

/** Converts validated Edit Profile values into a PATCH /api/profile body (all four editable fields). */
export function toProfilePatch(values: EditProfileValues): ProfilePatch {
  return {
    display_name: values.display_name.trim(),
    weight_kg: Number(values.weight_kg),
    height_cm: Number(values.height_cm),
    weekly_goal_km: Number(values.weekly_goal_km),
  };
}

/** Trims every address field for the redeem request body. */
export function toAddressPayload(address: ShippingAddress): ShippingAddress {
  return {
    name: address.name.trim(),
    street: address.street.trim(),
    city: address.city.trim(),
    postal_code: address.postal_code.trim(),
    country: address.country.trim(),
  };
}

/* ------------------------------------------------------------------ */
/* Runs (Sprint 2): R6.1, R6.2, R6.3, R6.5, R6.10                     */
/* Messages match src/server/validation.ts and src/server/runs.ts      */
/* wherever the server has an equivalent rule.                         */
/* ------------------------------------------------------------------ */

export const RUN_ERROR_MESSAGES = {
  distance_required: 'Enter the distance in km.',
  distance_format: 'Enter a number of kilometres, like 5 or 5.25.',
  /** Server: parseDistanceKm. */
  distance_decimals: 'Distance can have at most 3 decimal places.',
  /** Server: parseDistanceKm. */
  distance_range: 'Distance must be between 0.1 and 250 km.',
  duration_required: 'Enter how long the run took.',
  duration_format: 'Use whole numbers for hours, minutes and seconds.',
  duration_clock: 'Minutes and seconds must be between 0 and 59.',
  /** Server: durationSecondsError. */
  duration_range: 'Duration must be between 1 second and 24 hours.',
  start_required: 'Enter the date and time your run started.',
  start_format: 'Enter a valid date and time.',
  /** Server: R6.10 (runs.ts step 9). */
  start_too_old: 'Run must have started within the last 30 days.',
  /** Server: R6.10 (runs.ts step 9). */
  start_future: "Run can't end in the future.",
} as const;

const DISTANCE_RE = /^(\d+(\.\d*)?|\.\d+)$/;
const WHOLE_RE = /^\d+$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/**
 * R6.1/R6.2: distance text (km) → integer metres. Accepts "," as the decimal separator.
 * Trailing zeros do not count as decimals ("5.2500" = 5.25, which the API receives as the number 5.25).
 */
export function parseDistanceInput(raw: string): { distance_m: number } | { error: string } {
  const v = raw.trim().replace(',', '.');
  if (!v) return { error: RUN_ERROR_MESSAGES.distance_required };
  if (!DISTANCE_RE.test(v)) return { error: RUN_ERROR_MESSAGES.distance_format };
  const fraction = (v.split('.')[1] ?? '').replace(/0+$/, '');
  if (fraction.length > RUN_LIMITS.distance_max_decimals) return { error: RUN_ERROR_MESSAGES.distance_decimals };
  const metres = Math.round(Number(v) * 1000);
  if (!Number.isFinite(metres) || metres < RUN_LIMITS.distance_m.min || metres > RUN_LIMITS.distance_m.max) {
    return { error: RUN_ERROR_MESSAGES.distance_range };
  }
  return { distance_m: metres };
}

/** R6.1: h / min / s text → integer `duration_seconds` (1 .. 86400). Empty parts count as 0. */
export function parseDurationInput(
  h: string,
  min: string,
  s: string,
): { duration_seconds: number } | { error: string } {
  const parts = [h, min, s].map((p) => p.trim());
  if (parts.every((p) => p === '')) return { error: RUN_ERROR_MESSAGES.duration_required };
  if (parts.some((p) => p !== '' && !WHOLE_RE.test(p))) return { error: RUN_ERROR_MESSAGES.duration_format };
  const [hh, mm, ss] = parts.map((p) => (p === '' ? 0 : Number(p)));
  if (mm > 59 || ss > 59) return { error: RUN_ERROR_MESSAGES.duration_clock };
  const total = hh * 3600 + mm * 60 + ss;
  if (total < RUN_LIMITS.duration_seconds.min || total > RUN_LIMITS.duration_seconds.max) {
    return { error: RUN_ERROR_MESSAGES.duration_range };
  }
  return { duration_seconds: total };
}

/**
 * Local date ("YYYY-MM-DD") + local time ("HH:MM[:SS]") → the start instant in the browser's time zone.
 * A wall-clock time that does not exist (spring-forward DST gap) is shifted by the browser; the
 * resulting instant is still valid and `toLocalISOWithOffset` serializes it consistently.
 */
export function parseLocalStart(date: string, time: string): { start: Date } | { error: string } {
  if (!date.trim() || !time.trim()) return { error: RUN_ERROR_MESSAGES.start_required };
  const t = TIME_RE.exec(time.trim());
  if (!isRealDate(date.trim()) || !t) return { error: RUN_ERROR_MESSAGES.start_format };
  const [y, m, d] = date.trim().split('-').map(Number);
  const start = new Date(y, m - 1, d, Number(t[1]), Number(t[2]), t[3] ? Number(t[3]) : 0, 0);
  if (Number.isNaN(start.getTime())) return { error: RUN_ERROR_MESSAGES.start_format };
  return { start };
}

/**
 * Serializes an instant as ISO-8601 local wall-clock time WITH the browser's offset for that instant
 * (DST-correct), e.g. "2026-12-05T07:30:00+01:00". Accepted by the server's R6.1 parser.
 */
export function toLocalISOWithOffset(d: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const offset = -d.getTimezoneOffset(); // minutes east of UTC
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return (
    `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/**
 * Run-logging form validation (R6.1 + R6.10 against the client clock). Keys match the API `fields`:
 * `distance_km`, `duration_seconds`, `started_at`. The server re-checks the window with the DB clock.
 */
export function validateRunLog(values: RunLogFormValues, now: Date = new Date()): FieldErrors {
  const errors: FieldErrors = {};
  const dist = parseDistanceInput(values.distance_km);
  if ('error' in dist) errors.distance_km = dist.error;
  const dur = parseDurationInput(values.duration_h, values.duration_min, values.duration_s);
  if ('error' in dur) errors.duration_seconds = dur.error;
  const start = parseLocalStart(values.start_date, values.start_time);
  if ('error' in start) {
    errors.started_at = start.error;
  } else {
    const startMs = start.start.getTime();
    const oldest = now.getTime() - RUN_LIMITS.backfill_days * 86_400_000;
    const latestEnd = now.getTime() + RUN_LIMITS.future_tolerance_minutes * 60_000;
    const endMs = startMs + ('error' in dur ? 0 : dur.duration_seconds * 1000);
    if (startMs < oldest) errors.started_at = RUN_ERROR_MESSAGES.start_too_old;
    else if (endMs > latestEnd) errors.started_at = RUN_ERROR_MESSAGES.start_future;
  }
  return errors;
}

/**
 * Converts VALID run-form values into the POST /api/runs body (without the idempotency key).
 * `distance_km` is sent as `distance_m / 1000` (≤ 3 decimals, a JSON number), `duration_seconds`
 * as an integer, `started_at` with the local offset. Throws if the values do not validate.
 */
export function toRunPayload(values: RunLogFormValues): RunPayload {
  const dist = parseDistanceInput(values.distance_km);
  const dur = parseDurationInput(values.duration_h, values.duration_min, values.duration_s);
  const start = parseLocalStart(values.start_date, values.start_time);
  if ('error' in dist || 'error' in dur || 'error' in start) throw new Error('toRunPayload: values are not valid');
  return {
    distance_km: dist.distance_m / 1000,
    duration_seconds: dur.duration_seconds,
    started_at: toLocalISOWithOffset(start.start),
  };
}

/** R6.5: 1 point per full 50 m (= FLOOR(distance_km × 20)), never rounded up. 5.049 km → 100, 5.050 km → 101. */
export function runPointsFor(distance_m: number): number {
  return Math.floor(distance_m / RUN_LIMITS.metres_per_point);
}

/** R6.3 exact integer test, identical to the server: true iff average speed is STRICTLY above 25 km/h. */
export function exceedsRunSpeedLimit(distance_m: number, duration_seconds: number): boolean {
  return distance_m * 18 > duration_seconds * 125;
}

export interface RunPreviewData {
  /** Present when the distance is valid. */
  distance_m: number | null;
  /** Present when the duration is valid. */
  duration_seconds: number | null;
  /** "You'll earn N PTS". Present when the distance is valid. */
  points: number | null;
  /**
   * Average speed for display, 2 decimals, rounded like the server's `speed_kmh`. Never shown as
   * ≤ 25.00 for a run that exceeds the limit (rounded up to 25.01 in that hairline case).
   * Present when distance and duration are both valid.
   */
  speed_kmh: number | null;
  /** Seconds per km, rounded to the nearest second. Present when both are valid. */
  pace_seconds_per_km: number | null;
  /** True iff both are valid and R6.3 would reject the run. */
  exceedsSpeedLimit: boolean;
}

/** Live preview from the current (possibly incomplete) form values. Display only: the server decides. */
export function getRunPreview(values: RunLogFormValues): RunPreviewData {
  const dist = parseDistanceInput(values.distance_km);
  const dur = parseDurationInput(values.duration_h, values.duration_min, values.duration_s);
  const distance_m = 'error' in dist ? null : dist.distance_m;
  const duration_seconds = 'error' in dur ? null : dur.duration_seconds;
  if (distance_m == null || duration_seconds == null) {
    return {
      distance_m,
      duration_seconds,
      points: distance_m == null ? null : runPointsFor(distance_m),
      speed_kmh: null,
      pace_seconds_per_km: null,
      exceedsSpeedLimit: false,
    };
  }
  const exceeds = exceedsRunSpeedLimit(distance_m, duration_seconds);
  // Hundredths of km/h from integers (distance_m * 360 / s) so the rounding is exact.
  let centi = Math.round((distance_m * 360) / duration_seconds);
  if (exceeds && centi <= RUN_LIMITS.max_speed_kmh * 100) centi = RUN_LIMITS.max_speed_kmh * 100 + 1;
  return {
    distance_m,
    duration_seconds,
    points: runPointsFor(distance_m),
    speed_kmh: centi / 100,
    pace_seconds_per_km: Math.round((duration_seconds * 1000) / distance_m),
    exceedsSpeedLimit: exceeds,
  };
}

/* ------------------------------------------------------------------ E11 (Sprint 4): staff voucher validation */

/** R11.1: same rules as the server's normaliseVoucherCode (redemptions_voucher_code_fmt; QR payload = voucher_code). */
export const VOUCHER_CODE_RE = /^RUN-[A-Z0-9]{3}-[0-9]{4}$/;
export const VOUCHER_CODE_ERROR = 'Enter a code like RUN-ABC-1234.';

/** Trim + upper-case; null if not a string, longer than 64 characters, or not RUN-XXX-9999. */
export function parseVoucherCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 64) return null;
  const code = raw.trim().toUpperCase();
  return VOUCHER_CODE_RE.test(code) ? code : null;
}
