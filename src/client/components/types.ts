/**
 * Shared domain + UI types for the presentational component library.
 *
 * Field names and error codes mirror `.agents/work/handoff.md` (Sprint 1) exactly,
 * so Dev can pass parsed API payloads straight into component props.
 *
 * Error objects mirror the API envelope `{ error, code, fields }` (handoff §0).
 * `NETWORK_ERROR` is a client-only code: use it when `fetch` rejects or no
 * response arrives (there is no server envelope in that case).
 */

/** ISO-8601 UTC timestamp, e.g. "2026-12-06T10:00:00.000Z". */
export type ISODateTime = string;
/** Calendar date "YYYY-MM-DD" with no timezone (handoff §0 serialization). */
export type ISODate = string;

/* ------------------------------------------------------------------ */
/* Domain                                                              */
/* ------------------------------------------------------------------ */

export type Gender = 'female' | 'male' | 'non_binary' | 'prefer_not_to_say';

/** `user` object returned by /auth/register, /auth/login, /auth/me, /profile, /onboarding. */
export interface User {
  id: number;
  email: string;
  display_name: string;
  gender: Gender | null;
  date_of_birth: ISODate | null;
  weight_kg: number | null;
  height_cm: number | null;
  weekly_goal_km: number | null;
  is_onboarded: boolean;
  created_at: ISODateTime;
}

export type LedgerReason = 'welcome_bonus' | 'run_credit' | 'redemption' | 'expiry_adjustment';

/** One row of `GET /api/profile` → `ledger.items[]` (complete history, newest first). */
export interface LedgerItem {
  id: number;
  delta: number;
  reason: LedgerReason;
  label: string;
  created_at: ISODateTime;
  expires_at: ISODateTime | null;
  source_ledger_id: number | null;
  redemption: { redemption_code: string; item_id: number } | null;
}

/** `GET /api/profile` → `expiring_soon` (FIFO, unspent points only). `null` hides the banner. */
export interface ExpiringSoon {
  total: number;
  earliest_expires_at: ISODateTime;
}

export type Fulfillment = 'digital' | 'physical';

/** One item of `GET /api/rewards/catalog` → `items[]`. */
export interface CatalogItem {
  id: number;
  slug: string;
  title: string;
  cost: number;
  stock: number;
  in_stock: boolean;
  fulfillment: Fulfillment;
  image: string | null;
}

/** `GET /api/rewards/items/:id` → `item`. */
export interface RewardItemDetail extends CatalogItem {
  description: string;
  terms: string;
  voucher_valid_days: number;
}

/** Physical-item shipping address (R4.5). All five fields are required. */
export interface ShippingAddress {
  name: string;
  street: string;
  city: string;
  postal_code: string;
  country: string;
}

/** Computed on read, never stored (R4.7). */
export type VoucherStatus = 'Active' | 'Used' | 'Expired';

/** `POST /api/rewards/redeem` → `redemption`. */
export interface Redemption {
  id: number;
  redemption_code: string;
  voucher_code: string;
  item: { id: number; title: string; image: string | null; fulfillment: Fulfillment };
  cost: number;
  status: VoucherStatus;
  created_at: ISODateTime;
  voucher_expires_at: ISODateTime;
  used_at: ISODateTime | null;
  address: ShippingAddress | null;
}

/** Full `POST /api/rewards/redeem` success body (201 new, 200 replay). */
export interface RedeemResult {
  redemption: Redemption;
  balance: number;
  replayed: boolean;
}

/**
 * My Rewards wallet voucher (BRD FR-4.5). Uses the same fields as the
 * `redemption` object already defined for POST /rewards/redeem
 * (redemption_code, voucher_code, voucher_expires_at, status, used_at, item.image).
 * `status` is computed by the server on read (ADR-0008); the UI only displays it.
 */
export type WalletVoucher = Redemption;

/**
 * Error for wallet reads and the "Mark as used" action. The BA defines the exact
 * codes in the Wallet API spec; the UI shows `error` (server message) for any
 * code it does not special-case, plus NETWORK_ERROR / INTERNAL_ERROR copy.
 */
export type WalletError = ApiError<string>;

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

/** Field-level errors. Keys match the API `fields` keys, e.g. `email`, `weight_kg`, `address.city`. */
export type FieldErrors = Partial<Record<string, string>>;

/** The API error envelope, narrowed to a set of codes. */
export interface ApiError<C extends string = string> {
  code: C;
  /** Human-readable message from the server (`error` in the envelope). Optional for client-only codes. */
  error?: string;
  fields?: FieldErrors;
}

export type NetworkErrorCode = 'NETWORK_ERROR';
export type GenericServerErrorCode = 'INTERNAL_ERROR' | 'MALFORMED_JSON';

export type AuthErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_LOCKED'
  | 'EMAIL_TAKEN'
  | GenericServerErrorCode
  | NetworkErrorCode;

/** /auth/login and /auth/register errors. `retry_after_seconds` is present on 423 ACCOUNT_LOCKED. */
export interface AuthError extends ApiError<AuthErrorCode> {
  retry_after_seconds?: number;
}

export type OnboardingErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'ALREADY_ONBOARDED'
  | GenericServerErrorCode
  | NetworkErrorCode;
export type OnboardingError = ApiError<OnboardingErrorCode>;

export type ProfileErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'ONBOARDING_INCOMPLETE'
  | GenericServerErrorCode
  | NetworkErrorCode;
export type ProfileError = ApiError<ProfileErrorCode>;

export type RedeemErrorCode =
  | 'VALIDATION_ERROR'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'IDEMPOTENCY_KEY_INVALID'
  | 'INVALID_ADDRESS'
  | 'UNAUTHENTICATED'
  | 'UNKNOWN_ITEM'
  | 'OUT_OF_STOCK'
  | 'INSUFFICIENT_POINTS'
  | 'IDEMPOTENCY_KEY_MISMATCH'
  | 'ROLLED_BACK'
  | GenericServerErrorCode
  | NetworkErrorCode;

/** `POST /api/rewards/redeem` errors. INSUFFICIENT_POINTS adds balance / cost / points_needed. */
export interface RedeemError extends ApiError<RedeemErrorCode> {
  balance?: number;
  cost?: number;
  points_needed?: number;
}

export type CatalogErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNKNOWN_ITEM'
  | 'UNAUTHENTICATED'
  | GenericServerErrorCode
  | NetworkErrorCode;
export type CatalogError = ApiError<CatalogErrorCode>;

/** Generic async-data status used by list/detail components. */
export type LoadStatus = 'loading' | 'ready' | 'error';

/* ------------------------------------------------------------------ */
/* Form values (what the inputs hold) and payloads (what the API takes) */
/* ------------------------------------------------------------------ */

export interface LoginFormValues {
  email: string;
  password: string;
}

/** Same keys as the POST /auth/register body. */
export interface RegisterFormValues {
  email: string;
  password: string;
  display_name: string;
}

/**
 * Onboarding step-2 form. Numeric fields stay strings while editing (input
 * values); use `toOnboardingPayload()` to convert to the strict-number API body.
 * Serializable, so it can be stored as the localStorage draft (R2.8).
 */
export interface ProfileFormValues {
  display_name: string;
  gender: Gender;
  date_of_birth: ISODate | '';
  weight_kg: string;
  height_cm: string;
  weekly_goal_km: number;
}

/** POST /api/onboarding body. */
export interface OnboardingPayload {
  display_name: string;
  gender: Gender;
  date_of_birth: ISODate;
  weight_kg: number;
  height_cm: number;
  weekly_goal_km: number;
}

/** Edit Profile modal form (R3.8: only these four fields are editable). */
export interface EditProfileValues {
  display_name: string;
  weight_kg: string;
  height_cm: string;
  weekly_goal_km: string;
}

/** PATCH /api/profile body. */
export interface ProfilePatch {
  display_name?: string;
  weight_kg?: number;
  height_cm?: number;
  weekly_goal_km?: number;
}

/** Onboarding step-3 toggles. Client-only, not persisted (A-9). */
export interface PermissionChoices {
  fitness_tracking: boolean;
  push_notifications: boolean;
}

export type OnboardingStep = 1 | 2 | 3;
export type CarouselSlideIndex = 0 | 1 | 2;
