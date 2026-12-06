import { formatCountdown } from '../shared/format';
import { useCountdown } from '../shared/useCountdown';

export interface LockoutBannerProps {
  /** Seconds until the lock ends, from the 423 body `retry_after_seconds` (1–900). */
  retrySeconds: number;
  /** Called once when the countdown reaches 0 (re-enable the form). */
  onExpire?: () => void;
}

/**
 * ACCOUNT_LOCKED state (R1.7, AC-1.6): "Try again in mm:ss".
 * The visible timer is aria-live="off" so screen readers are not flooded every second;
 * the static sentence announces the initial wait once.
 * Remount with a new `key` to restart from the same value.
 */
export function LockoutBanner({ retrySeconds, onExpire }: LockoutBannerProps) {
  const remaining = useCountdown(retrySeconds, onExpire);
  const minutes = Math.max(1, Math.ceil(retrySeconds / 60));
  return (
    <div role="alert" className="space-y-1 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-900">
      <div className="flex items-start gap-2.5">
        <svg className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
        </svg>
        <div className="flex-1 text-xs">
          <p className="text-sm font-bold text-rose-800">Account temporarily locked</p>
          <p className="mt-0.5 leading-relaxed text-rose-700">
            Too many failed sign-in attempts. Try again in{' '}
            <span role="timer" aria-live="off" className="rounded bg-rose-100 px-1.5 py-0.5 font-mono font-bold">
              {formatCountdown(remaining)}
            </span>
            .<span className="sr-only"> The lock lasts about {minutes} minutes.</span>
          </p>
        </div>
      </div>
    </div>
  );
}
