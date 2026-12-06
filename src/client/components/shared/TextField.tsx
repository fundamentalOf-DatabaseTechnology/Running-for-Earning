import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label: ReactNode;
  /** Inline error message. Sets aria-invalid and is announced via aria-describedby. */
  error?: string | null;
  /** Helper text shown when there is no error. */
  hint?: ReactNode;
  /** Content aligned to the right of the label (e.g. a counter). */
  labelAside?: ReactNode;
  /** Content inside the input on the right (e.g. a show-password button). */
  trailing?: ReactNode;
  /** Extra ids for aria-describedby (e.g. a password checklist). */
  describedBy?: string;
  containerClassName?: string;
}

export const inputBaseClass =
  'w-full rounded-xl border bg-white px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition ' +
  'focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500';

export function inputStateClass(hasError: boolean): string {
  return hasError
    ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500'
    : 'border-slate-300 focus:border-indigo-500 focus:ring-indigo-500';
}

export const labelClass = 'block text-xs font-bold uppercase tracking-wider text-slate-600';

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, error, hint, labelAside, trailing, describedBy, containerClassName, className, id, required, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;
  const describedByIds = [error ? errorId : null, !error && hint ? hintId : null, describedBy ?? null]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={containerClassName}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={inputId} className={labelClass}>
          {label}
          {required ? (
            <span className="text-rose-500" aria-hidden="true">
              {' '}*
            </span>
          ) : null}
        </label>
        {labelAside}
      </div>
      <div className="relative">
        <input
          ref={ref}
          id={inputId}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedByIds || undefined}
          className={cx(inputBaseClass, inputStateClass(!!error), trailing ? 'pr-12' : undefined, className)}
          {...rest}
        />
        {trailing ? <div className="absolute inset-y-0 right-2 flex items-center">{trailing}</div> : null}
      </div>
      {!error && hint ? (
        <p id={hintId} className="mt-1 text-xs text-slate-500">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="mt-1 text-xs font-medium text-rose-600">
          {error}
        </p>
      ) : null}
    </div>
  );
});
