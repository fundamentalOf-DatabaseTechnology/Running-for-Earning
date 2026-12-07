// @vitest-environment jsdom
/**
 * Sprint 4 QA: Android hardware back button (`src/client/backButton.ts`, handoff #s4-hardware-back) together with
 * the live-run leave guard (`useLiveRun`, R9.14) and `shared/Modal`. Driven through the documented seams:
 * `setBackButtonSource(fake)` (native), `setGeoSource(fake)`, and a `vi.mock` of the lazy `LiveRunMap` so Leaflet
 * never loads. `fetch` is stubbed for the saving cases. The behaviour table in #s4-hardware-back is the oracle.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBackButton, setBackButtonSource, type BackButtonEvent } from '../../src/client/backButton';
import { setGeoSource, type GeoSource } from '../../src/client/geo';
import type { GeoFix } from '../../src/client/liveRunTrack';
import { Modal } from '../../src/client/components/shared/Modal';
import LiveRunContainer from '../../src/client/views/LiveRunContainer';
import { pendingRunStorageKey } from '../../src/client/views/pendingRun';

vi.mock('../../src/client/components/LiveRun/LiveRunMap', () => ({
  default: () => <div data-testid="map-stub" />,
  LiveRunMap: () => <div data-testid="map-stub" />,
}));

/**
 * Node >= 25 defines its own `localStorage` global (undefined without --localstorage-file), which shadows jsdom's
 * Storage in the vitest jsdom environment. Install a spec-shaped in-memory Storage so `pendingRun.ts` works.
 */
class MemoryStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  clear() {
    this.m.clear();
  }
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
}
const memoryStorage = new MemoryStorage();
Object.defineProperty(window, 'localStorage', { value: memoryStorage, configurable: true });
Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true });

const USER_ID = 42;
const PENDING_KEY = pendingRunStorageKey(USER_ID);

/* ------------------------------------------------------------------ fakes */

let captured: ((e: BackButtonEvent) => void) | null;
let adds: number;
let removes: number;
let minimize: ReturnType<typeof vi.fn>;
let native: boolean;

function installFakeBackSource() {
  captured = null;
  adds = 0;
  removes = 0;
  minimize = vi.fn(async () => undefined);
  setBackButtonSource({
    isNative: () => native,
    addListener: async (cb) => {
      adds++;
      captured = cb;
      return async () => {
        removes++;
      };
    },
    minimize,
  });
}

let onFix: ((f: GeoFix) => void) | null;
let stopWatch: ReturnType<typeof vi.fn>;
let watchCount: number;

function installFakeGeo() {
  onFix = null;
  watchCount = 0;
  stopWatch = vi.fn(async () => undefined);
  const geo: GeoSource = {
    platform: () => 'android',
    supported: () => true,
    check: async () => 'granted',
    request: async () => 'granted',
    watch: async (fix) => {
      watchCount++;
      onFix = fix;
      return stopWatch;
    },
  };
  setGeoSource(geo);
}

beforeEach(() => {
  native = true;
  installFakeBackSource();
  installFakeGeo();
  window.localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)), // never settles: keeps the screen in "submitting"
  );
});
afterEach(async () => {
  cleanup();
  // The unmounted live run defers history.back() by one task and jsdom delivers popstate asynchronously. Since O-1
  // was fixed a newer screen ignores that stale popstate (see the regression test below); the drain is kept only so
  // each test starts from a settled history (history.length assertions).
  await new Promise((r) => setTimeout(r, 50));
  setBackButtonSource(null);
  setGeoSource(null);
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

/* ------------------------------------------------------------------ harness (App-like) */

function Harness({ live = true, children, onExit }: { live?: boolean; children?: ReactNode; onExit?: () => void }) {
  const [open, setOpen] = useState(live);
  useEffect(() => installBackButton(), []); // exactly as App.tsx
  return (
    <>
      {open ? (
        <LiveRunContainer
          userId={USER_ID}
          onLogged={() => undefined}
          onExit={() => {
            onExit?.();
            setOpen(false);
          }}
          onOpenManualLog={() => undefined}
        />
      ) : null}
      {children}
    </>
  );
}

const back = () => act(async () => captured!({ canGoBack: false }));

let fixT = 0;
/** A fresh fix `northM` metres north of a base point; timestamps strictly increase by 10 s. */
function sendFix(northM: number, accuracy = 5) {
  fixT += 10_000;
  const lat = 52 + northM / 111_195.08;
  return act(async () => onFix!({ lat, lng: 13, accuracy, timestamp: Date.now() + fixT }));
}

/** After Start: anchor at 0 m, then 100 m and 200 m (10 m/s, under the 12 m/s jump limit) → 200 m. */
async function run200m() {
  await sendFix(0);
  await sendFix(100);
  await sendFix(200);
}

async function toRunning() {
  fixT = 0;
  await waitFor(() => expect(onFix).not.toBeNull());
  await sendFix(0); // first good fix → ready
  fireEvent.click(await screen.findByRole('button', { name: 'Start run' }));
  await screen.findByRole('button', { name: 'Finish run' });
}

/* ------------------------------------------------------------------ tests */

describe('hardware back: live run (R9.14 / #s4-hardware-back table)', () => {
  it('running → "Discard this run?"; tracking continues; back again keeps the confirm; no extra history; no minimise', async () => {
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    await toRunning();
    await sendFix(40); // first fix after Start = the anchor (0 m)
    const hist = window.history.length;

    await back();
    expect(screen.getByText('Discard this run?')).toBeInTheDocument();
    expect(stopWatch).not.toHaveBeenCalled();
    // Fixes keep counting while the confirm is open (the watch is still live).
    await sendFix(90);
    await back();
    await back();
    expect(screen.getAllByText('Discard this run?')).toHaveLength(1);
    expect(window.history.length).toBe(hist);
    expect(minimize).not.toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep running' }));
    await screen.findByRole('button', { name: 'Finish run' });
    expect(stopWatch).not.toHaveBeenCalled();
    // 40 → 90 m was accumulated while the confirm was open.
    expect(screen.getByText(/^0\.05/)).toBeInTheDocument();
    await sendFix(130);
    expect(screen.getByText(/^0\.09/)).toBeInTheDocument();
  });

  it('confirm-finish → back → "Discard this run?"; Discard closes with nothing stored and the watch cleared', async () => {
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    await toRunning();
    await run200m();
    fireEvent.click(screen.getByRole('button', { name: 'Finish run' }));
    expect(screen.getByText('Finish run?')).toBeInTheDocument();
    await back();
    expect(screen.getByText('Discard this run?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
    expect(stopWatch).toHaveBeenCalled();
    expect(window.localStorage.getItem(PENDING_KEY)).toBeNull();
    expect(minimize).not.toHaveBeenCalled();
  });

  it('submitting (saving) → back does nothing: the screen stays, nothing closes, no minimise', async () => {
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    await toRunning();
    await run200m();
    fireEvent.click(screen.getByRole('button', { name: 'Finish run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findAllByText('Saving your run…');
    await back();
    await back();
    expect(screen.getAllByText('Saving your run…').length).toBeGreaterThan(0);
    expect(onExit).not.toHaveBeenCalled();
    expect(minimize).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(PENDING_KEY)).not.toBeNull(); // written before the first POST
  });

  it('retrying → back does nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))));
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    await toRunning();
    await run200m();
    fireEvent.click(screen.getByRole('button', { name: 'Finish run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText('Connection problem. Retrying…');
    await back();
    expect(screen.getByText('Connection problem. Retrying…')).toBeInTheDocument();
    expect(onExit).not.toHaveBeenCalled();
    expect(minimize).not.toHaveBeenCalled();
  });

  it('error (ROLLED_BACK) → back closes the screen; the pending run stays in localStorage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ code: 'ROLLED_BACK', error: 'x' }), headers: new Headers() })));
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    await toRunning();
    await run200m();
    fireEvent.click(screen.getByRole('button', { name: 'Finish run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText("Your run wasn't saved yet");
    await back();
    expect(onExit).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(window.localStorage.getItem(PENDING_KEY)!);
    expect(stored.payload.distance_km).toBe(0.2);
    expect(JSON.stringify(stored)).not.toMatch(/lat|lng/);
    expect(minimize).not.toHaveBeenCalled();
  });

  it('ready with a pending banner → back closes the screen and the pending run is kept', async () => {
    const entry = {
      payload: { distance_km: 5.2, duration_seconds: 1800, started_at: '2026-12-06T07:30:00+01:00' },
      idempotency_key: 'pending-key-1',
      saved_at: '2026-12-06T08:00:00.000Z',
    };
    window.localStorage.setItem(PENDING_KEY, JSON.stringify(entry));
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    await screen.findByText(/You have an unsaved run from/);
    await waitFor(() => expect(onFix).not.toBeNull());
    await sendFix(0);
    await back();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(stopWatch).toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(PENDING_KEY)!)).toEqual(entry);
  });

  it('acquiring → back closes; a second back with nothing open minimises exactly once', async () => {
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    await waitFor(() => expect(onFix).not.toBeNull()); // acquiring (no fix yet)
    await back();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(minimize).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await back();
    expect(minimize).toHaveBeenCalledTimes(1);
  });

  it('too-short → back closes the screen; nothing is sent or stored', async () => {
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    await toRunning();
    await sendFix(60);
    fireEvent.click(screen.getByRole('button', { name: 'Finish run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    await screen.findByText('Too short to save');
    expect(fetch).not.toHaveBeenCalled();
    await back();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(PENDING_KEY)).toBeNull();
  });
});

describe('hardware back: dialogs and the root', () => {
  it('an open dismissible dialog closes through its Escape path; minimise is not called', async () => {
    const onClose = vi.fn();
    render(
      <Harness live={false}>
        <Modal open onClose={onClose} title="Some dialog">
          body
        </Modal>
      </Harness>,
    );
    await back();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(minimize).not.toHaveBeenCalled();
  });

  it('a locked dialog (dismissible=false, e.g. submitting) → nothing happens', async () => {
    const onClose = vi.fn();
    render(
      <Harness live={false}>
        <Modal open onClose={onClose} title="Locked" dismissible={false}>
          body
        </Modal>
      </Harness>,
    );
    await back();
    await back();
    expect(onClose).not.toHaveBeenCalled();
    expect(minimize).not.toHaveBeenCalled();
  });

  it('nothing open → minimise called once per press', async () => {
    render(<Harness live={false} />);
    await back();
    expect(minimize).toHaveBeenCalledTimes(1);
  });
});

describe('listener lifecycle', () => {
  it('web (isNative false) → no listener is installed', async () => {
    native = false;
    render(<Harness live={false} />);
    await act(async () => undefined);
    expect(adds).toBe(0);
    expect(captured).toBeNull();
  });

  it('StrictMode double mount → exactly one active listener; unmount removes it', async () => {
    const { unmount } = render(
      <StrictMode>
        <Harness live={false} />
      </StrictMode>,
    );
    await act(async () => undefined);
    expect(adds - removes).toBe(1);
    unmount();
    await act(async () => undefined);
    expect(adds - removes).toBe(0);
  });

  it('after unmount a late native event does nothing (no minimise)', async () => {
    const { unmount } = render(<Harness live={false} />);
    await act(async () => undefined);
    const cb = captured!;
    unmount();
    await act(async () => cb({ canGoBack: false }));
    expect(minimize).not.toHaveBeenCalled();
  });

  it('the live run registers one back handler only (StrictMode): one press → one confirm, no minimise', async () => {
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    await toRunning();
    await back();
    expect(screen.getAllByText('Discard this run?')).toHaveLength(1);
    expect(minimize).not.toHaveBeenCalled();
    expect(watchCount).toBeGreaterThanOrEqual(1);
  });
});

describe('history guard race (QA finding O-1, fixed 2026-12-07)', () => {
  it('O-1 regression: unmount, then remount before the cleanup popstate is delivered → the new screen stays open', async () => {
    let setOpen: (v: boolean) => void = () => undefined;
    const onExit = vi.fn();
    function Toggle() {
      const [open, set] = useState(true);
      setOpen = set;
      return open ? (
        <LiveRunContainer userId={USER_ID} onLogged={() => undefined} onExit={() => { onExit(); set(false); }} onOpenManualLog={() => undefined} />
      ) : (
        <p>closed</p>
      );
    }
    const realBack = window.history.back.bind(window.history);
    let reopenedInsideBack = false;
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {
      realBack(); // jsdom queues the traversal + popstate for a later task
      if (!reopenedInsideBack) {
        reopenedInsideBack = true;
        // Re-open synchronously: the new screen mounts AFTER back() ran but BEFORE its popstate is delivered.
        act(() => setOpen(true));
      }
    });
    try {
      render(<Toggle />);
      await waitFor(() => expect(onFix).not.toBeNull()); // first screen is up (acquiring)
      const firstId = (window.history.state as { liveRunId?: string } | null)?.liveRunId;
      expect(firstId).toBeTruthy();

      act(() => setOpen(false)); // unmount → deferred cleanup back()
      await waitFor(() => expect(backSpy).toHaveBeenCalledTimes(1));
      expect(reopenedInsideBack).toBe(true);

      // Let the stale popstate be delivered (and anything it might trigger).
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
      expect(screen.queryByText('closed')).toBeNull();
      expect(screen.getByRole('dialog', { name: 'GPS run' })).toBeInTheDocument();
      expect(onExit).not.toHaveBeenCalled();
      // The new screen armed its OWN guard entry once the stale popstate was consumed.
      const st = window.history.state as { liveRun?: boolean; liveRunId?: string } | null;
      expect(st?.liveRun).toBe(true);
      expect(st?.liveRunId).toBeTruthy();
      expect(st?.liveRunId).not.toBe(firstId);
      expect(backSpy).toHaveBeenCalledTimes(1);

      // The guard of the new screen still works: browser back while not running closes it.
      await act(async () => {
        window.history.back();
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(screen.getByText('closed')).toBeInTheDocument();
      expect(onExit).toHaveBeenCalledTimes(1);
    } finally {
      backSpy.mockRestore();
    }
  });
});
