import { RUN_LIMITS } from '../constants';
import { Button } from '../shared/Button';

export interface WeeklyGoalProgressProps {
  weekly_goal_km: number | null;
  /** `weekly_goal_progress_pct` from GET /profile. Still a 0 placeholder in Sprint 2 (S2-Q-6). */
  progress_pct: number;
  /**
   * Sprint 2 dashboard entry point: shows a "Log a run" button in the goal card header
   * (the Mock's "Log Sample 5km Run" position). Opens `LogRunModal`. Omit to hide.
   */
  onLogRun?: () => void;
  /**
   * Sprint 4 E9: primary "Start GPS run" next to "Log a run" (opens `LiveRunScreen`). Omit to hide.
   * When both are set, "Log a run" becomes the secondary action.
   */
  onStartLiveRun?: () => void;
}

const PLUS_ICON = (
  <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
  </svg>
);

const PIN_ICON = (
  <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0zM15 11a3 3 0 11-6 0 3 3 0 016 0z"
    />
  </svg>
);

/** R3.7: Weekly goal progress as a 0% placeholder. Shows no fake km totals. */
export function WeeklyGoalProgress({ weekly_goal_km, progress_pct, onLogRun, onStartLiveRun }: WeeklyGoalProgressProps) {
  const pct = Math.min(100, Math.max(0, Math.round(progress_pct)));
  return (
    <div className="space-y-3 rounded-2xl border border-slate-200/80 bg-slate-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Weekly running goal</span>
          <p className="font-mono text-sm font-extrabold text-slate-900">
            {pct}%{weekly_goal_km != null ? <span className="font-sans font-semibold text-slate-500"> of {weekly_goal_km} km</span> : null}
          </p>
        </div>
        {onStartLiveRun ? (
          <div className="flex flex-wrap items-center gap-2">
            {onLogRun ? (
              <Button size="md" variant="secondary" onClick={onLogRun} leftIcon={PLUS_ICON}>
                Log a run
              </Button>
            ) : null}
            <Button size="md" onClick={onStartLiveRun} leftIcon={PIN_ICON}>
              Start GPS run
            </Button>
          </div>
        ) : onLogRun ? (
          <Button size="sm" onClick={onLogRun} leftIcon={PLUS_ICON}>
            Log a run
          </Button>
        ) : null}
      </div>
      <div
        role="progressbar"
        aria-label="Weekly goal progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-3 w-full overflow-hidden rounded-full bg-slate-200"
      >
        <div className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-violet-500 transition-all duration-500" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-slate-500">
        {onLogRun
          ? `Every logged run earns ${RUN_LIMITS.points_per_km} PTS per km. Weekly progress from your runs is coming soon.`
          : 'Run tracking is coming soon. Your progress will appear here once runs sync.'}
      </p>
    </div>
  );
}
