import { Button } from '../shared/Button';
import { getInitial } from '../shared/format';
import type { User } from '../types';
import { WeeklyGoalProgress } from './WeeklyGoalProgress';

export interface ProfileHeaderProps {
  user: Pick<User, 'display_name' | 'email' | 'height_cm' | 'weight_kg' | 'weekly_goal_km'>;
  /** `weekly_goal_progress_pct` from GET /profile (0 placeholder). */
  weekly_goal_progress_pct: number;
  onEditProfile: () => void;
  /** Sprint 2: "Log a run" in the weekly-goal card (opens `LogRunModal`). Omit to hide. */
  onLogRun?: () => void;
  /** Sprint 4 E9: "Start GPS run" in the weekly-goal card (opens `LiveRunScreen`). Omit to hide. */
  onStartLiveRun?: () => void;
}

/** R3.7 profile card: avatar initial, name, email, body stats, Edit Profile, weekly goal placeholder. */
export function ProfileHeader({ user, weekly_goal_progress_pct, onEditProfile, onLogRun, onStartLiveRun }: ProfileHeaderProps) {
  const stats = [user.height_cm != null ? `${user.height_cm} cm` : null, user.weight_kg != null ? `${user.weight_kg} kg` : null].filter(Boolean);
  return (
    <section aria-label="Profile" className="flex flex-col justify-between space-y-5 rounded-3xl border border-slate-200/90 bg-white p-6 shadow-sm">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 items-center gap-4">
          <div
            className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-600 text-xl font-extrabold text-white shadow-md shadow-indigo-200"
            aria-hidden="true"
          >
            {getInitial(user.display_name)}
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-extrabold text-slate-900">{user.display_name}</h1>
            <p className="truncate text-sm text-slate-500">{user.email}</p>
            {stats.length ? <p className="mt-1 font-mono text-xs text-slate-400">{stats.join(' • ')}</p> : null}
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={onEditProfile} className="self-start sm:self-center">
          Edit Profile
        </Button>
      </div>
      <WeeklyGoalProgress weekly_goal_km={user.weekly_goal_km} progress_pct={weekly_goal_progress_pct} onLogRun={onLogRun} onStartLiveRun={onStartLiveRun} />
    </section>
  );
}
