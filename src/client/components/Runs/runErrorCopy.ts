import { RUN_LIMITS } from '../constants';
import { formatSpeedKmh } from '../shared/format';
import type { RunLogError } from '../types';

export interface RunErrorCopy {
  title: string;
  body: string;
  /** Show "Try again" (the container resends the SAME payload with the SAME idempotency key). */
  canRetry: boolean;
}

const NO_POINTS = 'No points were awarded.';
const SAFE_RETRY = 'Trying again is safe: this run will only be credited once.';

/**
 * Banner copy for POST /api/runs errors shown inside the form.
 * Returns null for VALIDATION_ERROR with `fields` (shown inline) and for ONBOARDING_INCOMPLETE
 * (which has its own view). Messages follow the codes Dev implemented in src/server/runs.ts.
 */
export function getRunErrorCopy(error: RunLogError): RunErrorCopy | null {
  switch (error.code) {
    case 'VALIDATION_ERROR':
      return error.fields && Object.values(error.fields).some(Boolean)
        ? null
        : { title: 'Please check your run details.', body: error.error ?? NO_POINTS, canRetry: false };
    case 'ONBOARDING_INCOMPLETE':
      return null;
    case 'SPEED_LIMIT_EXCEEDED': {
      const max = error.max_speed_kmh ?? RUN_LIMITS.max_speed_kmh;
      const speed =
        typeof error.speed_kmh === 'number'
          ? error.speed_kmh > max
            ? formatSpeedKmh(error.speed_kmh)
            : `just over ${max} km/h`
          : `over ${max} km/h`;
      return {
        title: `Run not credited: faster than ${max} km/h`,
        body: `Your average speed was ${speed}. The limit is ${max} km/h. ${NO_POINTS} Check the distance and duration, then submit again.`,
        canRetry: false,
      };
    }
    case 'RUN_ALREADY_LOGGED':
      return {
        title: 'Run already logged',
        body: `You've already logged a run that started at this time. ${NO_POINTS} If this is a different run, change the start time.`,
        canRetry: false,
      };
    case 'ROLLED_BACK':
      return {
        title: "Your run wasn't saved",
        body: `We hit a problem and safely rolled everything back. ${NO_POINTS} ${SAFE_RETRY}`,
        canRetry: true,
      };
    case 'NETWORK_ERROR':
      // Do NOT say "no points were awarded": the request may have committed before the connection dropped.
      return {
        title: "We couldn't confirm your run",
        body: `The connection dropped before we heard back. ${SAFE_RETRY}`,
        canRetry: true,
      };
    case 'INTERNAL_ERROR':
    case 'MALFORMED_JSON':
      return {
        title: 'Something went wrong on our side',
        body: `We couldn't log this run. ${SAFE_RETRY}`,
        canRetry: true,
      };
    case 'UNAUTHENTICATED':
      return { title: 'Your session has expired', body: `Please sign in again. ${NO_POINTS}`, canRetry: false };
    case 'IDEMPOTENCY_KEY_MISMATCH':
    case 'IDEMPOTENCY_KEY_REQUIRED':
    case 'IDEMPOTENCY_KEY_INVALID':
    default:
      return {
        title: 'Something went wrong',
        body: `We couldn't log this run. ${NO_POINTS} Check your run and submit again.`,
        canRetry: false,
      };
  }
}
