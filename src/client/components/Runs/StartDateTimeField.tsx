import { useId } from 'react';
import { RUN_LIMITS } from '../constants';
import { cx } from '../shared/cx';
import { inputBaseClass, inputStateClass, labelClass } from '../shared/TextField';
import { todayISO } from '../shared/validation';

export interface StartDateTimeFieldProps {
  date: string;
  time: string;
  onChange: (part: 'start_date' | 'start_time', value: string) => void;
  /** Error for the API field `started_at` (shown once for the whole group). */
  error?: string | null;
  disabled?: boolean;
  /** Clock used for the picker's min/max (today − 30 days .. today). Defaults to now. */
  now?: Date;
  /** id given to the date input, so the form can focus it on error. */
  firstInputId?: string;
}

/**
 * Local start date + time (native pickers). The form sends it as ISO-8601 with the local
 * offset (R6.1). Picker bounds mirror R6.10 (the last 30 days); the validator is authoritative.
 */
export function StartDateTimeField({ date, time, onChange, error, disabled, now, firstInputId }: StartDateTimeFieldProps) {
  const base = useId();
  const dateId = firstInputId ?? `${base}-date`;
  const timeId = `${base}-time`;
  const errorId = `${base}-error`;
  const hintId = `${base}-hint`;
  const clock = now ?? new Date();
  const max = todayISO(clock);
  const min = todayISO(new Date(clock.getTime() - RUN_LIMITS.backfill_days * 86_400_000));

  return (
    <fieldset aria-describedby={error ? errorId : hintId}>
      <legend className={cx(labelClass, 'mb-1.5')}>
        Start date and time
        <span className="text-rose-500" aria-hidden="true">
          {' '}*
        </span>
      </legend>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor={dateId} className="sr-only">
            Start date
          </label>
          <input
            id={dateId}
            type="date"
            min={min}
            max={max}
            value={date}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => onChange('start_date', e.target.value)}
            className={cx(inputBaseClass, inputStateClass(!!error))}
          />
        </div>
        <div>
          <label htmlFor={timeId} className="sr-only">
            Start time
          </label>
          <input
            id={timeId}
            type="time"
            step={60}
            value={time}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => onChange('start_time', e.target.value)}
            className={cx(inputBaseClass, inputStateClass(!!error))}
          />
        </div>
      </div>
      {error ? (
        <p id={errorId} className="mt-1 text-xs font-medium text-rose-600">
          {error}
        </p>
      ) : (
        <p id={hintId} className="mt-1 text-xs text-slate-500">
          Your local time. Runs from the last {RUN_LIMITS.backfill_days} days that have already finished.
        </p>
      )}
    </fieldset>
  );
}
