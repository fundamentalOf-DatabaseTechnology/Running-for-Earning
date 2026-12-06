import { useId, type ReactNode } from 'react';
import { cx } from './cx';

export interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Accessible name for the switch. */
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  /** Shown under the description when the switch is OFF (e.g. "Skipped — you can enable later in Settings"). */
  offMessage?: ReactNode;
  disabled?: boolean;
}

/** Labelled on/off switch card (role="switch"). Space/Enter toggles via native button behaviour. */
export function Toggle({ checked, onChange, label, description, icon, offMessage, disabled }: ToggleProps) {
  const labelId = useId();
  const descId = useId();
  return (
    <div className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
      <div className="flex min-w-0 items-start gap-3.5">
        {icon ? <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl">{icon}</div> : null}
        <div className="min-w-0">
          <p id={labelId} className="text-sm font-bold text-slate-900">
            {label}
          </p>
          <div id={descId}>
            {description ? <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{description}</p> : null}
            {!checked && offMessage ? (
              <p className="mt-1 text-xs font-semibold text-amber-700" role="status">
                {offMessage}
              </p>
            ) : null}
          </div>
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={descId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60',
          checked ? 'bg-emerald-500' : 'bg-slate-300',
        )}
      >
        <span
          aria-hidden="true"
          className={cx(
            'inline-block h-5 w-5 rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-[22px]' : 'translate-x-0.5',
          )}
        />
      </button>
    </div>
  );
}
