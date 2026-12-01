import { useState } from 'react';
import Carousel from './Carousel';
import ProfileForm from './ProfileForm';
import PermissionsStep from './PermissionsStep';
import {
  createEmptyProfile,
  writeOnboardingStep,
  writeUserProfile,
  type OnboardingStep,
  type UserProfile,
} from './storage';

/**
 * US-02 flow orchestrator, styled after the "StrideRewards" onboarding
 * view: a single max-w-2xl white card with a dark top bar (logo, title,
  mono "Step N of 3" badge, decorative is_onboarded chip, inert Save & Exit)
 * and an animated indigo progress bar. Stages: carousel -> profile ->
 * permissions. Completion (POST + routing) is owned by the caller via
 * `onComplete`; failures keep the user in the flow with an error note.
 */
export default function OnboardingFlow({
  initialStep = 'carousel',
  initialProfile,
  onComplete,
}: {
  initialStep?: OnboardingStep;
  initialProfile?: UserProfile;
  onComplete: (profile: UserProfile) => Promise<void>;
}) {
  const [step, setStep] = useState<OnboardingStep>(initialStep);
  const [profile, setProfile] = useState<UserProfile>(initialProfile ?? createEmptyProfile());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(false);

  const stage = step === 'carousel' ? 1 : step === 'profile' ? 2 : 3;

  const goTo = (next: OnboardingStep) => {
    setStep(next);
    writeOnboardingStep(next);
  };

  /** EC-1: persist the typed draft on every change so a relaunch resumes mid-form. */
  const updateDraft = (next: UserProfile) => {
    setProfile(next);
    writeUserProfile(next);
  };

  const handleComplete = async (finalProfile: UserProfile) => {
    setSubmitting(true);
    setSubmitError(false);
    try {
      await onComplete(finalProfile);
    } catch {
      setSubmitError(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ob-shell">
      <div className="ob-card animate-enter">
        {/* Dark top bar (per design; Save & Exit is an inert placeholder — no auth yet) */}
        <div className="ob-topbar">
          <div className="ob-topbar-left">
            <div className="ob-logo" aria-hidden="true">
              <svg fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M13 10V3L4 14h7v7l9-11h-7z"
                />
              </svg>
            </div>
            <div className="ob-topbar-title">
              First-Time Runner Setup
              <span className="ob-stage-badge" data-testid="ob-stage-label">
                Step {stage} of 3
              </span>
            </div>
          </div>
          <div className="ob-topbar-right">
            <span className="ob-chip" aria-hidden="true">
              is_onboarded = false
            </span>
            <button type="button" className="ob-save-exit" aria-disabled="true" title="Sign-in is not part of the MVP yet">
              Save &amp; Exit
            </button>
          </div>
        </div>

        {/* Progress bar: 33% / 66% / 100% per stage */}
        <div
          className="ob-progress"
          role="progressbar"
          aria-label="Onboarding progress"
          aria-valuemin={1}
          aria-valuemax={3}
          aria-valuenow={stage}
        >
          <div className="ob-progress-fill" data-testid="ob-progress-fill" style={{ width: `${(stage / 3) * 100}%` }} />
        </div>

        {submitError && (
          <p className="ob-error-note" role="alert" data-testid="submit-error">
            Could not save your profile. Please try again.
          </p>
        )}

        {step === 'carousel' && (
          <Carousel onSkip={() => goTo('profile')} onFinish={() => goTo('profile')} />
        )}
        {step === 'profile' && (
          <ProfileForm
            initialProfile={profile}
            onDraftChange={updateDraft}
            onBack={() => goTo('carousel')}
            onSubmit={(next) => {
              updateDraft(next);
              goTo('permissions');
            }}
          />
        )}
        {step === 'permissions' && (
          <PermissionsStep
            onBack={() => goTo('profile')}
            onFinish={() => handleComplete(profile)}
            submitting={submitting}
          />
        )}
      </div>
    </div>
  );
}
