// @vitest-environment jsdom
/**
 * Sprint 5 UX (E12, presentational): RunDetailModal states and copy (AC-12.U1), map slot only in ready + route
 * (AC-12.U2), Try again only for generic errors and every close path (AC-12.U3), LedgerList `onOpenRun` (AC-12.U5),
 * and the R12.13 copy (AC-12.23, component level). Props only: no fetch, no Leaflet.
 * The react-leaflet map itself is covered in RunRouteMap.test.tsx (AC-12.U4).
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LedgerList } from '../../src/client/components/Dashboard/LedgerList';
import { LIVE_RUN_COPY, LiveRunScreen, type LiveRunScreenProps } from '../../src/client/components/LiveRun/LiveRunScreen';
import { RUN_DETAIL_COPY, RunDetailModal, type RunDetailModalProps } from '../../src/client/components/Runs/RunDetailModal';
import type { LedgerItem, RunDetail } from '../../src/client/components/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const CLIENT_DIR = join(process.cwd(), 'src', 'client');

function run(over: Partial<RunDetail> = {}): RunDetail {
  return {
    id: 7,
    distance_km: 5.25,
    duration_seconds: 1800,
    // Midday UTC, so the local calendar date is Dec 5 in every UTC−11 … UTC+11 test machine.
    started_at: '2026-12-05T12:00:00.000Z',
    points_awarded: 105,
    ledger_id: 58,
    created_at: '2026-12-06T10:00:00.000Z',
    has_route: true,
    route_data: [
      { lat: 51.507351, lng: -0.127758, ts: 1764916200412 },
      { lat: 51.507402, lng: -0.12769, ts: 1764916203398 },
    ],
    ...over,
  };
}

function props(over: Partial<RunDetailModalProps> = {}): RunDetailModalProps {
  return {
    open: true,
    status: 'ready',
    run: run(),
    errorKind: null,
    mapSlot: <div data-testid="map-slot-stub" />,
    onClose: vi.fn(),
    onRetry: vi.fn(),
    ...over,
  };
}

describe('RunDetailModal (AC-12.U1 – U3)', () => {
  it('loading: heading, aria-busy skeleton, no map slot', () => {
    render(<RunDetailModal {...props({ status: 'loading', run: null })} />);
    expect(screen.getByRole('heading', { name: RUN_DETAIL_COPY.loadingTitle })).toBeInTheDocument();
    expect(screen.getByTestId('run-detail-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('map-slot-stub')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('ready + route: renders the map slot (aria-hidden) and the stats', () => {
    render(<RunDetailModal {...props()} />);
    expect(screen.getByRole('heading', { name: /^Run on Dec 5, 2026$/ })).toBeInTheDocument();
    const slot = screen.getByTestId('map-slot-stub');
    expect(slot.closest('[aria-hidden="true"]')).not.toBeNull();
    const stats = document.querySelector('dl[aria-label="Run stats"]') as HTMLElement;
    expect(stats).not.toBeNull();
    expect(stats.closest('[aria-hidden="true"]')).toBeNull();
    expect(within(stats).getByText('5.25 km')).toBeInTheDocument();
    expect(within(stats).getByText('30:00')).toBeInTheDocument();
    expect(within(stats).getByText('5:43 /km')).toBeInTheDocument();
    expect(within(stats).getByText('+105 PTS')).toBeInTheDocument();
    expect(screen.queryByText(RUN_DETAIL_COPY.noRouteTitle)).not.toBeInTheDocument();
  });

  it.each([
    ['has_route false / route_data null', { has_route: false, route_data: null }],
    ['route_data null', { has_route: true, route_data: null }],
  ])('ready + no route (%s): empty state copy, stats, no map slot', (_name, over) => {
    render(<RunDetailModal {...props({ run: run(over as Partial<RunDetail>), mapSlot: <div data-testid="map-slot-stub" /> })} />);
    expect(screen.getByText(RUN_DETAIL_COPY.noRouteTitle)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Routes are saved only for runs tracked with GPS in the latest version of the app. Manually logged and older runs don't have a map.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('map-slot-stub')).not.toBeInTheDocument();
    expect(screen.getByText('5.25 km')).toBeInTheDocument();
  });

  it('hides the pace under 0.1 km', () => {
    render(<RunDetailModal {...props({ run: run({ distance_km: 0.05, duration_seconds: 60, points_awarded: 1 }) })} />);
    expect(screen.queryByText('Avg pace')).not.toBeInTheDocument();
    expect(screen.getByText('+1 PTS')).toBeInTheDocument();
  });

  it('error not-found: copy, Close only, no Try again, no map slot', () => {
    const p = props({ status: 'error', run: null, errorKind: 'not-found' });
    render(<RunDetailModal {...p} />);
    expect(screen.getByRole('heading', { name: "This run isn't available." })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('map-slot-stub')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(p.onClose).toHaveBeenCalledTimes(1);
    expect(p.onRetry).not.toHaveBeenCalled();
  });

  it('error generic: copy, Try again → onRetry, Close → onClose', () => {
    const p = props({ status: 'error', run: null, errorKind: 'generic' });
    render(<RunDetailModal {...p} />);
    expect(screen.getByRole('heading', { name: "We couldn't load this run." })).toBeInTheDocument();
    expect(screen.queryByTestId('map-slot-stub')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(p.onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it('onClose from the X, Escape and the backdrop', () => {
    const p = props();
    render(<RunDetailModal {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.mouseDown(dialog.parentElement as HTMLElement);
    expect(p.onClose).toHaveBeenCalledTimes(3);
  });

  it('renders nothing when closed and makes no fetch in any state', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { rerender } = render(<RunDetailModal {...props({ open: false })} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<RunDetailModal {...props({ status: 'loading', run: null })} />);
    rerender(<RunDetailModal {...props()} />);
    rerender(<RunDetailModal {...props({ status: 'error', run: null, errorKind: 'generic' })} />);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('source imports nothing from views/, api.ts, leaflet or react-leaflet (AC-12.U1 grep)', () => {
    const src = readFileSync(join(CLIENT_DIR, 'components', 'Runs', 'RunDetailModal.tsx'), 'utf8');
    const imports = src.match(/from\s+['"][^'"]+['"]/g) ?? [];
    for (const line of imports) {
      expect(line).not.toMatch(/views\/|\/api['"]|leaflet/);
    }
  });
});

/* ------------------------------------------------------------------ */
/* LedgerList onOpenRun (AC-12.U5)                                     */
/* ------------------------------------------------------------------ */

function ledger(): LedgerItem[] {
  return [
    {
      id: 3,
      delta: 105,
      reason: 'run_credit',
      label: 'Run credit',
      created_at: '2026-12-06T10:00:00.000Z',
      expires_at: '2027-12-06T10:00:00.000Z',
      source_ledger_id: null,
      redemption: null,
      run: { id: 7, has_route: true },
    },
    {
      id: 2,
      delta: 40,
      reason: 'run_credit',
      label: 'Run credit',
      created_at: '2026-12-04T10:00:00.000Z',
      expires_at: '2027-12-04T10:00:00.000Z',
      source_ledger_id: null,
      redemption: null,
      run: { id: 6, has_route: false },
    },
    {
      id: 1,
      delta: 250,
      reason: 'welcome_bonus',
      label: 'Welcome Bonus',
      created_at: '2026-12-01T10:00:00.000Z',
      expires_at: '2027-12-01T10:00:00.000Z',
      source_ledger_id: null,
      redemption: null,
      run: null,
    },
  ];
}

describe('LedgerList onOpenRun (AC-12.U5)', () => {
  it('without onOpenRun renders exactly like a pre-Sprint-5 item list (no buttons)', () => {
    const a = render(<LedgerList items={ledger()} status="ready" />);
    const withRun = a.container.innerHTML;
    expect(within(a.container).queryAllByRole('button')).toHaveLength(0);
    a.unmount();
    const legacy = ledger().map(({ run: _run, ...rest }) => rest);
    const b = render(<LedgerList items={legacy} status="ready" />);
    expect(b.container.innerHTML).toBe(withRun);
  });

  it('with onOpenRun only rows with run != null are buttons; click / keyboard pass the run id', () => {
    const onOpenRun = vi.fn();
    render(<LedgerList items={ledger()} status="ready" onOpenRun={onOpenRun} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
    const first = screen.getByRole('button', { name: 'Run credit, +105 PTS, view run' });
    expect(within(first).getByText('View run')).toBeInTheDocument();
    expect(within(first).getByTestId('view-run-affordance').querySelector('svg')).not.toBeNull();
    fireEvent.click(first);
    expect(onOpenRun).toHaveBeenLastCalledWith(7);
    // Native <button>: Enter/Space activate it; jsdom does not synthesise that, so the type is the contract.
    expect(first).toHaveAttribute('type', 'button');
    fireEvent.click(screen.getByRole('button', { name: 'Run credit, +40 PTS, view run' }));
    expect(onOpenRun).toHaveBeenLastCalledWith(6);
    expect(screen.queryByRole('button', { name: /Welcome Bonus/ })).not.toBeInTheDocument();
  });

  it('focus returns to the ledger row when the modal closes', () => {
    function Harness() {
      const [openId, setOpenId] = useState<number | null>(null);
      return (
        <>
          <LedgerList items={ledger()} status="ready" onOpenRun={setOpenId} />
          <RunDetailModal {...props({ open: openId != null, onClose: () => setOpenId(null) })} />
        </>
      );
    }
    render(<Harness />);
    const row = screen.getByRole('button', { name: 'Run credit, +105 PTS, view run' });
    row.focus();
    fireEvent.click(row);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(document.activeElement).not.toBe(row);
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(row);
  });
});

/* ------------------------------------------------------------------ */
/* R12.13 copy (AC-12.23, component level)                             */
/* ------------------------------------------------------------------ */

function liveProps(over: Partial<LiveRunScreenProps> = {}): LiveRunScreenProps {
  const noop = () => undefined;
  return {
    phase: 'explain-permission',
    platform: 'android',
    elapsedSeconds: 0,
    distanceM: 0,
    pointsPreview: 0,
    paceSecondsPerKm: null,
    gpsQuality: 'none',
    accuracyM: null,
    startEnabled: false,
    weakSignalHint: false,
    mapSlot: null,
    onRequestPermission: noop,
    onRetryPermission: noop,
    onOpenManualLog: noop,
    onStart: noop,
    onFinish: noop,
    onConfirmFinish: noop,
    onKeepRunning: noop,
    onClose: noop,
    onConfirmDiscard: noop,
    onTryAgain: noop,
    onDiscardPending: noop,
    onSavePending: noop,
    onDismissGapNotice: noop,
    onDone: noop,
    ...over,
  };
}

const RESULT = {
  run: {
    id: 7,
    distance_km: 5.25,
    duration_seconds: 1800,
    started_at: '2026-12-05T06:30:00.000Z',
    points_awarded: 105,
    ledger_id: 58,
    created_at: '2026-12-06T10:00:00.000Z',
  },
  balance: 355,
  replayed: false,
};

describe('R12.13 copy', () => {
  it('explainer says the route is saved to the account', () => {
    render(<LiveRunScreen {...liveProps()} />);
    expect(
      screen.getByText(
        'When you finish, we save your distance, time and a simplified map of your route to your account, so you can view it later.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/route stays on your phone/i)).not.toBeInTheDocument();
  });

  it('success shows "Route saved…" only when routeSaved', () => {
    const { rerender } = render(<LiveRunScreen {...liveProps({ phase: 'success', result: RESULT, routeSaved: true })} />);
    expect(screen.getByText(LIVE_RUN_COPY.routeSaved)).toBeInTheDocument();
    expect(LIVE_RUN_COPY.routeSaved).toBe('Route saved. View it from Points history.');
    rerender(<LiveRunScreen {...liveProps({ phase: 'success', result: RESULT })} />);
    expect(screen.queryByText(LIVE_RUN_COPY.routeSaved)).not.toBeInTheDocument();
  });

  it('the old "your route stays on your phone" sentence appears nowhere in src/client', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name) && /route stays on your phone/i.test(readFileSync(p, 'utf8'))) hits.push(p);
      }
    };
    walk(CLIENT_DIR);
    expect(hits).toEqual([]);
  });
});
