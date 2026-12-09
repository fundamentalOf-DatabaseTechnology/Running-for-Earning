// @vitest-environment jsdom
/**
 * Sprint 5 UX (E12, AC-12.U4): RunRouteMap draws one polyline of every route point, a permanent "Start" label at
 * route[0], a permanent "Finish" label at route[last], keeps the OSM attribution, fits the route bounds (padding 24,
 * max zoom 17) and disables scroll-wheel zoom. react-leaflet is stubbed here (jsdom has no layout/canvas); the
 * real-Leaflet render (labels, attribution, polyline point count) is QA's AC-12.21.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
// vi.mock calls below are hoisted above these imports by Vitest.
import { MAP_TILES } from '../../src/client/components/constants';
import { RunRouteMap } from '../../src/client/components/Runs/RunRouteMap';

vi.mock('leaflet/dist/leaflet.css', () => ({}));

vi.mock('react-leaflet', async () => {
  const { createElement: h } = await import('react');
  type P = Record<string, unknown> & { children?: unknown };
  return {
    MapContainer: ({ children, bounds, boundsOptions, scrollWheelZoom }: P) =>
      h(
        'div',
        {
          'data-testid': 'map',
          'data-bounds': JSON.stringify(bounds),
          'data-bounds-options': JSON.stringify(boundsOptions),
          'data-scroll-wheel-zoom': String(scrollWheelZoom),
        },
        children as never,
      ),
    TileLayer: ({ url, attribution }: P) =>
      h('div', { 'data-testid': 'tiles', 'data-url': url as string, dangerouslySetInnerHTML: { __html: attribution as string } }),
    Polyline: ({ positions }: P) => h('div', { 'data-testid': 'polyline', 'data-points': (positions as unknown[]).length }),
    CircleMarker: ({ children, center }: P) =>
      h('div', { 'data-testid': 'marker', 'data-center': (center as number[]).join(',') }, children as never),
    Tooltip: ({ children, permanent }: P) => h('span', { 'data-permanent': String(permanent) }, children as never),
    useMap: () => ({ getContainer: () => document.createElement('div'), on: () => undefined, off: () => undefined }),
  };
});

afterEach(cleanup);

const ROUTE = [
  { lat: 51.5, lng: -0.13, ts: 1_000 },
  { lat: 51.51, lng: -0.12, ts: 2_000 },
  { lat: 51.52, lng: -0.14, ts: 3_000 },
  { lat: 51.505, lng: -0.125, ts: 4_000 },
];

describe('RunRouteMap (AC-12.U4)', () => {
  it('polyline with every point, labelled Start/Finish markers, OSM attribution, fitted bounds', () => {
    render(<RunRouteMap route={ROUTE} />);

    expect(screen.getByTestId('run-route-map')).toHaveAttribute('data-route-points', '4');
    expect(screen.getByTestId('polyline')).toHaveAttribute('data-points', '4');

    const markers = screen.getAllByTestId('marker');
    expect(markers).toHaveLength(2);
    expect(markers[0]).toHaveAttribute('data-center', '51.5,-0.13');
    expect(markers[0]).toHaveTextContent('Start');
    expect(markers[1]).toHaveAttribute('data-center', '51.505,-0.125');
    expect(markers[1]).toHaveTextContent('Finish');
    expect(screen.getByText('Start')).toHaveAttribute('data-permanent', 'true');
    expect(screen.getByText('Finish')).toHaveAttribute('data-permanent', 'true');

    const tiles = screen.getByTestId('tiles');
    expect(tiles).toHaveAttribute('data-url', MAP_TILES.url);
    expect(screen.getByRole('link', { name: 'OpenStreetMap' })).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');

    const map = screen.getByTestId('map');
    expect(JSON.parse(map.getAttribute('data-bounds') as string)).toEqual([
      [51.5, -0.14],
      [51.52, -0.12],
    ]);
    expect(JSON.parse(map.getAttribute('data-bounds-options') as string)).toEqual({ padding: [24, 24], maxZoom: 17 });
    expect(map).toHaveAttribute('data-scroll-wheel-zoom', 'false');
  });

  it('loop route: Start and Finish both render (Finish drawn last, on top)', () => {
    const loop = [...ROUTE.slice(0, 3), { lat: 51.5, lng: -0.13, ts: 5_000 }];
    render(<RunRouteMap route={loop} />);
    const markers = screen.getAllByTestId('marker');
    expect(markers.map((m) => m.textContent)).toEqual(['Start', 'Finish']);
    expect(markers[0].getAttribute('data-center')).toBe(markers[1].getAttribute('data-center'));
  });
});
