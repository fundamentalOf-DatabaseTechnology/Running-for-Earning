import { RUN_LIMITS } from '../constants';
import { Alert } from '../shared/Alert';
import { cx } from '../shared/cx';
import { formatPace, formatPoints, formatSpeedKmh } from '../shared/format';
import type { RunPreviewData } from '../shared/validation';

export interface RunPreviewProps {
  /** From `getRunPreview(values)`. */
  preview: RunPreviewData;
  className?: string;
}

/**
 * S2 UX note 2: live preview of average speed, pace and "You'll earn N PTS" (N = floor(distance_m / 50)).
 * When the preview speed is strictly above 25 km/h an inline warning says the run will be rejected;
 * the submit button stays enabled (the server decides, R6.13).
 */
export function RunPreview({ preview, className }: RunPreviewProps) {
  const { points, speed_kmh, pace_seconds_per_km, exceedsSpeedLimit } = preview;
  return (
    <div className={cx('space-y-3', className)}>
      {/* Not a live region (it would announce every keystroke); the warning below is role="status". */}
      <div
        role="group"
        aria-label="Run preview"
        className="grid grid-cols-3 divide-x divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 text-center"
      >
        <PreviewStat label="Avg speed" value={speed_kmh == null ? '—' : formatSpeedKmh(speed_kmh)} tone={exceedsSpeedLimit ? 'danger' : 'default'} />
        <PreviewStat label="Pace" value={pace_seconds_per_km == null ? '—' : formatPace(pace_seconds_per_km)} />
        <PreviewStat
          label="You'll earn"
          value={points == null ? '—' : exceedsSpeedLimit ? '0 PTS' : `${formatPoints(points)} PTS`}
          tone={points == null || exceedsSpeedLimit ? 'default' : 'earn'}
        />
      </div>
      {exceedsSpeedLimit && speed_kmh != null ? (
        <Alert tone="warning" title={`That's faster than ${RUN_LIMITS.max_speed_kmh} km/h`}>
          An average of {formatSpeedKmh(speed_kmh)} is above the {RUN_LIMITS.max_speed_kmh} km/h limit, so this run will be rejected and no
          points will be awarded. Check the distance and duration.
        </Alert>
      ) : (
        <p className="text-xs text-slate-500">
          {RUN_LIMITS.points_per_km} PTS per km, rounded down to the nearest {RUN_LIMITS.metres_per_point} m. Runs faster than{' '}
          {RUN_LIMITS.max_speed_kmh} km/h aren't credited.
        </p>
      )}
    </div>
  );
}

function PreviewStat({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'earn' | 'danger' }) {
  return (
    <div className="px-2 py-3">
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</p>
      <p
        className={cx(
          'mt-1 font-mono text-sm font-extrabold sm:text-base',
          tone === 'earn' && 'text-emerald-600',
          tone === 'danger' && 'text-rose-600',
          tone === 'default' && 'text-slate-900',
        )}
      >
        {value}
      </p>
    </div>
  );
}
