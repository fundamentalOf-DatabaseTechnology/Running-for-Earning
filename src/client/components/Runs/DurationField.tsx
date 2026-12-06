import { useId } from 'react';
import { cx } from '../shared/cx';
import { inputBaseClass, inputStateClass, labelClass } from '../shared/TextField';

export interface DurationFieldProps {
  hours: string;
  minutes: string;
  seconds: string;
  onChange: (part: 'duration_h' | 'duration_min' | 'duration_s', value: string) => void;
  /** Error for the API field `duration_seconds` (shown once for the whole group). */
  error?: string | null;
  disabled?: boolean;
  /** id given to the hours input, so the form can focus it on error. */
  firstInputId?: string;
}

/** Duration as h / min / s inputs. The form converts them to `duration_seconds` (R6.1). */
export function DurationField({ hours, minutes, seconds, onChange, error, disabled, firstInputId }: DurationFieldProps) {
  const base = useId();
  const errorId = `${base}-error`;
  const hintId = `${base}-hint`;
  const parts = [
    { key: 'duration_h' as const, value: hours, unit: 'h', label: 'Hours', placeholder: '0', id: firstInputId ?? `${base}-h` },
    { key: 'duration_min' as const, value: minutes, unit: 'min', label: 'Minutes', placeholder: '30', id: `${base}-min` },
    { key: 'duration_s' as const, value: seconds, unit: 's', label: 'Seconds', placeholder: '00', id: `${base}-s` },
  ];
  return (
    <fieldset aria-describedby={error ? errorId : hintId}>
      <legend className={cx(labelClass, 'mb-1.5')}>
        Duration
        <span className="text-rose-500" aria-hidden="true">
          {' '}*
        </span>
      </legend>
      <div className="grid grid-cols-3 gap-2">
        {parts.map((p) => (
          <div key={p.key} className="relative">
            <label htmlFor={p.id} className="sr-only">
              {p.label}
            </label>
            <input
              id={p.id}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={2}
              placeholder={p.placeholder}
              value={p.value}
              disabled={disabled}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(e) => onChange(p.key, e.target.value)}
              className={cx(inputBaseClass, inputStateClass(!!error), 'pr-11 text-right font-mono')}
            />
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs font-semibold text-slate-400" aria-hidden="true">
              {p.unit}
            </span>
          </div>
        ))}
      </div>
      {error ? (
        <p id={errorId} className="mt-1 text-xs font-medium text-rose-600">
          {error}
        </p>
      ) : (
        <p id={hintId} className="mt-1 text-xs text-slate-500">
          Up to 24 hours.
        </p>
      )}
    </fieldset>
  );
}
