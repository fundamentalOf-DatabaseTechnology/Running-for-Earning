import { useEffect, useState } from 'react';
import {
  createProfileFormValues,
  OnboardingCarousel,
  OnboardingLayout,
  PermissionsStep,
  ProfileForm,
  toOnboardingPayload,
  type CarouselSlideIndex,
  type FieldErrors,
  type OnboardingError,
  type OnboardingStep,
  type PermissionChoices,
  type ProfileFormValues,
  type User,
} from '../components';
import { api, toApiError } from '../api';
import { clearDraft, loadDraft, saveDraft } from '../onboardingDraft';
import type { Session } from '../App';

interface OnboardingViewProps {
  user: User;
  onCompleted: (session: Session) => void;
  /** 409 ALREADY_ONBOARDED -> "Go to dashboard": re-read /auth/me. */
  onAlreadyOnboarded: () => void;
  /** "Save & Exit": the draft stays in localStorage; signs out. */
  onSaveAndExit: () => void;
}

const DEFAULT_PERMISSIONS: PermissionChoices = { fitness_tracking: true, push_notifications: true };

export function OnboardingView({ user, onCompleted, onAlreadyOnboarded, onSaveAndExit }: OnboardingViewProps) {
  const [initial] = useState(() => loadDraft(user.id));
  const [resumed, setResumed] = useState(initial !== null);
  const [step, setStep] = useState<OnboardingStep>(initial?.step ?? 1);
  const [slide, setSlide] = useState<CarouselSlideIndex>(initial?.slide ?? 0);
  const [profile, setProfile] = useState<ProfileFormValues>(initial?.profile ?? createProfileFormValues(user));
  const [permissions, setPermissions] = useState<PermissionChoices>(initial?.permissions ?? DEFAULT_PERMISSIONS);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<OnboardingError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors | null>(null);

  // Persist the draft on every change (R2.8).
  useEffect(() => {
    saveDraft(user.id, { step, slide, profile, permissions });
  }, [user.id, step, slide, profile, permissions]);

  const complete = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const { data } = await api<Session>('/api/onboarding', { method: 'POST', body: toOnboardingPayload(profile) });
      clearDraft(user.id);
      onCompleted({ user: data.user, balance: data.balance });
    } catch (err) {
      const e = toApiError<OnboardingError>(err);
      setError(e);
      // A 401 is handled globally (session-expired notice); the draft is kept for resume.
    } finally {
      setSubmitting(false);
    }
  };

  const backFromPermissions = () => {
    // "Review profile" after a server VALIDATION_ERROR: show the server fields on the form.
    if (error?.code === 'VALIDATION_ERROR') setFieldErrors(error.fields ?? null);
    setError(null);
    setStep(2);
  };

  return (
    <OnboardingLayout step={step} resumed={resumed} onDismissResumed={() => setResumed(false)} onSaveAndExit={onSaveAndExit}>
      {step === 1 ? (
        <OnboardingCarousel slide={slide} onSlideChange={setSlide} onSkip={() => setStep(2)} onContinue={() => setStep(2)} />
      ) : null}
      {step === 2 ? (
        <ProfileForm
          values={profile}
          onChange={(v) => {
            setProfile(v);
          }}
          onContinue={(v) => {
            setProfile(v);
            setFieldErrors(null);
            setStep(3);
          }}
          onBack={() => setStep(1)}
          fieldErrors={fieldErrors}
        />
      ) : null}
      {step === 3 ? (
        <PermissionsStep
          permissions={permissions}
          onChange={setPermissions}
          onBack={backFromPermissions}
          onComplete={() => void complete()}
          submitting={submitting}
          error={error}
          onGoToDashboard={() => {
            clearDraft(user.id);
            onAlreadyOnboarded();
          }}
        />
      ) : null}
    </OnboardingLayout>
  );
}
