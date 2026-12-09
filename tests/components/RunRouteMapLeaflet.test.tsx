// @vitest-environment jsdom
/**
 * QA, Sprint 5 AC-12.21 / AC-12.U4: RunRouteMap rendered with the REAL react-leaflet 4 + leaflet 1.9 (not stubbed).
 *
 * jsdom has no layout engine and no SVGSVGElement.createSVGRect, so two TEST-ONLY shims are installed before
 * Leaflet loads: (1) createSVGRect, so Leaflet picks its SVG renderer (L.Browser.svg), and (2) a fixed 400×300
 * clientWidth/clientHeight, so the map has a size and fitBounds/projection work. No production code is changed and no
 * network is used (jsdom does not fetch <img> tiles by default; we only read their src).
 *
 * What this proves: the polyline layer holds every route point and its rendered SVG path has one vertex per point
 * (zig-zag fixture, so Leaflet's 1 px simplification drops nothing); Start/Finish CircleMarkers sit at route[0] /
 * route[last] with permanent "Start"/"Finish" tooltips; the view fits the route (padding 24, max zoom 17);
 * OSM https tiles + visible attribution (links out of the tab order); data-route-points; no scroll-wheel zoom.
 * What it cannot prove: pixel-exact rendering, CSS (leaflet.css is not applied in jsdom), real tile images.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const proto = (globalThis as any).SVGSVGElement?.prototype;
  if (proto && !proto.createSVGRect) proto.createSVGRect = () => ({ x: 0, y: 0, width: 0, height: 0 });
  Object.defineProperty((globalThis as any).HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 400 });
  Object.defineProperty((globalThis as any).HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 300 });
});

import L from 'leaflet';
import { MAP_TILES, RUN_ROUTE_MAP } from '../../src/client/components/constants';
import RunRouteMap from '../../src/client/components/Runs/RunRouteMap';

type Pt = { lat: number; lng: number; ts: number };

/** Captures the real Leaflet layer instances react-leaflet adds to the map. */
const added: L.Layer[] = [];
beforeAll(() => {
  const orig = L.Map.prototype.addLayer;
  vi.spyOn(L.Map.prototype, 'addLayer').mockImplementation(function (this: L.Map, layer: L.Layer) {
    added.push(layer);
    return orig.call(this, layer);
  });
});
afterEach(() => {
  cleanup();
  added.length = 0;
});

const polylines = () => added.filter((l) => l instanceof L.Polyline && !(l instanceof L.Polygon)) as L.Polyline[];
const circles = () => added.filter((l) => l instanceof L.CircleMarker) as L.CircleMarker[];
const tiles = () => added.filter((l) => l instanceof L.TileLayer) as L.TileLayer[];

/** Zig-zag around Berlin: every vertex is a corner tens of px apart, so the 1 px polyline simplification keeps all. */
function zigzag(n: number): Pt[] {
  return Array.from({ length: n }, (_, i) => ({ lat: 52.52 + i * 0.0004, lng: 13.405 + (i % 2) * 0.002, ts: 1_765_000_000_000 + i * 1000 }));
}

/** Vertex count of an SVG path "M x y L x y …" (one subpath per visible segment run). */
function vertices(d: string): number {
  return (d.match(/[ML]\s*-?\d/g) ?? []).length;
}

describe('RunRouteMap with real react-leaflet (AC-12.21)', () => {
  it('SVG renderer is active in this jsdom setup (sanity check for everything below)', () => {
    expect(L.Browser.svg).toBe(true);
  });

  it('polyline: one layer with every point, rendered as one SVG path with route.length vertices; data-route-points', async () => {
    const route = zigzag(25);
    const { container } = render(<RunRouteMap route={route} />);
    const wrapper = container.querySelector('[data-testid="run-route-map"]')!;
    expect(wrapper.getAttribute('data-route-points')).toBe('25');
    await waitFor(() => expect(polylines()).toHaveLength(1));
    const line = polylines()[0];
    const lls = line.getLatLngs() as L.LatLng[];
    expect(lls).toHaveLength(route.length);
    lls.forEach((ll, i) => expect([ll.lat, ll.lng]).toEqual([route[i].lat, route[i].lng]));
    expect(line.options.color).toBe(RUN_ROUTE_MAP.line_color);
    const path = (line as unknown as { _path: SVGPathElement })._path;
    expect(container.contains(path)).toBe(true);
    expect(path.tagName.toLowerCase()).toBe('path');
    expect(vertices(path.getAttribute('d') ?? '')).toBe(route.length);
    expect(path.getAttribute('stroke')).toBe(RUN_ROUTE_MAP.line_color);
  });

  it('Start and Finish CircleMarkers at route[0] / route[last] with permanent "Start" / "Finish" tooltips in the DOM; Finish drawn last', async () => {
    const route = zigzag(10);
    const { container } = render(<RunRouteMap route={route} />);
    await waitFor(() => expect(circles()).toHaveLength(2));
    const [start, finish] = circles();
    expect([start.getLatLng().lat, start.getLatLng().lng]).toEqual([route[0].lat, route[0].lng]);
    expect([finish.getLatLng().lat, finish.getLatLng().lng]).toEqual([route[9].lat, route[9].lng]);
    expect(start.options.fillColor).toBe(RUN_ROUTE_MAP.start_color);
    expect(finish.options.fillColor).toBe(RUN_ROUTE_MAP.finish_color);
    expect(finish.options.dashArray).toBe('3 3');
    await waitFor(() => expect(container.querySelectorAll('.leaflet-tooltip')).toHaveLength(2));
    const tips = [...container.querySelectorAll('.leaflet-tooltip')].map((t) => t.textContent?.trim());
    expect(tips.sort()).toEqual(['Finish', 'Start']);
    expect(start.getTooltip()!.options.permanent).toBe(true);
    expect(finish.getTooltip()!.options.permanent).toBe(true);
    expect(start.getTooltip()!.options.direction).toBe('left');
    expect(finish.getTooltip()!.options.direction).toBe('right');
    // markers are SVG paths in the overlay pane; Finish's path comes after Start's (on top)
    const sPath = (start as unknown as { _path: Element })._path;
    const fPath = (finish as unknown as { _path: Element })._path;
    expect(sPath.compareDocumentPosition(fPath) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sPath.getAttribute('fill')).toBe(RUN_ROUTE_MAP.start_color);
  });

  it('loop route (Start = Finish): both labels still render', async () => {
    const route = [...zigzag(6), { ...zigzag(1)[0], ts: 1_765_000_999_000 }];
    const { container } = render(<RunRouteMap route={route} />);
    await waitFor(() => expect(container.querySelectorAll('.leaflet-tooltip')).toHaveLength(2));
    expect(circles()[0].getLatLng().equals(circles()[1].getLatLng())).toBe(true);
  });

  it('OSM https tiles + visible "OpenStreetMap" attribution with links out of the tab order; no scroll-wheel zoom, no zoom control', async () => {
    const { container } = render(<RunRouteMap route={zigzag(5)} />);
    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect((tiles()[0] as unknown as { _url: string })._url).toBe(MAP_TILES.url);
    expect(MAP_TILES.url.startsWith('https://')).toBe(true);
    const attr = container.querySelector('.leaflet-control-attribution');
    expect(attr).not.toBeNull();
    expect(attr!.textContent).toMatch(/OpenStreetMap/);
    const links = [...attr!.querySelectorAll('a')];
    const osm = links.find((a) => /openstreetmap\.org\/copyright/.test(a.href));
    expect(osm).toBeDefined();
    await waitFor(() => links.forEach((a) => expect(a.getAttribute('tabindex')).toBe('-1')));
    const imgs = [...container.querySelectorAll('img.leaflet-tile')] as HTMLImageElement[];
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs) expect(img.src).toMatch(/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
    expect(container.querySelector('.leaflet-control-zoom')).toBeNull();
    const map = (polylines()[0] as unknown as { _map: L.Map })._map;
    expect(map.scrollWheelZoom.enabled()).toBe(false);
    expect(map.keyboard.enabled()).toBe(false);
  });

  it('fits the route: map bounds contain every point, zoom ≤ 17; a 2-point 10 m route is capped at zoom 17', async () => {
    render(<RunRouteMap route={zigzag(30)} />);
    await waitFor(() => expect(polylines()).toHaveLength(1));
    const map = (polylines()[0] as unknown as { _map: L.Map })._map;
    const view = map.getBounds();
    for (const p of zigzag(30)) expect(view.contains([p.lat, p.lng])).toBe(true);
    expect(map.getZoom()).toBeLessThanOrEqual(RUN_ROUTE_MAP.fit_max_zoom);
    cleanup();
    added.length = 0;

    render(<RunRouteMap route={[{ lat: 52.52, lng: 13.405, ts: 1 }, { lat: 52.52009, lng: 13.405, ts: 2 }]} />);
    await waitFor(() => expect(polylines()).toHaveLength(1));
    const map2 = (polylines()[0] as unknown as { _map: L.Map })._map;
    expect(map2.getZoom()).toBe(RUN_ROUTE_MAP.fit_max_zoom);
  });

  it('a 2 000-point route: the layer holds all 2 000 points, data-route-points = 2000, and the SVG path is drawn', async () => {
    const route: Pt[] = Array.from({ length: 2000 }, (_, i) => ({
      lat: 52.5 + Math.sin(i / 50) * 0.01,
      lng: 13.4 + i * 0.00002,
      ts: 1_765_000_000_000 + i * 1000,
    }));
    const { container } = render(<RunRouteMap route={route} />);
    expect(container.querySelector('[data-route-points]')!.getAttribute('data-route-points')).toBe('2000');
    await waitFor(() => expect(polylines()).toHaveLength(1));
    expect((polylines()[0].getLatLngs() as L.LatLng[]).length).toBe(2000);
    const d = (polylines()[0] as unknown as { _path: SVGPathElement })._path.getAttribute('d') ?? '';
    expect(vertices(d)).toBeGreaterThan(1); // Leaflet simplifies sub-pixel vertices when drawing; the layer keeps all
  });
});
