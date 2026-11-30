/**
 * Persistence helpers for KAN-5 (US-02 onboarding).
 *
 * localStorage is a session-gate cache only; the PostgreSQL `users` row
 * (via the API) is the source of truth for onboarding state. These
 * helpers let the gate work when the API is unreachable.
 */

export const IS_ONBOARDED_KEY = 'is_onboarded';
export const USER_ID_KEY = 'user_id';
export const ONBOARDING_STEP_KEY = 'onboarding_step';
export const USER_PROFILE_KEY = 'user_profile';

export type OnboardingStep = 'carousel' | 'profile' | 'permissions';

const VALID_STEPS: readonly OnboardingStep[] = ['carousel', 'profile', 'permissions'];

export interface UserProfile {
  /** Mandatory (AC-5). */
  displayName: string;
  /** Mandatory (AC-5); "Prefer not to say" is an allowed value. */
  gender: string;
  /** Mandatory (AC-5); must be a valid past date (AC-6/AC-7). yyyy-mm-dd. */
  dateOfBirth: string;
  /** Optional (AC-5); empty string when not provided (EC-3). */
  weight: string;
  /** Optional (AC-5); empty string when not provided (EC-3). */
  height: string;
  /** Optional (AC-5); empty string when not provided (EC-3). */
  weeklyRunningGoal: string;
}

export function createEmptyProfile(): UserProfile {
  return {
    displayName: '',
    gender: '',
    dateOfBirth: '',
    weight: '',
    height: '',
    weeklyRunningGoal: '',
  };
}

/** FR-2.1: whether onboarding has been completed (AC-2/AC-10 cache). */
export function readIsOnboarded(): boolean {
  try {
    return window.localStorage.getItem(IS_ONBOARDED_KEY) === 'true';
  } catch {
    return false;
  }
}

/** FR-2.5: only set on successful onboarding completion (AC-10). */
export function writeIsOnboarded(value: boolean): void {
  try {
    window.localStorage.setItem(IS_ONBOARDED_KEY, String(value));
  } catch {
    // localStorage unavailable: the DB row remains the source of truth.
  }
}

/** DB user id cache, used to resume onboarding / load the profile (EC-1). */
export function readUserId(): number | null {
  try {
    const raw = window.localStorage.getItem(USER_ID_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  } catch {
    // fall through
  }
  return null;
}

export function writeUserId(id: number): void {
  try {
    window.localStorage.setItem(USER_ID_KEY, String(id));
  } catch {
    // non-fatal
  }
}

/**
 * EC-1/EC-2: the step onboarding should resume at. Defaults to the first
 * step ("carousel") for brand-new users (AC-1).
 */
export function readOnboardingStep(): OnboardingStep {
  try {
    const raw = window.localStorage.getItem(ONBOARDING_STEP_KEY);
    if (raw !== null && (VALID_STEPS as readonly string[]).includes(raw)) {
      return raw as OnboardingStep;
    }
  } catch {
    // fall through to default
  }
  return 'carousel';
}

export function writeOnboardingStep(step: OnboardingStep): void {
  try {
    window.localStorage.setItem(ONBOARDING_STEP_KEY, step);
  } catch {
    // non-fatal
  }
}

/** Cleared on completion so the key never lingers after onboarding. */
export function clearOnboardingStep(): void {
  try {
    window.localStorage.removeItem(ONBOARDING_STEP_KEY);
  } catch {
    // non-fatal
  }
}

export function readUserProfile(): UserProfile | null {
  try {
    const raw = window.localStorage.getItem(USER_PROFILE_KEY);
    if (raw === null) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    return { ...createEmptyProfile(), ...parsed };
  } catch {
    return null;
  }
}

export function writeUserProfile(profile: UserProfile): void {
  try {
    window.localStorage.setItem(USER_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // non-fatal
  }
}

/**
 * AC-6/AC-7/EC-3: the only MVP validation — DOB must be a non-empty,
 * parseable date strictly in the past (day granularity, timezone-safe).
 * No min-age, range, or unit rules.
 */
export function isValidPastDate(value: string): boolean {
  if (value.trim() === '') {
    return false;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  const startOfUtcDay = (date: Date): number =>
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return startOfUtcDay(parsed) < startOfUtcDay(new Date());
}
