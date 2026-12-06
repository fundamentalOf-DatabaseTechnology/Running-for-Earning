/**
 * R2.8 onboarding draft in localStorage, keyed by user id so another user on the same browser
 * never sees it. Cleared when onboarding succeeds.
 */
import type { CarouselSlideIndex, OnboardingStep, PermissionChoices, ProfileFormValues } from './components';

export interface OnboardingDraft {
  step: OnboardingStep;
  slide: CarouselSlideIndex;
  profile: ProfileFormValues;
  permissions: PermissionChoices;
}

const keyFor = (userId: number) => `rr_onboarding_draft:${userId}`;

export function loadDraft(userId: number): OnboardingDraft | null {
  try {
    const raw = localStorage.getItem(keyFor(userId));
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<OnboardingDraft>;
    if (!d || typeof d !== 'object' || !d.profile || !d.permissions) return null;
    const step = d.step === 1 || d.step === 2 || d.step === 3 ? d.step : 1;
    const slide = d.slide === 0 || d.slide === 1 || d.slide === 2 ? d.slide : 0;
    return { step, slide, profile: d.profile, permissions: d.permissions };
  } catch {
    return null;
  }
}

export function saveDraft(userId: number, draft: OnboardingDraft): void {
  try {
    localStorage.setItem(keyFor(userId), JSON.stringify(draft));
  } catch {
    /* storage full or disabled: resume just won't work */
  }
}

export function clearDraft(userId: number): void {
  try {
    localStorage.removeItem(keyFor(userId));
  } catch {
    /* ignore */
  }
}
