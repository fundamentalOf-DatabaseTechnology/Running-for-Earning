import type { ReactNode } from 'react';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import type { OnboardingStep } from '../types';
import { StepProgress } from './StepProgress';

export interface OnboardingLayoutProps {
  step: OnboardingStep;
  /** True when a localStorage draft was restored (R2.8 / AC-2.6): shows a "welcome back" note. */
  resumed?: boolean;
  onDismissResumed?: () => void;
  /** "Save & Exit": the draft stays in localStorage; typically logs out. */
  onSaveAndExit?: () => void;
  children: ReactNode;
}

/** Onboarding frame: dark top bar, step progress, optional resumed-draft notice, step content. */
export function OnboardingLayout({ step, resumed = false, onDismissResumed, onSaveAndExit, children }: OnboardingLayoutProps) {
  return (
    <div className="flex min-h-screen flex-col items-center bg-slate-50 p-0 sm:justify-center sm:p-8">
      <div className="w-full max-w-2xl animate-enter overflow-hidden border-slate-200 bg-white shadow-xl sm:rounded-3xl sm:border">
        <div className="flex items-center justify-between gap-3 bg-slate-900 px-6 py-4 text-white sm:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600" aria-hidden="true">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            </div>
            <h1 className="text-sm font-bold">First-Time Runner Setup</h1>
          </div>
          {onSaveAndExit ? (
            <button type="button" onClick={onSaveAndExit} className="rounded text-xs font-medium text-slate-300 underline hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400">
              Save &amp; Exit
            </button>
          ) : null}
        </div>
        <StepProgress current={step} />
        {resumed ? (
          <div className="px-6 pt-4 sm:px-10">
            <Alert
              tone="info"
              title="Welcome back! We restored your progress."
              action={
                onDismissResumed ? (
                  <Button variant="ghost" size="sm" onClick={onDismissResumed}>
                    Got it
                  </Button>
                ) : undefined
              }
            >
              Pick up where you left off. Your answers were saved on this device.
            </Alert>
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}
