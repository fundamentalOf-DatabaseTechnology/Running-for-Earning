import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { useAuth } from '@/lib/auth';
import { getActivityStatus, type ActivityType, type RunProcessingStatus } from '@/services/api';

/**
 * Tracks runs that have been submitted but not yet settled.
 *
 * Submitting a run is asynchronous: POST /api/activities answers 202 and the
 * points arrive later. The Log Run screen closes immediately (it must not block
 * on the pipeline), so the knowledge of "this run is still being validated" has
 * to live above both screens — hence a provider rather than local state.
 *
 * Polling lives here too, so a run keeps being tracked even if the user navigates
 * away from the screen that submitted it.
 */

/** Statuses that mean "wait longer"; everything else is final. */
const SETTLED: RunProcessingStatus[] = ['completed', 'rejected', 'failed'];

const POLL_INTERVAL_MS = 3000;
/** Spec'd ceiling: stop chasing a run rather than polling forever. */
const MAX_POLL_MS = 30000;

export type RunOutcome = {
  activityId: string;
  activityType: ActivityType;
  status: RunProcessingStatus;
  earnedPoints: number;
  /** Completed sprint whose points were suppressed by the daily cap. */
  capped: boolean;
  rejectionReason: string | null;
};

type RunStatusContextValue = {
  /** Activity ids still awaiting a verdict. */
  pending: string[];
  /** The next outcome to show, oldest first; `null` when there is nothing to show. */
  outcome: RunOutcome | null;
  dismissOutcome: () => void;
  /** Registers a freshly submitted run and starts polling it. */
  trackRun: (activityId: string) => void;
  /** Bumped whenever a run settles, so screens know to refetch. */
  revision: number;
};

const RunStatusContext = createContext<RunStatusContextValue | undefined>(undefined);

export function RunStatusProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth();

  const [pending, setPending] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<RunOutcome[]>([]);
  const [revision, setRevision] = useState(0);

  // When each run first entered the queue, for the 30s ceiling. A ref because
  // changing it must not re-render or re-arm the poll.
  const startedAt = useRef(new Map<string, number>());

  const trackRun = useCallback((activityId: string) => {
    if (!activityId) return;

    startedAt.current.set(activityId, Date.now());
    setPending((previous) =>
      previous.includes(activityId) ? previous : [...previous, activityId]
    );
  }, []);

  const dismissOutcome = useCallback(() => {
    setOutcomes((previous) => previous.slice(1));
  }, []);

  useEffect(() => {
    if (pending.length === 0) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const resolve = (id: string, outcome: RunOutcome | null) => {
      startedAt.current.delete(id);
      setPending((previous) => previous.filter((entry) => entry !== id));
      if (outcome) {
        setOutcomes((previous) => [...previous, outcome]);
        setRevision((value) => value + 1);
      }
    };

    const pollOnce = async () => {
      const settled: RunOutcome[] = [];
      // A run whose broker never answers must not be polled for ever.
      const expired: string[] = [];

      await Promise.all(
        pending.map(async (id) => {
          const tooOld = () => Date.now() - (startedAt.current.get(id) ?? Date.now()) > MAX_POLL_MS;

          try {
            const result = await getActivityStatus(token, id);

            if (SETTLED.includes(result.status)) {
              settled.push({
                activityId: id,
                activityType: result.activityType === 'sprint' ? 'sprint' : 'run',
                status: result.status,
                earnedPoints: result.earnedPoints ?? 0,
                capped: Boolean(result.capped),
                rejectionReason: result.rejectionReason ?? null,
              });
            } else if (tooOld()) {
              expired.push(id);
            }
          } catch {
            // A transient failure is retried; a permanent one is dropped at the
            // deadline rather than spinning on it.
            if (tooOld()) expired.push(id);
          }
        })
      );

      if (cancelled) return;

      for (const outcome of settled) resolve(outcome.activityId, outcome);
      for (const id of expired) resolve(id, null);
    };

    const tick = async () => {
      await pollOnce();
      if (cancelled) return;
      // Only keep going while something is still outstanding.
      timer = setTimeout(tick, POLL_INTERVAL_MS);
    };

    // First check after one interval: a run is never settled in the same instant
    // it was submitted, so polling immediately would only burn a request.
    timer = setTimeout(tick, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [pending, token]);

  const value = useMemo<RunStatusContextValue>(
    () => ({
      pending,
      outcome: outcomes[0] ?? null,
      dismissOutcome,
      trackRun,
      revision,
    }),
    [pending, outcomes, dismissOutcome, trackRun, revision]
  );

  return <RunStatusContext.Provider value={value}>{children}</RunStatusContext.Provider>;
}

export function useRunStatus(): RunStatusContextValue {
  const context = useContext(RunStatusContext);
  if (!context) {
    throw new Error('useRunStatus must be used inside a RunStatusProvider');
  }
  return context;
}
