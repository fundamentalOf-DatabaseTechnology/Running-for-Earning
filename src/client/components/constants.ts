import type { Gender, LedgerReason, ProfileFormValues, ShippingAddress, User, EditProfileValues } from './types';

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
