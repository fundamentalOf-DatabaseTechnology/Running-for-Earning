/**
 * Sprint 5 E12 (D12.9): loads one run (GET /api/runs/:id, owner-scoped on the server) and drives the presentational
 * `RunDetailModal`. Status mapping: in flight → 'loading'; 200 → 'ready'; 404 RUN_NOT_FOUND → error 'not-found'
 * (Close only); network / 5xx / anything else → error 'generic' (Try again refetches). A 401 goes through `api()`'s
 * session-expired handler like every other guarded call. Responses for an older `runId` (or an older attempt) are
 * ignored.
 *
 * Loaded lazily by `DashboardView` (default export), so this file and `RunDetailModal` are not in the entry chunk.
 * Leaflet stays out of the entry chunk too: `RunRouteMap` is imported ONLY through `React.lazy` and rendered (inside
 * `<Suspense>`) only for a run with a route, so a no-route run never downloads the map chunk or requests tiles.
 */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { RunDetailModal, RunRouteMapFallback, type RunDetail, type RunDetailErrorKind, type RunDetailStatus } from '../components';
import { api, ApiFailure } from '../api';

// Never import RunRouteMap statically: it imports leaflet + react-leaflet + leaflet.css (AC-12.D2).
const RunRouteMap = lazy(() => import('../components/Runs/RunRouteMap'));

export interface RunDetailContainerProps {
  /** The run to show; `null` closes the modal. */
  runId: number | null;
  onClose: () => void;
}

export function RunDetailContainer({ runId, onClose }: RunDetailContainerProps) {
  const [status, setStatus] = useState<RunDetailStatus>('loading');
  const [run, setRun] = useState<RunDetail | null>(null);
  const [errorKind, setErrorKind] = useState<RunDetailErrorKind | null>(null);
  const reqRef = useRef(0);

  const load = useCallback(async (id: number) => {
    const req = ++reqRef.current;
    setStatus('loading');
    setRun(null);
    setErrorKind(null);
    try {
      const { data } = await api<{ run: RunDetail }>(`/api/runs/${encodeURIComponent(String(id))}`);
      if (req !== reqRef.current) return;
      if (!data || typeof data !== 'object' || !data.run || data.run.id !== id) throw new Error('Unexpected run response');
      setRun(data.run);
      setStatus('ready');
    } catch (err) {
      if (req !== reqRef.current) return;
      setErrorKind(err instanceof ApiFailure && err.status === 404 ? 'not-found' : 'generic');
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    if (runId == null) {
      // Closing drops any response still in flight and clears the old run, so a re-open never flashes it.
      reqRef.current += 1;
      setStatus('loading');
      setRun(null);
      setErrorKind(null);
      return;
    }
    void load(runId);
  }, [runId, load]);

  // Unmount: late responses must not set state.
  useEffect(
    () => () => {
      reqRef.current += 1;
    },
    [],
  );

  const route = status === 'ready' && run?.has_route && run.route_data && run.route_data.length > 0 ? run.route_data : null;

  return (
    <RunDetailModal
      open={runId != null}
      status={status}
      run={run}
      errorKind={errorKind}
      mapSlot={
        route ? (
          <Suspense fallback={<RunRouteMapFallback />}>
            <RunRouteMap route={route} />
          </Suspense>
        ) : null
      }
      onClose={onClose}
      onRetry={() => {
        if (runId != null) void load(runId);
      }}
    />
  );
}

export default RunDetailContainer;
