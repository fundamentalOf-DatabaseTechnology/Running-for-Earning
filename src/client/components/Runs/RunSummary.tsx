import type { ReactNode } from 'react';
import { cx } from '../shared/cx';
import { formatDateTime, formatDistanceKm, formatDuration, formatPace, formatSpeedKmh } from '../shared/format';
import type { LoggedRun } from '../types';

export interface RunSummaryProps {
  /** `run` from the POST /api/runs response (201 or 200 replay). */
  run: Pick<LoggedRun, 'distance_km' | 'duration_seconds' | 'started_at'>;
  className?: string;
}

/** Read-only run summary: distance, duration, start (local time), average speed and pace. */
export function RunSummary({ run, className }: RunSummaryProps) {
  const distance_m = Math.round(run.distance_km * 1000);
  const speed = Math.round((distance_m * 360) / run.duration_seconds) / 100;
  const pace = Math.round((run.duration_seconds * 1000) / distance_m);
  return (
    <dl className={cx('grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm', className)}>
      <Item label="Distance" value={formatDistanceKm(run.distance_km)} />
      <Item label="Duration" value={formatDuration(run.duration_seconds)} />
      <Item label="Started" value={formatDateTime(run.started_at)} wide />
      <Item label="Avg speed" value={formatSpeedKmh(speed)} />
      <Item label="Pace" value={formatPace(pace)} />
    </dl>
  );
}

function Item({ label, value, wide = false }: { label: string; value: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2' : undefined}>
      <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</dt>
      <dd className="font-mono font-bold text-slate-900">{value}</dd>
    </div>
  );
}
