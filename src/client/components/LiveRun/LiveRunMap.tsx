/**
 * Sprint 4 E9 live-run map (R9.21, UX note 7). THIS MODULE IMPORTS LEAFLET.
 *
 * Load it ONLY lazily, never from `components/index.ts` (only its props type is re-exported there):
 *   const LiveRunMap = lazy(() => import('../components/LiveRun/LiveRunMap'));
 *   <Suspense fallback={<LiveRunMapFallback />}><LiveRunMap … /></Suspense>   → LiveRunScreen `mapSlot`
 *
 * It owns the Leaflet CSS import and the Vite default-icon fix (D9.6). The runner's position is drawn as a
 * CircleMarker (no PNG needed), but the default icon is fixed anyway so any future `<Marker>` works under Vite.
 */
import 'leaflet/dist/leaflet.css';
import { Icon } from 'leaflet';
import iconRetinaUrl from 'leaflet/dist/images/marker-icon-2x.png';
import iconUrl from 'leaflet/dist/images/marker-icon.png';
import shadowUrl from 'leaflet/dist/images/marker-shadow.png';
import { useEffect, useMemo, useRef } from 'react';
import { Circle, CircleMarker, MapContainer, Polyline, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import { LIVE_RUN, MAP_TILES } from '../constants';
import { cx } from '../shared/cx';
import type { LatLngTuple, LiveRunPosition } from '../types';

// Vite fix: Leaflet resolves its default icon URLs at runtime from the CSS path, which breaks after bundling.
delete (Icon.Default.prototype as unknown as { _getIconUrl?: unknown })._getIconUrl;
Icon.Default.mergeOptions({ iconRetinaUrl, iconUrl, shadowUrl });

export interface LiveRunMapProps {
  /** Accepted track points (R9.8/R9.9 output), oldest first. In memory only. */
  track: LatLngTuple[];
  /** Latest fix (accepted or not) for the marker and accuracy circle. `null` before the first fix → world view. */
  position: LiveRunPosition | null;
  /** True: the map keeps the runner centred. The container sets it false after `onUserPan`, true after `onRecenter`. */
  follow: boolean;
  /** The user dragged or zoomed the map by hand. Container: set `follow` to false. */
  onUserPan: () => void;
  /** "Re-center" tapped (shown only while `follow` is false). Container: set `follow` to true. */
  onRecenter: () => void;
  /** Defaults to `MAP_TILES.url` (https OSM). */
  tileUrl?: string;
  /** Defaults to `MAP_TILES.attribution`. Must stay visible (OSM policy). */
  attribution?: string;
  className?: string;
}

/** R9.21: beyond 20 000 points keep only every 5th extra point (+ the last), so the polyline stays light. */
function thinTrack(track: LatLngTuple[]): LatLngTuple[] {
  const full = LIVE_RUN.polyline_full_points;
  if (track.length <= full) return track;
  const out = track.slice(0, full);
  for (let i = full; i < track.length; i += LIVE_RUN.polyline_thin_step) out.push(track[i]);
  const last = track[track.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

/** Keeps the runner centred while `follow` is true and reports manual pans/zooms. */
function FollowController({ position, follow, onUserPan }: Pick<LiveRunMapProps, 'position' | 'follow' | 'onUserPan'>) {
  const map = useMap();
  // True while WE move the map, so our own setView does not count as a user pan.
  const programmatic = useRef(false);
  const onUserPanRef = useRef(onUserPan);
  onUserPanRef.current = onUserPan;

  useMapEvents({
    dragstart: () => onUserPanRef.current(),
    zoomstart: () => {
      if (!programmatic.current) onUserPanRef.current();
    },
    moveend: () => {
      programmatic.current = false;
    },
  });

  const lat = position?.lat;
  const lng = position?.lng;
  useEffect(() => {
    if (!follow || lat == null || lng == null) return;
    const zoom = Math.max(map.getZoom(), LIVE_RUN.follow_zoom);
    programmatic.current = true;
    map.setView([lat, lng], zoom, { animate: true });
  }, [map, follow, lat, lng]);

  return null;
}

export function LiveRunMap({
  track,
  position,
  follow,
  onUserPan,
  onRecenter,
  tileUrl = MAP_TILES.url,
  attribution = MAP_TILES.attribution,
  className,
}: LiveRunMapProps) {
  const positions = useMemo(() => thinTrack(track), [track]);
  // MapContainer's center/zoom are initial values only; FollowController moves the map afterwards.
  const initialCenter: [number, number] = position
    ? [position.lat, position.lng]
    : [LIVE_RUN.world_center[0], LIVE_RUN.world_center[1]];
  const initialZoom = position ? LIVE_RUN.follow_zoom : LIVE_RUN.world_zoom;

  return (
    <div className={cx('relative h-full w-full overflow-hidden bg-slate-200', className)} data-testid="live-run-map">
      <MapContainer
        center={initialCenter}
        zoom={initialZoom}
        maxZoom={MAP_TILES.maxZoom}
        zoomControl={false}
        keyboard={false}
        attributionControl
        className="h-full w-full"
      >
        <TileLayer url={tileUrl} attribution={attribution} maxZoom={MAP_TILES.maxZoom} />
        {positions.length > 1 ? (
          <Polyline positions={positions} pathOptions={{ color: '#4f46e5', weight: 5, opacity: 0.9, lineCap: 'round', lineJoin: 'round' }} />
        ) : null}
        {position ? (
          <>
            <Circle
              center={[position.lat, position.lng]}
              radius={Math.max(0, position.accuracyM)}
              pathOptions={{ color: '#6366f1', weight: 1, fillColor: '#6366f1', fillOpacity: 0.12 }}
              interactive={false}
            />
            <CircleMarker
              center={[position.lat, position.lng]}
              radius={8}
              pathOptions={{ color: '#ffffff', weight: 3, fillColor: '#4f46e5', fillOpacity: 1 }}
              interactive={false}
            />
          </>
        ) : null}
        <FollowController position={position} follow={follow} onUserPan={onUserPan} />
      </MapContainer>

      {!position ? (
        <div className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center">
          <span className="rounded-full bg-slate-950/80 px-4 py-2 text-sm font-bold text-white shadow-lg">Finding GPS…</span>
        </div>
      ) : null}

      {!follow && position ? (
        <button
          type="button"
          onClick={onRecenter}
          className="absolute bottom-8 right-3 z-[500] inline-flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-indigo-700 shadow-lg transition hover:bg-indigo-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path strokeLinecap="round" d="M12 2v3m0 14v3M2 12h3m14 0h3" />
          </svg>
          Re-center
        </button>
      ) : null}
    </div>
  );
}

/** Default export for `React.lazy(() => import('…/LiveRun/LiveRunMap'))`. */
export default LiveRunMap;
