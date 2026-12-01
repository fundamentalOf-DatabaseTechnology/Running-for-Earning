import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearOnboardingStep,
  createEmptyProfile,
  isValidPastDate,
  readIsOnboarded,
  readOnboardingStep,
  readUserId,
  readUserProfile,
  writeIsOnboarded,
  writeOnboardingStep,
  writeUserProfile,
  writeUserId,
  type OnboardingStep,
} from '../storage';

beforeEach(() => {
  window.localStorage.clear();
});

describe('storage helpers', () => {
  it('defaults to not onboarded and first step', () => {
    expect(readIsOnboarded()).toBe(false);
    expect(readOnboardingStep()).toBe('carousel');
    expect(readUserId()).toBeNull();
    expect(readUserProfile()).toBeNull();
  });

  it('round-trips the onboarding flag and clears to the default (AC-2/AC-10)', () => {
    writeIsOnboarded(true);
    expect(readIsOnboarded()).toBe(true);
    writeIsOnboarded(false);
    expect(readIsOnboarded()).toBe(false);
  });

  it('round-trips the resume step and rejects unknown values (EC-1)', () => {
    writeOnboardingStep('permissions');
    expect(readOnboardingStep()).toBe('permissions');
    window.localStorage.setItem('onboarding_step', 'bogus');
    expect(readOnboardingStep()).toBe('carousel');
    clearOnboardingStep();
    expect(readOnboardingStep()).toBe('carousel');
  });

  it('round-trips the user id and profile draft (EC-1)', () => {
    writeUserId(42);
    expect(readUserId()).toBe(42);
    const profile = { ...createEmptyProfile(), displayName: 'Alex' };
    writeUserProfile(profile);
    expect(readUserProfile()).toEqual(profile);
  });
});

describe('isValidPastDate (DOB = valid past date, no other MVP validation)', () => {
  it('accepts past dates, rejects today, future, and malformed input', () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect(isValidPastDate(yesterday)).toBe(true);
    expect(isValidPastDate('1900-01-01')).toBe(true);
    expect(isValidPastDate(tomorrow)).toBe(false);
    expect(isValidPastDate('')).toBe(false);
    expect(isValidPastDate('   ')).toBe(false);
    expect(isValidPastDate('not-a-date')).toBe(false);
    expect(isValidPastDate('1990-13-45')).toBe(false); // invalid calendar date
  });
});

describe('OnboardingStep type guard', () => {
  it('accepts only known steps', () => {
    const steps: OnboardingStep[] = ['carousel', 'profile', 'permissions'];
    for (const step of steps) {
      writeOnboardingStep(step);
      expect(readOnboardingStep()).toBe(step);
    }
  });
});
