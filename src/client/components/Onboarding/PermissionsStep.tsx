import { useEffect, useRef } from 'react';
import { WELCOME_BONUS_POINTS } from '../constants';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { Toggle } from '../shared/Toggle';
import type { OnboardingError, PermissionChoices } from '../types';

export interface PermissionsStepProps {
  /** Both default to ON (R2.5). Client-only, not sent to the API (A-9). */
  permissions: PermissionChoices;
  onChange: (permissions: PermissionChoices) => void;
  onBack: () => void;
  /** "Complete Setup & Claim +250 PTS": POST /api/onboarding with the step-2 values. */
  onComplete: () => void;
  /** True while POST /onboarding is in flight (button locked). */
  submitting?: boolean;
  /**
   * Last POST /onboarding error:
   * - VALIDATION_ERROR → "Review profile" (call onBack and pass `fields` to ProfileForm)
   * - ALREADY_ONBOARDED (409) → "Setup already complete" + "Go to dashboard"
   * - UNAUTHENTICATED → session expired, progress saved
   * - NETWORK_ERROR / INTERNAL_ERROR / MALFORMED_JSON → retry
   */
  error?: OnboardingError | null;
  /** Used by the ALREADY_ONBOARDED state. */
  onGoToDashboard?: () => void;
}

const SKIPPED = 'Skipped — you can enable later in Settings';

/** Step 3 (R2.5, R2.6): permission toggles, +250 welcome bonus card, completion. */
export function PermissionsStep({ permissions, onChange, onBack, onComplete, submitting = false, error, onGoToDashboard }: PermissionsStepProps) {
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  const alreadyOnboarded = error?.code === 'ALREADY_ONBOARDED';

  return (
    <section className="space-y-6 p-6 sm:p-10" aria-labelledby="ob-perm-heading">
      <div>
        <h2 id="ob-perm-heading" className="text-2xl font-extrabold text-slate-900">
          Sync &amp; notification permissions
        </h2>
        <p className="mt-1 text-sm text-slate-500">Both are optional. You can finish setup either way.</p>
      </div>

      <div className="space-y-3.5">
        <Toggle
          checked={permissions.fitness_tracking}
          onChange={(v) => onChange({ ...permissions, fitness_tracking: v })}
          disabled={submitting}
          label="Fitness Tracking (HealthKit / Google Fit)"
          description="Verify completed runs and credit running points to your history."
          offMessage={SKIPPED}
          icon={
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-rose-100 text-rose-600">
              <svg className="h-6 w-6" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
              </svg>
            </span>
          }
        />
        <Toggle
          checked={permissions.push_notifications}
          onChange={(v) => onChange({ ...permissions, push_notifications: v })}
          disabled={submitting}
          label="Push Notifications"
          description="Get reminders when points are within 30 days of expiring or new rewards launch."
          offMessage={SKIPPED}
          icon={
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-100 text-amber-600">
              <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
              </svg>
            </span>
          }
        />

        <div className="flex items-center justify-between gap-3 rounded-2xl border border-indigo-200/70 bg-gradient-to-r from-indigo-50 to-emerald-50 p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-emerald-600" aria-hidden="true">
              <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7" />
              </svg>
            </span>
            <div>
              <p className="text-xs font-bold text-slate-900">First-Time Runner Welcome Bonus</p>
              <p className="text-xs text-slate-600">Credited when you complete setup. Valid for 12 months.</p>
            </div>
          </div>
          <span className="shrink-0 rounded-xl border border-emerald-200 bg-white px-3 py-1 font-mono text-sm font-extrabold text-emerald-700">
            +{WELCOME_BONUS_POINTS} PTS
          </span>
        </div>
      </div>

      <div ref={errorRef}>
        {error?.code === 'VALIDATION_ERROR' ? (
          <Alert
            tone="error"
            title="Some profile details need attention."
            action={
              <Button variant="secondary" size="sm" onClick={onBack}>
                Review profile
              </Button>
            }
          >
            {error.error ?? 'Go back to the profile step to fix the highlighted fields.'}
          </Alert>
        ) : null}
        {alreadyOnboarded ? (
          <Alert
            tone="info"
            title="Your setup is already complete."
            action={
              onGoToDashboard ? (
                <Button size="sm" onClick={onGoToDashboard}>
                  Go to dashboard
                </Button>
              ) : undefined
            }
          >
            Your welcome bonus was already credited once. Head to your dashboard to see your points.
          </Alert>
        ) : null}
        {error?.code === 'UNAUTHENTICATED' ? (
          <Alert tone="warning" title="Your session has expired.">
            Sign in again to finish setup. Your progress is saved on this device.
          </Alert>
        ) : null}
        {error?.code === 'NETWORK_ERROR' ? (
          <Alert tone="error" title="Connection problem.">
            We couldn't reach the server. Your answers are saved on this device, so you can try again.
          </Alert>
        ) : null}
        {error?.code === 'INTERNAL_ERROR' || error?.code === 'MALFORMED_JSON' ? (
          <Alert tone="error" title="Something went wrong on our side.">
            Your setup wasn't saved. Please try again.
          </Alert>
        ) : null}
      </div>

      <div className="flex flex-col-reverse items-stretch justify-between gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center">
        <Button variant="secondary" onClick={onBack} disabled={submitting}>
          ← Back
        </Button>
        {!alreadyOnboarded ? (
          <Button variant="success" size="lg" onClick={onComplete} loading={submitting} loadingText="Claiming your bonus…">
            {error && error.code !== 'VALIDATION_ERROR' ? 'Try Again: Complete Setup' : `Complete Setup & Claim +${WELCOME_BONUS_POINTS} PTS`}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
