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
 * US-02 / FR-2.2–FR-2.5 flow orchestrator.
 * Order: carousel (Skip -> profile form) -> profile form -> permissions.
 * The completion step (AC-10: persistence + routing) is owned by the
 * caller via `onComplete`; failures keep the user in the flow with an
 * error message so no data is lost.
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

  switch (step) {
    case 'carousel':
      return <Carousel onSkip={() => goTo('profile')} onFinish={() => goTo('profile')} />;
    case 'profile':
      return (
        <div>
          {submitError && (
            <p role="alert" data-testid="submit-error">
              Could not save your profile. Please try again.
            </p>
          )}
          <ProfileForm
            initialProfile={profile}
            onDraftChange={updateDraft}
            onSubmit={(next) => {
              updateDraft(next);
              goTo('permissions');
            }}
          />
        </div>
      );
    case 'permissions':
      return (
        <div>
          {submitError && (
            <p role="alert" data-testid="submit-error">
              Could not save your profile. Please try again.
            </p>
          )}
          <PermissionsStep onFinish={() => handleComplete(profile)} submitting={submitting} />
        </div>
      );
  }
}
