import { cx } from '../shared/cx';
import type { OnboardingStep } from '../types';

export interface StepProgressProps {
  current: OnboardingStep;
  labels?: readonly [string, string, string];
}

const DEFAULT_LABELS = ['Welcome', 'Profile', 'Permissions'] as const;

/** Onboarding step indicator: "Step X of 3", a labelled progress bar and step names. */
export function StepProgress({ current, labels = DEFAULT_LABELS }: StepProgressProps) {
  const pct = Math.round((current / 3) * 100);
  return (
    <div className="space-y-2 px-6 pt-4 sm:px-10">
      <div className="flex items-center justify-between text-xs">
        <span className="font-mono font-bold text-indigo-700">Step {current} of 3</span>
        <span className="font-semibold text-slate-500">{labels[current - 1]}</span>
      </div>
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={3}
        aria-valuenow={current}
        aria-valuetext={`Step ${current} of 3: ${labels[current - 1]}`}
        className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100"
      >
        <div className="h-full rounded-full bg-indigo-600 transition-all duration-300" style={{ width: `${pct}%` }} />
      </div>
      <ol className="hidden grid-cols-3 text-[11px] font-semibold sm:grid" aria-hidden="true">
        {labels.map((l, i) => (
          <li key={l} className={cx(i === 1 && 'text-center', i === 2 && 'text-right', i + 1 <= current ? 'text-indigo-700' : 'text-slate-400')}>
            {l}
          </li>
        ))}
      </ol>
    </div>
  );
}
