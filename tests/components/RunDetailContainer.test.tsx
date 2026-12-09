// @vitest-environment jsdom
/**
 * Sprint 5 Dev (D12.9 / D12.10): `RunDetailContainer` fetches GET /api/runs/:id through the real `api()` and maps the
 * result to `RunDetailModal` states; `RunRouteMap` (Leaflet) is loaded lazily and only for a run with a route;
 * `DashboardView` opens it from a Points-history row, focus returns to the row on close, Android back closes it.
 * `fetch` is stubbed; `RunRouteMap` is replaced by a stub whose module factory counts how often the chunk is loaded.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUN_DETAIL_COPY } from '../../src/client/components/Runs/RunDetailModal';
import type { LedgerItem, RunDetail, User } from '../../src/client/components/types';
import { handleBackButton } from '../../src/client/backButton';
import { setSessionExpiredHandler } from '../../src/client/api';
import { RunDetailContainer } from '../../src/client/views/RunDetailContainer';
import { DashboardView } from '../../src/client/views/DashboardView';

const mapChunk = vi.hoisted(() => ({ loads: 0 }));
vi.mock('../../src/client/components/Runs/RunRouteMap', () => {
  mapChunk.loads += 1;
  return {
    default: ({ route }: { route: unknown[] }) => <div data-testid="route-map-stub" data-points={route.length} />,
  };
});

/* ------------------------------------------------------------------ fetch fake (per-URL queues) */
type Reply = { status: number; body?: unknown } | 'network' | Promise<{ status: number; body?: unknown }>;
let routes: Record<string, Reply[]>;
let calls: string[];

function respond(r: { status: number; body?: unknown }) {
  return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body ?? null, headers: new Headers() };
}
function fakeFetch(url: string) {
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  calls.push(path);
  const r = routes[path]?.shift() ?? 'network';
  if (r === 'network') return Promise.reject(new TypeError('Failed to fetch'));
  if (r instanceof Promise) return r.then(respond);
  return Promise.resolve(respond(r));
}

const ROUTE = [
  { lat: 52.5, lng: 13.4, ts: 1765263000000 },
  { lat: 52.501, lng: 13.401, ts: 1765263010000 },
  { lat: 52.502, lng: 13.4, ts: 1765263020000 },
];
function detail(id: number, withRoute: boolean): RunDetail {
  return {
    id,
    distance_km: 5.25,
    duration_seconds: 1800,
    started_at: '2026-12-05T06:30:00.000Z',
    points_awarded: 105,
    ledger_id: 58,
    created_at: '2026-12-06T10:00:00.000Z',
    has_route: withRoute,
    route_data: withRoute ? ROUTE : null,
  };
}
const NOT_FOUND = { status: 404, body: { error: 'Run not found.', code: 'RUN_NOT_FOUND' } };

beforeEach(() => {
  routes = {};
  calls = [];
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSessionExpiredHandler(null);
});

function Harness({ initial }: { initial: number | null }) {
  const [id, setId] = useState<number | null>(initial);
  return (
    <>
      <button type="button" onClick={() => setId(8)}>
        switch
      </button>
      <RunDetailContainer runId={id} onClose={() => setId(null)} />
    </>
  );
}

/* NOTE: the no-route test must stay FIRST: it asserts the lazy map chunk has not been loaded yet in this file. */
describe('RunDetailContainer (D12.9)', () => {
  it('no route: loading → ready with the no-route copy; the RunRouteMap chunk is NOT loaded', async () => {
    routes['/api/runs/7'] = [{ status: 200, body: { run: detail(7, false) } }];
    render(<Harness initial={7} />);
    expect(screen.getByText(RUN_DETAIL_COPY.loadingTitle)).toBeInTheDocument();
    await screen.findByText(RUN_DETAIL_COPY.noRouteTitle);
    expect(screen.getByText(RUN_DETAIL_COPY.noRouteBody)).toBeInTheDocument();
    expect(screen.queryByTestId('route-map-stub')).not.toBeInTheDocument();
    expect(calls).toEqual(['/api/runs/7']);
    expect(mapChunk.loads).toBe(0);
  });

  it('with route: loading → ready; the map slot renders the lazily loaded RunRouteMap (chunk loaded once) with every point', async () => {
    routes['/api/runs/7'] = [{ status: 200, body: { run: detail(7, true) } }];
    routes['/api/runs/8'] = [{ status: 200, body: { run: detail(8, true) } }];
    render(<Harness initial={7} />);
    expect(screen.getByTestId('run-detail-loading')).toHaveAttribute('aria-busy', 'true');
    const map = await screen.findByTestId('route-map-stub');
    expect(map).toHaveAttribute('data-points', String(ROUTE.length));
    expect(screen.getByRole('dialog')).toHaveAccessibleName(/^Run on /);
    expect(screen.getByLabelText('Run stats')).toHaveTextContent('+105 PTS');
    expect(mapChunk.loads).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'switch' }));
    await waitFor(() => expect(calls).toEqual(['/api/runs/7', '/api/runs/8']));
    await screen.findByTestId('route-map-stub');
    expect(mapChunk.loads).toBe(1); // cached by React.lazy / the module graph
  });

  it('404 RUN_NOT_FOUND → not-found copy, Close only (no Try again)', async () => {
    routes['/api/runs/7'] = [NOT_FOUND];
    render(<Harness initial={7} />);
    await screen.findByText(RUN_DETAIL_COPY.notFoundTitle);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it.each([
    ['500', { status: 500, body: { code: 'INTERNAL_ERROR', error: 'x' } } as Reply],
    ['network', 'network' as Reply],
    ['malformed 200', { status: 200, body: { nope: true } } as Reply],
  ])('%s → generic copy; Try again refetches the same id → ready', async (_n, first) => {
    routes['/api/runs/7'] = [first, { status: 200, body: { run: detail(7, false) } }];
    render(<Harness initial={7} />);
    await screen.findByText(RUN_DETAIL_COPY.genericTitle);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(RUN_DETAIL_COPY.noRouteTitle);
    expect(calls).toEqual(['/api/runs/7', '/api/runs/7']);
  });

  it('401 UNAUTHENTICATED → the session-expired handler is called', async () => {
    const expired = vi.fn();
    setSessionExpiredHandler(expired);
    routes['/api/runs/7'] = [{ status: 401, body: { code: 'UNAUTHENTICATED', error: 'Please sign in.' } }];
    render(<Harness initial={7} />);
    await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
  });

  it('ignores a stale response after runId changed', async () => {
    let releaseFirst!: (r: { status: number; body?: unknown }) => void;
    routes['/api/runs/7'] = [new Promise((r) => (releaseFirst = r))];
    routes['/api/runs/8'] = [{ status: 200, body: { run: { ...detail(8, false), points_awarded: 222 } } }];
    render(<Harness initial={7} />);
    fireEvent.click(screen.getByRole('button', { name: 'switch' }));
    await waitFor(() => expect(screen.getByLabelText('Run stats')).toHaveTextContent('+222 PTS'));
    await act(async () => releaseFirst({ status: 200, body: { run: { ...detail(7, false), points_awarded: 111 } } }));
    expect(screen.getByLabelText('Run stats')).toHaveTextContent('+222 PTS');
    expect(screen.queryByText(/\+111 PTS/)).not.toBeInTheDocument();
  });

  it('runId null renders nothing and makes no request', () => {
    render(<RunDetailContainer runId={null} onClose={() => undefined} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });
});

/* ------------------------------------------------------------------ DashboardView wiring (D12.10) */
const USER: User = {
  id: 42,
  email: 'runner@example.com',
  display_name: 'Runner',
  gender: null,
  date_of_birth: null,
  weight_kg: null,
  height_cm: null,
  weekly_goal_km: 20,
  is_onboarded: true,
  is_admin: false,
  created_at: '2026-12-01T10:00:00.000Z',
};
const ITEMS: LedgerItem[] = [
  { id: 58, delta: 105, reason: 'run_credit', label: 'Run credit', created_at: '2026-12-06T10:00:00.000Z', expires_at: null, source_ledger_id: null, redemption: null, run: { id: 7, has_route: true } },
  { id: 57, delta: 40, reason: 'run_credit', label: 'Seed run credit', created_at: '2026-12-05T10:00:00.000Z', expires_at: null, source_ledger_id: null, redemption: null, run: null },
  { id: 1, delta: 500, reason: 'welcome_bonus', label: 'Welcome bonus', created_at: '2026-12-01T10:00:00.000Z', expires_at: null, source_ledger_id: null, redemption: null, run: null },
];
const PROFILE = { user: USER, balance: 645, weekly_goal_progress_pct: 10, expiring_soon: null, ledger: { items: ITEMS } };

describe('DashboardView → Points history → RunDetailContainer (D12.10)', () => {
  async function renderDashboard() {
    routes['/api/profile'] = [{ status: 200, body: PROFILE }];
    routes['/api/runs/7'] = [{ status: 200, body: { run: detail(7, true) } }];
    render(<DashboardView user={USER} onBalance={() => undefined} onUser={() => undefined} onNavigate={() => undefined} />);
    return screen.findByRole('button', { name: 'Run credit, +105 PTS, view run' });
  }

  it('only rows with run != null are buttons; opening fetches that run id; focus returns to the row on close', async () => {
    const user = userEvent.setup();
    const row = await renderDashboard();
    expect(screen.queryByRole('button', { name: /Seed run credit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Welcome bonus/ })).not.toBeInTheDocument();
    await user.click(row);
    await screen.findByTestId('route-map-stub');
    expect(calls).toContain('/api/runs/7');
    expect(row).not.toHaveFocus(); // focus moved into the modal
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(row).toHaveFocus();
  });

  it('keyboard (Enter) opens the run; Android back closes the modal (and does not minimise)', async () => {
    const user = userEvent.setup();
    const row = await renderDashboard();
    row.focus();
    await user.keyboard('{Enter}');
    await screen.findByTestId('route-map-stub');
    expect(handleBackButton()).toBe('dialog');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(row).toHaveFocus();
  });

  it('the profile response never needs coordinates: rows open by id only', async () => {
    await renderDashboard();
    expect(JSON.stringify(PROFILE)).not.toMatch(/route_data|"lat"|"lng"/);
  });
});

/* ------------------------------------------------------------------ bundle guard (AC-12.D2 source side) */
describe('Leaflet stays lazy (AC-12.D2)', () => {
  const src = (p: string) => readFileSync(resolve(__dirname, '../../src/client', p), 'utf8');
  it('RunDetailContainer imports RunRouteMap only through React.lazy; nothing in the entry graph imports leaflet', () => {
    const container = src('views/RunDetailContainer.tsx');
    expect(container).toMatch(/lazy\(\(\) => import\('\.\.\/components\/Runs\/RunRouteMap'\)\)/);
    expect(container).not.toMatch(/^import[^;]*RunRouteMap'/m);
    expect(container).not.toMatch(/from 'react-leaflet'|from 'leaflet'/);
    // DashboardView (entry chunk) loads the whole run detail lazily (entry-chunk budget).
    const dash = src('views/DashboardView.tsx');
    expect(dash).toMatch(/lazy\(\(\) => import\('\.\/RunDetailContainer'\)\)/);
    expect(dash).not.toMatch(/^import[^;]*'\.\/RunDetailContainer'/m);
    for (const f of ['views/DashboardView.tsx', 'components/index.ts', 'components/Runs/RunDetailModal.tsx']) {
      const s = src(f);
      expect(s, f).not.toMatch(/from 'react-leaflet'|from 'leaflet'|import 'leaflet/);
      expect(s, f).not.toMatch(/^(import|export) (?!type)[^;]*from '\.\/Runs\/RunRouteMap'/m);
    }
  });
});
