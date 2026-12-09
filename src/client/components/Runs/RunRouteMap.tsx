/**
 * Sprint 5 E12 historical route map (R12.12, UX deliverable 4). THIS MODULE IMPORTS LEAFLET.
 *
 * Load it ONLY lazily, never from `components/index.ts` (only its props type is re-exported there):
 *   const RunRouteMap = lazy(() => import('../components/Runs/RunRouteMap'));
 *   <Suspense fallback={<RunRouteMapFallback />}><RunRouteMap route={run.route_data} /></Suspense>  → RunDetailModal `mapSlot`
 * Render it only when `run.has_route` (a no-route run must not load this chunk or request tiles).
 *
 * Start / Finish are CircleMarkers (no PNG icons, so the Vite default-icon fix is not needed here) with permanent
 * text tooltips, so colour is never the only signal. The map is decorative for assistive tech: RunDetailModal wraps
 * it in `aria-hidden`, and this component takes its links (attribution) out of the tab order.
 */
import 'leaflet/dist/leaflet.css';
import { useEffect, useMemo } from 'react';
import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip, useMap } from 'react-leaflet';
import { MAP_TILES, RUN_ROUTE_MAP } from '../constants';
import { cx } from '../shared/cx';
import type { LatLngTuple, RunRoutePoint } from '../types';

export interface RunRouteMapProps {
  /** `run.route_data` from GET /api/runs/:id, oldest first (2 … 2 000 points). */
  route: RunRoutePoint[];
  /** Defaults to `MAP_TILES.url` (https OSM). */
  tileUrl?: string;
  /** Defaults to `MAP_TILES.attribution`. Must stay visible (OSM policy). */
  attribution?: string;
  className?: string;
}

/** [[south, west], [north, east]] of the route. */
function routeBounds(points: LatLngTuple[]): [LatLngTuple, LatLngTuple] {
  let minLat = Infinity;
  let minLng = Infinity;
  let maxLat = -Infinity;
  let maxLng = -Infinity;
  for (const [lat, lng] of points) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  return [
    [minLat, minLng],
    [maxLat, maxLng],
  ];
}

/**
 * The map sits inside an aria-hidden wrapper, so nothing in it may be keyboard-focusable. With `keyboard={false}` and
 * `zoomControl={false}` the only focusable elements left are the attribution links; they stay visible and clickable.
 */
function UnfocusableLinks() {
  const map = useMap();
  useEffect(() => {
    const apply = () => {
      map
        .getContainer()
        .querySelectorAll('a')
        .forEach((a) => a.setAttribute('tabindex', '-1'));
    };
    apply();
    map.on('layeradd', apply);
    return () => {
      map.off('layeradd', apply);
    };
  }, [map]);
  return null;
}

export function RunRouteMap({ route, tileUrl = MAP_TILES.url, attribution = MAP_TILES.attribution, className }: RunRouteMapProps) {
  const positions = useMemo<LatLngTuple[]>(() => route.map((p) => [p.lat, p.lng]), [route]);
  const bounds = useMemo(() => (positions.length > 0 ? routeBounds(positions) : null), [positions]);

  if (!bounds) {
    // Defensive: the container only mounts this map for has_route runs (≥ 2 points, R12.2).
    return <div className={cx('h-full w-full bg-slate-200', className)} data-testid="run-route-map" data-route-points={0} />;
  }

  const start = positions[0];
  const finish = positions[positions.length - 1];
  const pad = RUN_ROUTE_MAP.fit_padding_px;

  return (
    <div
      className={cx('relative h-full w-full overflow-hidden bg-slate-200', className)}
      data-testid="run-route-map"
      data-route-points={positions.length}
    >
      <MapContainer
        bounds={bounds}
        boundsOptions={{ padding: [pad, pad], maxZoom: RUN_ROUTE_MAP.fit_max_zoom }}
        maxZoom={MAP_TILES.maxZoom}
        zoomControl={false}
        keyboard={false}
        scrollWheelZoom={false}
        attributionControl
        className="h-full w-full"
      >
        <TileLayer url={tileUrl} attribution={attribution} maxZoom={MAP_TILES.maxZoom} />
        <Polyline
          positions={positions}
          pathOptions={{ color: RUN_ROUTE_MAP.line_color, weight: 5, opacity: 0.9, lineCap: 'round', lineJoin: 'round' }}
          interactive={false}
        />
        {/* Start first, Finish second: on a loop / out-and-back Finish is drawn on top; the labels point
            left and right so both stay readable when the markers overlap. */}
        <CircleMarker
          center={start}
          radius={9}
          interactive={false}
          pathOptions={{ color: '#ffffff', weight: 3, fillColor: RUN_ROUTE_MAP.start_color, fillOpacity: 1 }}
        >
          <Tooltip permanent direction="left" offset={[-10, 0]} className="font-bold">
            Start
          </Tooltip>
        </CircleMarker>
        <CircleMarker
          center={finish}
          radius={9}
          interactive={false}
          pathOptions={{ color: '#ffffff', weight: 3, fillColor: RUN_ROUTE_MAP.finish_color, fillOpacity: 1, dashArray: '3 3' }}
        >
          <Tooltip permanent direction="right" offset={[10, 0]} className="font-bold">
            Finish
          </Tooltip>
        </CircleMarker>
        <UnfocusableLinks />
      </MapContainer>
    </div>
  );
}

/** Default export for `React.lazy(() => import('…/Runs/RunRouteMap'))`. */
export default RunRouteMap;
