/**
 * Pure client-side validators. They mirror the server rules in the handoff so
 * the UI can show inline errors before submitting. The server always re-validates;
 * server `fields` errors are passed back into components via props.
 */
import { ADDRESS_FIELDS, LIMITS } from '../constants';
import type {
  EditProfileValues,
  FieldErrors,
  LoginFormValues,
  OnboardingPayload,
  ProfileFormValues,
  ProfilePatch,
  RegisterFormValues,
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
