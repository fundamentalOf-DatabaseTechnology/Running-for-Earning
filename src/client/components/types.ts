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
  /** Sprint 3 (R7.9): display hint for the admin image-upload control; the server always re-checks. */
  is_admin: boolean;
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
  /**
   * Sprint 5 E12 (R12.11, GET /api/profile): set only on `run_credit` rows that have a `runs` row; `null` otherwise
   * (welcome bonus, redemption, expiry, seed/demo run credits). Optional so pre-S5 fixtures stay valid.
   * Never carries coordinates (R12.8).
   */
  run?: LedgerRunRef | null;
}

/** Sprint 5 E12: the run behind a `run_credit` ledger row (no coordinates). */
export interface LedgerRunRef {
  id: number;
  has_route: boolean;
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

/* ------------------------------------------------------------------ */
/* Runs (Sprint 2, E6)                                                 */
/* ------------------------------------------------------------------ */

/** `POST /api/runs` → `run` (201 new, 200 replay). `started_at` / `created_at` are ISO-8601 UTC. */
export interface LoggedRun {
  id: number;
  distance_km: number;
  duration_seconds: number;
  started_at: ISODateTime;
  points_awarded: number;
  ledger_id: number;
  created_at: ISODateTime;
}

/** Full `POST /api/runs` success body. A 200 replay (`replayed: true`) is rendered exactly like a 201. */
export interface RunLogResult {
  run: LoggedRun;
  /** Settled balance after the credit (201) or the current settled balance (200 replay). */
  balance: number;
  replayed: boolean;
}

export type RunLogErrorCode =
  | 'VALIDATION_ERROR'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'IDEMPOTENCY_KEY_INVALID'
  | 'UNAUTHENTICATED'
  | 'ONBOARDING_INCOMPLETE'
  | 'RUN_ALREADY_LOGGED'
  | 'SPEED_LIMIT_EXCEEDED'
  | 'IDEMPOTENCY_KEY_MISMATCH'
  | 'ROLLED_BACK'
  | GenericServerErrorCode
  | NetworkErrorCode;

/**
 * `POST /api/runs` errors. VALIDATION_ERROR carries `fields` keyed `distance_km`,
 * `duration_seconds`, `started_at`. SPEED_LIMIT_EXCEEDED adds `speed_kmh` and `max_speed_kmh` (25).
 */
export interface RunLogError extends ApiError<RunLogErrorCode> {
  speed_kmh?: number;
  max_speed_kmh?: number;
}

/* ------------------------------------------------------------------ */
/* Historical maps (Sprint 5, E12)                                     */
/* ------------------------------------------------------------------ */

/** One stored route point (R12.2): 6-decimal lat/lng, `ts` = GPS fix time in epoch ms (strictly increasing). */
export interface RunRoutePoint {
  lat: number;
  lng: number;
  ts: number;
}

/**
 * `GET /api/runs/:id` → `run`: the S2 run fields plus the route. Legacy, manual and restart-saved runs have
 * `has_route: false, route_data: null` (a 200, not a 404).
 */
export interface RunDetail extends LoggedRun {
  has_route: boolean;
  route_data: RunRoutePoint[] | null;
}

/** `RunDetailModal` status. */
export type RunDetailStatus = 'loading' | 'ready' | 'error';

/** 404 RUN_NOT_FOUND → 'not-found' (no retry); network / 5xx → 'generic' (Try again). 401 is handled by the container. */
export type RunDetailErrorKind = 'not-found' | 'generic';

/* ------------------------------------------------------------------ */
/* Live GPS run (Sprint 4, E9)                                         */
/* ------------------------------------------------------------------ */

/**
 * `LiveRunScreen` phase (E9 UX note 2). The container's phase machine sets it; the screen only renders it.
 * See the "S4 UX notes" in the handoff for the state → render table.
 */
export type LiveRunPhase =
  | 'checking'
  | 'explain-permission'
  | 'permission-denied'
  | 'approximate-only'
  | 'location-off'
  | 'unsupported'
  | 'acquiring'
  | 'ready'
  | 'running'
  | 'confirm-finish'
  | 'confirm-discard'
  | 'too-short'
  | 'submitting'
  | 'retrying'
  | 'success'
  | 'error';

/** R9.11: good ≤ 10 m, fair ≤ 25 m, weak > 25 m, none = no fix for > 10 s. */
export type GpsQuality = 'good' | 'fair' | 'weak' | 'none';

/** Where the app runs (`Capacitor.getPlatform()`; anything that is not 'android' → 'web'). */
export type AppPlatform = 'android' | 'web';

/** One accepted track point for the map: [latitude, longitude]. In memory only, never sent or stored (S4-Q-6). */
export type LatLngTuple = [lat: number, lng: number];

/** Latest fix for the map marker + accuracy circle. */
export interface LiveRunPosition {
  lat: number;
  lng: number;
  accuracyM: number;
}

/** R9.15 pending-run banner data (payload only, no coordinates). */
export interface PendingRunSummary {
  /** The stored payload's `started_at` (ISO with offset). */
  startedAt: string;
  distanceKm: number;
}

/* ------------------------------------------------------------------ */
/* Staff voucher validation (Sprint 4, E11)                            */
/* ------------------------------------------------------------------ */

/** `StaffVoucherScannerModal` phase (E11 UX note 2). */
export type StaffScanPhase =
  | 'starting'
  | 'scanning'
  | 'submitting'
  | 'retrying'
  | 'success'
  | 'already-used'
  | 'expired'
  | 'not-found'
  | 'invalid-code'
  | 'rate-limited'
  | 'forbidden'
  | 'error'
  | 'camera-denied'
  | 'no-camera'
  | 'camera-busy'
  | 'insecure-context'
  | 'camera-error';

/** R11.15: the voucher as staff see it (`POST /api/staff/vouchers/redeem` → `voucher`, also on 409s). No owner PII. */
export interface StaffVoucher {
  id: number;
  redemption_code: string;
  voucher_code: string;
  item: { id: number; title: string; image: string | null; fulfillment: Fulfillment };
  status: VoucherStatus;
  created_at: ISODateTime;
  voucher_expires_at: ISODateTime;
  used_at: ISODateTime | null;
  /** `display_name` may be null → "Running & Earning member". */
  owner: { display_name: string | null };
  /** `null` = the owner marked it used in the app (E5). */
  validated_by: { id: number; display_name: string | null } | null;
}

/** 200 body (new or replay; both render as success). */
export interface StaffValidateResult {
  voucher: StaffVoucher;
  replayed: boolean;
}

export type StaffValidateErrorCode =
  | 'VALIDATION_ERROR'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'IDEMPOTENCY_KEY_INVALID'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'VOUCHER_NOT_FOUND'
  | 'ALREADY_USED'
  | 'VOUCHER_EXPIRED'
  | 'IDEMPOTENCY_KEY_MISMATCH'
  | 'RATE_LIMITED'
  | GenericServerErrorCode
  | NetworkErrorCode;

/** `POST /api/staff/vouchers/redeem` errors. 409s carry `voucher`; 429 carries `retry_after_seconds`. */
export interface StaffValidateError extends ApiError<StaffValidateErrorCode> {
  voucher?: StaffVoucher;
  retry_after_seconds?: number;
}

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

/**
 * Run-logging form (Sprint 2). Every input stays a string while editing.
 * Duration is entered as h / min / s and converted to `duration_seconds`.
 * Start is a local date + local time; `toRunPayload()` sends it as ISO-8601 with the local offset.
 */
export interface RunLogFormValues {
  /** Kilometres, up to 3 decimals. "," is accepted as the decimal separator. */
  distance_km: string;
  duration_h: string;
  duration_min: string;
  duration_s: string;
  /** Local calendar date "YYYY-MM-DD" (input type="date"). */
  start_date: string;
  /** Local wall-clock time "HH:MM" or "HH:MM:SS" (input type="time"). */
  start_time: string;
}

/** POST /api/runs body without the idempotency key (the container adds it; it is never rendered). */
export interface RunPayload {
  distance_km: number;
  duration_seconds: number;
  /** ISO-8601 with the browser's local offset, e.g. "2026-12-05T07:30:00+01:00". */
  started_at: string;
}

export type OnboardingStep = 1 | 2 | 3;
export type CarouselSlideIndex = 0 | 1 | 2;
