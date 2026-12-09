import type { Gender, LedgerReason, ProfileFormValues, RunLogFormValues, ShippingAddress, User, EditProfileValues } from './types';

/** Gender select options (handoff R2.3; order follows the mockup). */
export const GENDER_OPTIONS: ReadonlyArray<{ value: Gender; label: string }> = [
  { value: 'prefer_not_to_say', label: 'Prefer not to say' },
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'non_binary', label: 'Non-binary' },
];

/** Fallback ledger labels (R3.9). The server-provided `label` always wins. */
export const LEDGER_REASON_LABELS: Record<LedgerReason, string> = {
  welcome_bonus: 'Welcome Bonus',
  run_credit: 'Run credit',
  redemption: 'Reward redemption',
  expiry_adjustment: 'Points expired',
};

/** Field limits (handoff A-3). Mirrors the server CHECK constraints. */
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

/**
 * Run-logging limits (handoff R6.1, R6.3, R6.5, R6.10). Mirrors `RUN_LIMITS` in src/server/validation.ts.
 * Display and client validation only: the server is authoritative (R6.13).
 */
export const RUN_LIMITS = {
  /** 0.1 km .. 250 km, in integer metres (R6.2). */
  distance_m: { min: 100, max: 250_000 },
  distance_max_decimals: 3,
  /** 1 s .. 24 h. */
  duration_seconds: { min: 1, max: 86_400 },
  /** Reject iff the average speed is strictly above this (exactly 25 is allowed). */
  max_speed_kmh: 25,
  /** 20 PTS per km = 1 PTS per full 50 m, always rounded down. */
  points_per_km: 20,
  metres_per_point: 50,
  /** started_at >= now - 30 days. */
  backfill_days: 30,
  /** started_at + duration <= now + 5 minutes (client clock skew tolerance). */
  future_tolerance_minutes: 5,
} as const;

/**
 * Sprint 4 E9 (R9.21, S4-Q-3, D9.6): OpenStreetMap tiles. https only (Android `cleartext: false`).
 * The attribution must stay visible (OSM tile usage policy). Swap for a keyed provider here only.
 */
export const MAP_TILES = {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19,
} as const;

/** Sprint 4 E9 live-run display constants (R9.10, R9.12, R9.21). Display only; the track logic owns its own. */
export const LIVE_RUN = {
  /** Zoom when centred on the runner. */
  follow_zoom: 16,
  /** World view before the first fix. */
  world_zoom: 2,
  world_center: [20, 0] as const,
  /** Beyond this many points the polyline keeps only every 5th extra point. */
  polyline_full_points: 20_000,
  polyline_thin_step: 5,
} as const;

/** Sprint 5 E12 historical route map (R12.12). Display only. */
export const RUN_ROUTE_MAP = {
  /** fitBounds padding in px on every side. */
  fit_padding_px: 24,
  /** fitBounds never zooms in further than this (a 2-point or stationary route stays readable). */
  fit_max_zoom: 17,
  line_color: '#4f46e5',
  start_color: '#059669',
  finish_color: '#0f172a',
} as const;

/** Onboarding weekly-goal slider (mockup: 5–60 km, step 5, default 15). */
export const WEEKLY_GOAL_SLIDER = { min: 5, max: 60, step: 5, default: 15 } as const;

/** Welcome bonus amount (R2.6). Display only. */
export const WELCOME_BONUS_POINTS = 250;

/** Shipping address fields (R4.5) with max lengths 100/200/100/20/56. */
export const ADDRESS_FIELDS: ReadonlyArray<{
  key: keyof ShippingAddress;
  label: string;
  maxLength: number;
  autoComplete: string;
}> = [
  { key: 'name', label: 'Full name', maxLength: 100, autoComplete: 'shipping name' },
  { key: 'street', label: 'Street address', maxLength: 200, autoComplete: 'shipping street-address' },
  { key: 'city', label: 'City', maxLength: 100, autoComplete: 'shipping address-level2' },
  { key: 'postal_code', label: 'Postal code', maxLength: 20, autoComplete: 'shipping postal-code' },
  { key: 'country', label: 'Country', maxLength: 56, autoComplete: 'shipping country-name' },
];

export const EMPTY_ADDRESS: ShippingAddress = { name: '', street: '', city: '', postal_code: '', country: '' };

/** Initial onboarding form values, pre-filled from the registered user (R2.3, Q-30). */
export function createProfileFormValues(user?: Pick<User, 'display_name'> | null): ProfileFormValues {
  return {
    display_name: user?.display_name ?? '',
    gender: 'prefer_not_to_say',
    date_of_birth: '',
    weight_kg: '',
    height_cm: '',
    weekly_goal_km: WEEKLY_GOAL_SLIDER.default,
  };
}

/**
 * Initial run-logging form values: empty distance/duration/time, start date = local today.
 * Use for a fresh form and after "Log another run".
 */
export function createRunLogFormValues(now: Date = new Date()): RunLogFormValues {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { distance_km: '', duration_h: '', duration_min: '', duration_s: '', start_date: `${y}-${m}-${d}`, start_time: '' };
}

/** Initial Edit Profile values from the current user (R3.8). */
export function createEditProfileValues(
  user: Pick<User, 'display_name' | 'weight_kg' | 'height_cm' | 'weekly_goal_km'>,
): EditProfileValues {
  return {
    display_name: user.display_name,
    weight_kg: user.weight_kg == null ? '' : String(user.weight_kg),
    height_cm: user.height_cm == null ? '' : String(user.height_cm),
    weekly_goal_km: user.weekly_goal_km == null ? '' : String(user.weekly_goal_km),
  };
}
