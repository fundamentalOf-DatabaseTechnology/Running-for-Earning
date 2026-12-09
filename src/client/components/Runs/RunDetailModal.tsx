import type { ReactNode } from 'react';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { MapIcon } from '../shared/MapIcon';
import { Modal } from '../shared/Modal';
import { Spinner } from '../shared/Spinner';
import { cx } from '../shared/cx';
import { formatDate, formatDateTime, formatDistanceKm, formatDuration, formatPace, formatPoints } from '../shared/format';
import type { RunDetail, RunDetailErrorKind, RunDetailStatus } from '../types';

/**
 * Sprint 5 E12 run detail (UX deliverables 1–3, 6). Presentational only: no fetch, no Leaflet, nothing from
 * `views/` or `api.ts`. The container (`RunDetailContainer`, D12.9) fetches GET /api/runs/:id and injects the lazily
 * loaded `RunRouteMap` through `mapSlot` (only when `run.has_route`). Built on `shared/Modal`, so Escape, the X,
 * the backdrop and the Sprint 4 Android back handling close it, and focus returns to the opener (the ledger row).
 */
export interface RunDetailModalProps {
  open: boolean;
  status: RunDetailStatus;
  /** GET /api/runs/:id → `run`. Read when `status` is 'ready'. */
  run: RunDetail | null;
  /** Read when `status` is 'error'. `null` there is treated as 'generic'. */
  errorKind: RunDetailErrorKind | null;
  /**
   * `<Suspense fallback={<RunRouteMapFallback />}><RunRouteMap route={run.route_data} /></Suspense>` when the run
   * has a route, `null` otherwise. Rendered ONLY in `ready` with a route (AC-12.U2).
   */
  mapSlot: ReactNode;
  /** X, Escape, backdrop, Android back and the footer Close. */
  onClose: () => void;
  /** "Try again" (only offered for errorKind 'generic'): refetch. */
  onRetry: () => void;
}

/** Copy (exported so tests and the handoff stay in sync). */
export const RUN_DETAIL_COPY = {
  loadingTitle: 'Loading run…',
  readyTitlePrefix: 'Run on',
  noRouteTitle: 'No route map for this run',
  noRouteBody:
    "Routes are saved only for runs tracked with GPS in the latest version of the app. Manually logged and older runs don't have a map.",
  notFoundTitle: "This run isn't available.",
  notFoundBody: "We couldn't find this run in your account.",
  genericTitle: "We couldn't load this run.",
  genericBody: 'Check your connection and try again. Your points are safe.',
  mapLabel: 'Route map',
} as const;

/** Map-area skeleton; also the `<Suspense>` fallback for the lazy `RunRouteMap`. Leaflet-free. */
export function RunRouteMapFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-slate-200 text-sm font-bold text-slate-600">
      <Spinner size="sm" label="" className="mr-2" />
      Loading map…
    </div>
  );
}

const MAP_AREA = 'h-[45dvh] min-h-[240px] max-h-[28rem] w-full overflow-hidden rounded-2xl';

export function RunDetailModal({ open, status, run, errorKind, mapSlot, onClose, onRetry }: RunDetailModalProps) {
  // 'ready' without a run is a container bug; show the generic error instead of an empty modal.
  let view: 'loading' | 'ready' | 'not-found' | 'generic';
  if (status === 'loading') view = 'loading';
  else if (status === 'ready' && run) view = 'ready';
  else if (status === 'error' && errorKind === 'not-found') view = 'not-found';
  else view = 'generic';

  const closeButton = (
    <Button variant="secondary" fullWidth onClick={onClose}>
      Close
    </Button>
  );

  let title: ReactNode = RUN_DETAIL_COPY.genericTitle;
  let body: ReactNode = null;
  let footer: ReactNode = closeButton;

  switch (view) {
    case 'loading':
      title = RUN_DETAIL_COPY.loadingTitle;
      body = (
        <div aria-busy="true" className="space-y-5" data-testid="run-detail-loading">
          <div aria-hidden="true" className={cx(MAP_AREA, 'animate-pulse bg-slate-100')} />
          <StatsSkeleton />
        </div>
      );
      break;

    case 'ready': {
      const r = run as RunDetail;
      const hasRoute = r.has_route && r.route_data != null;
      title = `${RUN_DETAIL_COPY.readyTitlePrefix} ${formatDate(r.started_at)}`;
      body = (
        <>
          {hasRoute ? (
            // Visual only (UX note 6): the stats panel below is the accessible content.
            <div aria-hidden="true" className={cx(MAP_AREA, 'relative isolate bg-slate-200')} data-testid="run-detail-map">
              {mapSlot}
            </div>
          ) : null}
          <RunStatsPanel run={r} />
          {!hasRoute ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50">
              <EmptyState icon={<MapIcon className="h-6 w-6" />} title={RUN_DETAIL_COPY.noRouteTitle} description={RUN_DETAIL_COPY.noRouteBody} />
            </div>
          ) : null}
        </>
      );
      break;
    }

    case 'not-found':
      title = RUN_DETAIL_COPY.notFoundTitle;
      body = <p className="text-sm text-slate-600">{RUN_DETAIL_COPY.notFoundBody}</p>;
      break;

    case 'generic':
      title = RUN_DETAIL_COPY.genericTitle;
      body = (
        <p role="alert" className="text-sm text-slate-600">
          {RUN_DETAIL_COPY.genericBody}
        </p>
      );
      footer = (
        <div className="grid grid-cols-2 gap-3">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button onClick={onRetry}>Try again</Button>
        </div>
      );
      break;
  }

  return (
    <Modal open={open} onClose={onClose} title={title} footer={footer} size="lg">
      {body}
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Stats                                                               */
/* ------------------------------------------------------------------ */

export interface RunStatsPanelProps {
  run: Pick<RunDetail, 'started_at' | 'distance_km' | 'duration_seconds' | 'points_awarded'>;
  className?: string;
}

/** Start (local time), distance, duration, average pace (hidden under 0.1 km) and "+N PTS". */
export function RunStatsPanel({ run, className }: RunStatsPanelProps) {
  const showPace = run.distance_km >= 0.1 && run.duration_seconds > 0;
  const pace = showPace ? Math.round(run.duration_seconds / run.distance_km) : 0;
  return (
    <dl
      aria-label="Run stats"
      className={cx('grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm', className)}
    >
      <Stat label="Started" value={<time dateTime={run.started_at}>{formatDateTime(run.started_at)}</time>} wide />
      <Stat label="Distance" value={formatDistanceKm(run.distance_km)} />
      <Stat label="Duration" value={formatDuration(run.duration_seconds)} />
      {showPace ? <Stat label="Avg pace" value={formatPace(pace)} /> : null}
      <Stat label="Points" value={<span className="text-emerald-600">+{formatPoints(run.points_awarded)} PTS</span>} />
    </dl>
  );
}

function Stat({ label, value, wide = false }: { label: string; value: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2' : undefined}>
      <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</dt>
      <dd className="font-mono font-bold text-slate-900">{value}</dd>
    </div>
  );
}

function StatsSkeleton() {
  return (
    <div aria-hidden="true" className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className={cx('block space-y-1.5', i === 0 && 'col-span-2')}>
          <span className="block h-2.5 w-12 animate-pulse rounded bg-slate-200" />
          <span className="block h-4 w-24 animate-pulse rounded bg-slate-200" />
        </span>
      ))}
    </div>
  );
}
