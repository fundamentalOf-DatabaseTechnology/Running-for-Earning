export interface WeeklyGoalProgressProps {
  weekly_goal_km: number | null;
  /** `weekly_goal_progress_pct` from GET /profile. Always 0 in Sprint 1 (placeholder, Q-24). */
  progress_pct: number;
}

/** R3.7: Weekly goal progress as a 0% placeholder. Shows no fake km totals. */
export function WeeklyGoalProgress({ weekly_goal_km, progress_pct }: WeeklyGoalProgressProps) {
  const pct = Math.min(100, Math.max(0, Math.round(progress_pct)));
  return (
    <div className="space-y-3 rounded-2xl border border-slate-200/80 bg-slate-50 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Weekly running goal</span>
        <span className="font-mono text-sm font-extrabold text-slate-900">
          {pct}%{weekly_goal_km != null ? <span className="font-sans font-semibold text-slate-500"> of {weekly_goal_km} km</span> : null}
        </span>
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
      <p className="text-xs text-slate-500">Run tracking is coming soon. Your progress will appear here once runs sync.</p>
    </div>
  );
}
