import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { RUN_LIMITS } from '../constants';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { Spinner } from '../shared/Spinner';
import { TextField } from '../shared/TextField';
import { cx } from '../shared/cx';
import { formatPoints } from '../shared/format';
import { getRunPreview, hasErrors, toRunPayload, validateRunLog } from '../shared/validation';
import type { FieldErrors, RunLogError, RunLogFormValues, RunLogResult, RunPayload } from '../types';
import { DurationField } from './DurationField';
import { RunPreview } from './RunPreview';
import { RunSummary } from './RunSummary';
import { StartDateTimeField } from './StartDateTimeField';
import { getRunErrorCopy } from './runErrorCopy';

/**
 * - `idle`: editable form (also the "field errors" state: client errors are local, server
 *   VALIDATION_ERROR `fields` come in through `error` with phase 'error').
 * - `submitting`: POST in flight. Inputs and buttons locked, form `aria-busy`, double submit ignored.
 * - `retrying`: automatic network retry with the SAME idempotency key. Locked.
 * - `success`: "+N PTS credited", new balance, run summary. Identical for a 201 and a 200 replay.
 * - `error`: `error.code` picks the view. ONBOARDING_INCOMPLETE gets its own view; every other code
 *   keeps the form editable with a banner (and inline `fields` for VALIDATION_ERROR / RUN_ALREADY_LOGGED).
 */
export type RunLogPhase = 'idle' | 'submitting' | 'retrying' | 'success' | 'error';

export interface RunLogFormProps {
  /** Controlled values. Start with `createRunLogFormValues()`. */
  values: RunLogFormValues;
  /**
   * Every keystroke. Container MUST: store the values, drop the current idempotency key, and if
   * phase is 'error' reset it to 'idle' and clear `error` (the user is correcting the run).
   * Never called while submitting or retrying (inputs are disabled).
   */
  onChange: (values: RunLogFormValues) => void;
  phase: RunLogPhase;
  /** POST /api/runs error envelope (or client NETWORK_ERROR). Read when phase is 'error'. */
  error?: RunLogError | null;
  /** For phase 'retrying': current attempt and max, e.g. 2 of 3. */
  retryAttempt?: number;
  maxRetries?: number;
  /** 201 or 200-replay body. Read when phase is 'success'. */
  result?: RunLogResult | null;
  /**
   * "Log run" pressed and client validation passed. `payload` is the POST /api/runs body without the key.
   * Container: reuse the current key if it was created for exactly these values, else create one
   * (crypto.randomUUID()); remember `payload` for "Try again"; POST.
   */
  onSubmit: (payload: RunPayload) => void;
  /**
   * "Try again" after ROLLED_BACK, NETWORK_ERROR, INTERNAL_ERROR or MALFORMED_JSON.
   * Container MUST resend the last payload with the SAME idempotency key.
   */
  onTryAgain: () => void;
  /** Cancel in the form view. Omit to hide the button. Never offered while busy. */
  onCancel?: () => void;
  /** "Done" in the success view and "Close" in the onboarding view. */
  onDone: () => void;
  /** "Log another run" in the success view. Container resets values, phase and result (new key on next submit). */
  onLogAnother?: () => void;
  /** ONBOARDING_INCOMPLETE view: "Complete setup". Omit to show only Close. */
  onCompleteOnboarding?: () => void;
  /**
   * Sprint 4 E9: secondary "Track with GPS instead" link in the form view (idle / error, never while busy).
   * Container: close the modal and open `LiveRunScreen`. Omit to hide.
   */
  onSwitchToLiveRun?: () => void;
  /** Clock for validation and the date picker bounds (tests). Defaults to the current time. */
  now?: Date;
  /** Extra classes on the root element (e.g. page padding when used outside a Modal). */
  className?: string;
}

/**
 * Sprint 2 run-logging form (S2 UX note 2 and 3). Presentational: no fetch; the container owns the
 * request, the retries and the idempotency key, which is never rendered.
 */
export function RunLogForm(props: RunLogFormProps) {
  const { phase, error, result } = props;
  const view: 'form' | 'success' | 'onboarding' =
    phase === 'success' && result ? 'success' : phase === 'error' && error?.code === 'ONBOARDING_INCOMPLETE' ? 'onboarding' : 'form';

  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (view !== 'form') headingRef.current?.focus();
  }, [view]);

  if (view === 'success' && result) {
    return <SuccessView headingRef={headingRef} result={result} onDone={props.onDone} onLogAnother={props.onLogAnother} className={props.className} />;
  }
  if (view === 'onboarding') {
    return (
      <OnboardingView
        headingRef={headingRef}
        message={error?.error}
        onDone={props.onDone}
        onCompleteOnboarding={props.onCompleteOnboarding}
        className={props.className}
      />
    );
  }
  return <FormView {...props} />;
}

/* ------------------------------------------------------------------ */

type FieldKey = 'distance_km' | 'duration_seconds' | 'started_at';

function FormView({
  values,
  onChange,
  phase,
  error,
  retryAttempt,
  maxRetries,
  onSubmit,
  onTryAgain,
  onCancel,
  onSwitchToLiveRun,
  now,
  className,
}: RunLogFormProps) {
  const busy = phase === 'submitting' || phase === 'retrying';
  const [localErrors, setLocalErrors] = useState<FieldErrors>({});
  const ids = { distance_km: useId(), duration_seconds: useId(), started_at: useId() };
  const bannerRef = useRef<HTMLDivElement>(null);

  const activeError = phase === 'error' ? error ?? null : null;
  const serverFields: FieldErrors = {
    ...(activeError?.code === 'VALIDATION_ERROR' ? activeError.fields ?? {} : {}),
    ...(activeError?.code === 'RUN_ALREADY_LOGGED' ? { started_at: activeError.error ?? "You've already logged a run that started at this time." } : {}),
  };
  const err = (k: FieldKey) => localErrors[k] ?? serverFields[k];
  const banner = activeError ? getRunErrorCopy(activeError) : null;

  // Move focus to the banner when a server error arrives, so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (banner) bannerRef.current?.focus();
  }, [activeError]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = getRunPreview(values);

  const update = (key: keyof RunLogFormValues, value: string) => {
    if (busy) return;
    const field: FieldKey = key === 'distance_km' ? 'distance_km' : key.startsWith('duration') ? 'duration_seconds' : 'started_at';
    if (localErrors[field]) setLocalErrors({ ...localErrors, [field]: undefined });
    onChange({ ...values, [key]: value });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return; // double-submit lock
    const errs = validateRunLog(values, now ?? new Date());
    setLocalErrors(errs);
    if (hasErrors(errs)) {
      const first = (['distance_km', 'duration_seconds', 'started_at'] as const).find((k) => errs[k]);
      if (first) document.getElementById(ids[first])?.focus();
      return;
    }
    onSubmit(toRunPayload(values));
  };

  return (
    <form noValidate onSubmit={handleSubmit} aria-busy={busy || undefined} className={cx('space-y-5', className)}>
      {banner ? (
        <div ref={bannerRef} tabIndex={-1} className="focus:outline-none">
          <Alert
            tone="error"
            title={banner.title}
            action={
              banner.canRetry ? (
                <Button size="sm" onClick={onTryAgain}>
                  Try again
                </Button>
              ) : undefined
            }
          >
            {banner.body}
          </Alert>
        </div>
      ) : null}

      <fieldset disabled={busy} className="space-y-4">
        <legend className="sr-only">Run details</legend>
        <TextField
          id={ids.distance_km}
          label="Distance"
          required
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="5.25"
          value={values.distance_km}
          onChange={(e) => update('distance_km', e.target.value)}
          error={err('distance_km')}
          hint={`0.1 – 250 km, up to ${RUN_LIMITS.distance_max_decimals} decimals.`}
          trailing={<span className="pr-2 text-xs font-semibold text-slate-400">km</span>}
          className="font-mono"
        />
        <DurationField
          firstInputId={ids.duration_seconds}
          hours={values.duration_h}
          minutes={values.duration_min}
          seconds={values.duration_s}
          onChange={update}
          error={err('duration_seconds')}
          disabled={busy}
        />
        <StartDateTimeField
          firstInputId={ids.started_at}
          date={values.start_date}
          time={values.start_time}
          onChange={update}
          error={err('started_at')}
          disabled={busy}
          now={now}
        />
      </fieldset>

      <RunPreview preview={preview} />

      {phase === 'retrying' ? (
        <Alert tone="warning" title="Connection interrupted. Retrying safely…">
          <span className="flex items-center gap-2">
            <Spinner size="sm" label="" />
            {retryAttempt && maxRetries ? `Attempt ${retryAttempt} of ${maxRetries}. ` : ''}Your run will only be credited once.
          </span>
        </Alert>
      ) : null}

      <div className={cx('grid gap-3', onCancel ? 'grid-cols-2' : 'grid-cols-1')}>
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" loading={busy} loadingText={phase === 'retrying' ? 'Retrying…' : 'Logging run…'}>
          Log run
        </Button>
      </div>

      {onSwitchToLiveRun && !busy ? (
        <div className="text-center">
          <button
            type="button"
            onClick={onSwitchToLiveRun}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-bold text-indigo-700 underline-offset-4 transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0zM15 11a3 3 0 11-6 0 3 3 0 016 0z"
              />
            </svg>
            Track with GPS instead
          </button>
        </div>
      ) : null}
    </form>
  );
}

/* ------------------------------------------------------------------ */

function SuccessView({
  headingRef,
  result,
  onDone,
  onLogAnother,
  className,
}: {
  headingRef: RefObject<HTMLHeadingElement>;
  result: RunLogResult;
  onDone: () => void;
  onLogAnother?: () => void;
  className?: string;
}) {
  // A 200 replay renders exactly like a 201 (S2 UX note 3): the run WAS credited, once.
  return (
    <div className={cx('space-y-5', className)}>
      <div className="space-y-1.5 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600" aria-hidden="true">
          <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h3 ref={headingRef} tabIndex={-1} className="font-mono text-2xl font-extrabold text-emerald-600 focus:outline-none">
          +{formatPoints(result.run.points_awarded)} PTS credited
        </h3>
        <p className="text-xs text-slate-500">Nice run! Your points are already in your balance.</p>
      </div>

      <div className="flex items-baseline justify-between rounded-2xl bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 p-4 text-white">
        <span className="text-xs font-bold uppercase tracking-wider text-indigo-200">New balance</span>
        <span>
          <span className="font-mono text-2xl font-extrabold">{formatPoints(result.balance)}</span>{' '}
          <span className="font-mono text-sm font-bold text-volt-400">PTS</span>
        </span>
      </div>

      <RunSummary run={result.run} />

      <div className={cx('grid gap-3', onLogAnother ? 'grid-cols-2' : 'grid-cols-1')}>
        {onLogAnother ? (
          <Button variant="secondary" onClick={onLogAnother}>
            Log another run
          </Button>
        ) : null}
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}

function OnboardingView({
  headingRef,
  message,
  onDone,
  onCompleteOnboarding,
  className,
}: {
  headingRef: RefObject<HTMLHeadingElement>;
  message?: string;
  onDone: () => void;
  onCompleteOnboarding?: () => void;
  className?: string;
}) {
  return (
    <div className={cx('space-y-5', className)}>
      <div className="space-y-1.5 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600" aria-hidden="true">
          <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>
        <h3 ref={headingRef} tabIndex={-1} className="text-lg font-extrabold text-slate-900 focus:outline-none">
          Finish setting up first
        </h3>
        <p role="alert" className="text-sm leading-relaxed text-slate-600">
          {message ?? 'Please complete onboarding before logging a run.'} No points were awarded.
        </p>
      </div>
      <div className={cx('grid gap-3', onCompleteOnboarding ? 'grid-cols-2' : 'grid-cols-1')}>
        <Button variant={onCompleteOnboarding ? 'secondary' : 'primary'} onClick={onDone}>
          Close
        </Button>
        {onCompleteOnboarding ? <Button onClick={onCompleteOnboarding}>Complete setup</Button> : null}
      </div>
    </div>
  );
}
