/**
 * Sprint 4 E9: the live GPS run state machine (D9.6 container logic as a hook). Owns:
 *  - the permission flow and the GeoSource watch lifecycle (cleared on Finish, Discard, close and unmount,
 *    which includes a session expiry because MainApp unmounts),
 *  - the 1 s UI tick from `performance.now()` (monotonic) and the 24 h auto-finish (R9.4),
 *  - start gating and GPS quality (R9.10, R9.11), track filtering via the pure `liveRunTrack` module,
 *  - the Screen Wake Lock (R9.20) and the background-gap notice,
 *  - the history/back-button guard + beforeunload while running (R9.14),
 *  - Finish → frozen payload + ONE idempotency key per finished run, reused for every retry (R9.13),
 *  - the pending run in localStorage, payload only (R9.15),
 *  - Sprint 5 (D12.8): the simplified route (`route_data`) frozen IN MEMORY next to the payload and key, sent with
 *    the run, dropped by the R12.7 fallback; never written to localStorage (R12.10), so "Save now" sends no route,
 *  - `onLogged(result)` → the caller maps `result.balance` exactly like LogRunContainer.
 * Everything that device callbacks read goes through refs, so late callbacks never see stale state.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  GpsQuality,
  LatLngTuple,
  LiveRunMapProps,
  LiveRunPhase,
  LiveRunPosition,
  LiveRunScreenProps,
  PendingRunSummary,
  RunLogError,
  RunLogResult,
  RunPayload,
} from '../components';
import { runPointsFor } from '../components/shared/validation';
import { toApiError } from '../api';
import { getGeoSource, toGeoError, type GeoError, type GeoPermission } from '../geo';
import {
  addFix,
  checkFix,
  createTrackState,
  durationSecondsFor,
  elapsedSecondsBetween,
  flooredMeters,
  gpsQualityFor,
  GAP_SECONDS,
  isValidFix,
  MAX_DURATION_S,
  MIN_RUN_M,
  NO_FIX_AFTER_MS,
  paceSecondsPerKm,
  START_WAIT_MS,
  toPayload,
  type GeoFix,
  type RoutePoint,
  type TrackState,
} from '../liveRunTrack';
import { toRouteData } from '../routeSimplify';
import { pushBackHandler } from '../backButton';
import { newIdempotencyKey } from './idempotency';
import { clearPendingRun, loadPendingRun, savePendingRun, type PendingRunEntry } from './pendingRun';
import { MAX_ATTEMPTS, submitRunWithRoute } from './runSubmit';

/** R9.15: on these the pending entry is removed (the run can never succeed as stored). */
export const TERMINAL_RUN_CODES: ReadonlySet<string> = new Set([
  'VALIDATION_ERROR',
  'SPEED_LIMIT_EXCEEDED',
  'RUN_ALREADY_LOGGED',
  'IDEMPOTENCY_KEY_MISMATCH',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_KEY_INVALID',
]);

/** While running, a dead watch (error) is restarted at most this often. */
const WATCH_RESTART_MS = 10_000;
const TICK_MS = 1_000;

const RUN_PHASES: ReadonlySet<LiveRunPhase> = new Set<LiveRunPhase>(['running', 'confirm-finish', 'confirm-discard']);
const isRunPhase = (p: LiveRunPhase) => RUN_PHASES.has(p);
const isBusy = (p: LiveRunPhase) => p === 'submitting' || p === 'retrying';

export interface UseLiveRunOptions {
  userId: number;
  /** 201 or 200 replay. `result.balance` is the server's settled balance (never old + points). */
  onLogged: (result: RunLogResult) => void;
  /** Close the live run screen (the caller unmounts it). */
  onExit: () => void;
  /** "Log manually instead": the screen is closed first, then this is called. */
  onOpenManualLog: () => void;
  /** ONBOARDING_INCOMPLETE "Complete setup". */
  onCompleteOnboarding?: () => void;
}

export type LiveRunMapData = Pick<LiveRunMapProps, 'track' | 'position' | 'follow' | 'onUserPan' | 'onRecenter'>;

export interface UseLiveRunResult {
  /** Every LiveRunScreen prop except `mapSlot`. */
  screen: Omit<LiveRunScreenProps, 'mapSlot'>;
  map: LiveRunMapData;
}

/**
 * History guard bookkeeping (R9.14), module-level because it spans instances:
 * - `pendingHistoryBack`: an unmounted instance's deferred history.back(); a StrictMode remount (or a re-open in
 *   the same task) cancels it and adopts the entry.
 * - `staleBackPending` / `staleBackEvent`: that back() has run but its popstate is not delivered yet. A one-shot
 *   listener, registered when back() is called (so it runs BEFORE any newer instance's listener), records the
 *   event; newer instances ignore exactly that event and only then push their own entry (QA finding O-1).
 * Every guard entry is tagged `{ liveRun: true, liveRunId }`, so an instance only ever reacts to its own entry.
 */
let pendingHistoryBack: ReturnType<typeof setTimeout> | null = null;
let staleBackPending = false;
let staleBackEvent: Event | null = null;
let guardSeq = 0;

type GuardState = { liveRun?: boolean; liveRunId?: string } | null;
const guardState = () => window.history.state as GuardState;

function phaseForGeoError(e: GeoError): LiveRunPhase {
  if (e.kind === 'denied') return 'permission-denied';
  if (e.kind === 'unsupported') return 'unsupported';
  return 'location-off'; // location-off, unavailable (browser POSITION_UNAVAILABLE), timeout during a check
}

const asGeoError = (err: unknown): GeoError =>
  err && typeof err === 'object' && 'kind' in err && typeof (err as GeoError).kind === 'string' ? (err as GeoError) : toGeoError(err);

const summaryOf = (e: PendingRunEntry | null): PendingRunSummary | null =>
  e ? { startedAt: e.payload.started_at, distanceKm: e.payload.distance_km } : null;

export function useLiveRun(opts: UseLiveRunOptions): UseLiveRunResult {
  const { userId } = opts;
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const geoRef = useRef(getGeoSource());
  const geo = geoRef.current;
  const [platform] = useState(() => geo.platform());

  /* ------------------------------------------------------------ state (rendered) */
  const [phase, setPhaseState] = useState<LiveRunPhase>('checking');
  const [elapsedSeconds, setElapsed] = useState(0);
  const [distanceM, setDistanceM] = useState(0);
  const [gpsQuality, setGpsQuality] = useState<GpsQuality>('none');
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [startEnabled, setStartEnabled] = useState(false);
  const [weakSignalHint, setWeakSignalHint] = useState(false);
  const [gapNotice, setGapNotice] = useState<{ minutes: number } | null>(null);
  const [pendingRun, setPendingRun] = useState<PendingRunSummary | null>(() => summaryOf(loadPendingRun(userId)));
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [error, setError] = useState<RunLogError | null>(null);
  const [result, setResult] = useState<RunLogResult | null>(null);
  /** R12.13: true only when the POST that succeeded carried `route_data`. */
  const [routeSaved, setRouteSaved] = useState(false);
  const [track, setTrack] = useState<LatLngTuple[]>(() => []);
  const [position, setPosition] = useState<LiveRunPosition | null>(null);
  const [follow, setFollow] = useState(true);

  /* ------------------------------------------------------------ refs (device callbacks read these) */
  const phaseRef = useRef<LiveRunPhase>('checking');
  const mountedRef = useRef(false);
  const flowGenRef = useRef(0); // permission flow generation
  const watchGenRef = useRef(0); // watch generation (bumped on every stop)
  const sendGenRef = useRef(0);
  const stopRef = useRef<(() => Promise<void>) | null>(null);
  const watchBrokenRef = useRef(false);
  const lastWatchStartRef = useRef(0);
  const trackRef = useRef<TrackState>(createTrackState());
  const startPerfRef = useRef<number | null>(null);
  const startMsRef = useRef(0);
  const acquireStartRef = useRef<number | null>(null);
  const goodFixSeenRef = useRef(false);
  const lastFixPerfRef = useRef<number | null>(null);
  const accuracyRef = useRef<number | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  /** R9.13 + D12.8: the frozen run. `routeData` lives in memory only (never in localStorage, R12.10). */
  const frozenRef = useRef<{ payload: RunPayload; key: string; routeData: RoutePoint[] | null } | null>(null);
  const wakeRef = useRef<WakeLockSentinel | null>(null);

  const setPhase = (p: LiveRunPhase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };

  /* ------------------------------------------------------------ wake lock (R9.20; silent when unsupported) */
  const acquireWakeLock = async () => {
    try {
      if (typeof navigator === 'undefined' || !('wakeLock' in navigator) || !navigator.wakeLock) return;
      if (wakeRef.current && !wakeRef.current.released) return;
      const sentinel = await navigator.wakeLock.request('screen');
      if (!mountedRef.current || !isRunPhase(phaseRef.current)) {
        void sentinel.release().catch(() => undefined);
        return;
      }
      wakeRef.current = sentinel;
    } catch {
      /* not allowed (e.g. hidden page, battery saver) or unsupported: the guidance copy covers it */
    }
  };
  const releaseWakeLock = () => {
    const s = wakeRef.current;
    wakeRef.current = null;
    if (s && !s.released) void s.release().catch(() => undefined);
  };

  /* ------------------------------------------------------------ watch lifecycle */
  const stopWatch = () => {
    watchGenRef.current += 1;
    const stop = stopRef.current;
    stopRef.current = null;
    if (stop) void stop().catch(() => undefined);
  };

  const handleFix = (fix: GeoFix) => {
    const nowPerf = performance.now();
    const nowMs = Date.now();
    if (isValidFix(fix)) {
      lastFixPerfRef.current = nowPerf;
      accuracyRef.current = fix.accuracy;
      setAccuracyM(fix.accuracy);
      setPosition({ lat: fix.lat, lng: fix.lng, accuracyM: fix.accuracy });
      setGpsQuality(gpsQualityFor(fix.accuracy, nowPerf, nowPerf));
    }
    const p = phaseRef.current;
    if (p === 'acquiring' || p === 'ready') {
      // R9.10: Start unlocks on the first fix that passes R9.7. Fixes before Start never count.
      if (checkFix(fix, nowMs) === null) {
        goodFixSeenRef.current = true;
        setStartEnabled(true);
        setWeakSignalHint(false);
        if (p === 'acquiring') setPhase('ready');
      }
      return;
    }
    if (isRunPhase(p)) {
      const prev = trackRef.current;
      const r = addFix(prev, fix, nowMs);
      trackRef.current = r.state;
      if (r.state.track !== prev.track) setTrack(r.state.track); // new array only when a point was added
      setDistanceM(flooredMeters(r.state.totalM));
    }
  };

  const handleError = (e: GeoError) => {
    if (e.kind === 'timeout') return; // R9.19: stay acquiring/weak; the watch keeps going
    const p = phaseRef.current;
    if (isRunPhase(p)) {
      // Never abort a run on a GPS error: the timer keeps going, quality drops to "none", the watch is retried.
      watchBrokenRef.current = true;
      return;
    }
    if (p === 'checking' || p === 'acquiring' || p === 'ready' || p === 'explain-permission') {
      stopWatch();
      setPhase(phaseForGeoError(e));
    }
  };

  const startWatch = async () => {
    stopWatch();
    const myGen = watchGenRef.current;
    const live = () => mountedRef.current && myGen === watchGenRef.current;
    watchBrokenRef.current = false;
    lastWatchStartRef.current = performance.now();
    try {
      const stop = await geo.watch(
        (f) => {
          if (live()) handleFixRef.current(f);
        },
        (e) => {
          if (live()) handleErrorRef.current(e);
        },
      );
      if (!live()) {
        void stop().catch(() => undefined);
        return;
      }
      stopRef.current = stop;
    } catch (err) {
      if (live()) handleErrorRef.current(asGeoError(err));
    }
  };

  // Device callbacks always call the latest closures.
  const handleFixRef = useRef(handleFix);
  handleFixRef.current = handleFix;
  const handleErrorRef = useRef(handleError);
  handleErrorRef.current = handleError;

  const startAcquiring = () => {
    acquireStartRef.current = performance.now();
    goodFixSeenRef.current = false;
    setStartEnabled(false);
    setWeakSignalHint(false);
    setPhase('acquiring');
    void startWatch();
  };

  /** Permission flow (R9.17, R9.18). `request`: native → requestPermissions; web → watch (the browser prompts). */
  const begin = async (mode: 'check' | 'request') => {
    const myGen = ++flowGenRef.current;
    const current = () => mountedRef.current && myGen === flowGenRef.current;
    stopWatch();
    if (!geo.supported()) {
      setPhase('unsupported');
      return;
    }
    if (mode === 'request' && platform === 'web') {
      startAcquiring();
      return;
    }
    setPhase('checking');
    try {
      const perm: GeoPermission = mode === 'request' ? await geo.request() : await geo.check();
      if (!current()) return;
      if (perm === 'granted') startAcquiring();
      else if (perm === 'prompt') setPhase('explain-permission');
      else if (perm === 'approximate') setPhase('approximate-only');
      else setPhase('permission-denied');
    } catch (err) {
      if (current()) setPhase(phaseForGeoError(asGeoError(err)));
    }
  };

  /* ------------------------------------------------------------ run lifecycle */
  const resetRun = () => {
    trackRef.current = createTrackState();
    setTrack(trackRef.current.track);
    startPerfRef.current = null;
    frozenRef.current = null;
    setElapsed(0);
    setDistanceM(0);
    setGapNotice(null);
    setError(null);
    setResult(null);
    setRouteSaved(false);
    setRetryAttempt(0);
    setFollow(true);
  };

  const send = async () => {
    const frozen = frozenRef.current;
    if (!frozen || isBusy(phaseRef.current)) return;
    const gen = ++sendGenRef.current;
    const isCurrent = () => mountedRef.current && gen === sendGenRef.current;
    setError(null);
    setRetryAttempt(0);
    setPhase('submitting');
    try {
      const outcome = await submitRunWithRoute(frozen.payload, frozen.key, frozen.routeData, {
        onRetry: (attempt) => {
          setRetryAttempt(attempt);
          setPhase('retrying');
        },
        // R12.7: the server rejected only the route; it is re-sent once without it. Later "Try again"s of this run
        // (same key) then also go without the route, since the server will not accept it.
        onRouteRejected: () => {
          if (frozenRef.current === frozen) frozen.routeData = null;
        },
        isCurrent,
      });
      if (!outcome || !isCurrent()) return;
      const data = outcome.result;
      // 201 and 200 replay are the same success.
      clearPendingRun(userId);
      setPendingRun(null);
      frozenRef.current = null;
      setResult(data);
      setRouteSaved(outcome.routeSaved);
      setPhase('success');
      optsRef.current.onLogged(data);
    } catch (err) {
      if (!isCurrent()) return;
      const e = toApiError<RunLogError>(err);
      if (TERMINAL_RUN_CODES.has(e.code)) {
        clearPendingRun(userId);
        setPendingRun(null);
      }
      // NETWORK_ERROR, ROLLED_BACK, 5xx, ONBOARDING_INCOMPLETE, 401: the pending entry stays (same key later).
      setError(e);
      setPhase('error');
    }
  };

  /** R9.12: freeze, then too-short (nothing sent) or persist + send with ONE new key. */
  const finishRun = () => {
    if (startPerfRef.current == null) return;
    stopWatch();
    releaseWakeLock();
    const durationSeconds = durationSecondsFor(performance.now() - startPerfRef.current);
    const distM = flooredMeters(trackRef.current.totalM);
    setElapsed(durationSeconds);
    setDistanceM(distM);
    if (distM < MIN_RUN_M) {
      setPhase('too-short');
      return;
    }
    const payload = toPayload(trackRef.current, startMsRef.current, durationSeconds);
    const key = newIdempotencyKey();
    // R12.4/R12.5: simplified route (≤ 2 000 points, 6 decimals), or null (< 2 points → field omitted).
    const routeData = toRouteData(trackRef.current);
    frozenRef.current = { payload, key, routeData };
    // Persist BEFORE the first POST (payload + key only; never coordinates, R12.10).
    savePendingRun(userId, { payload, idempotency_key: key, saved_at: new Date().toISOString() });
    void send();
  };

  const exit = () => {
    flowGenRef.current += 1;
    stopWatch();
    releaseWakeLock();
    optsRef.current.onExit();
  };

  /* ------------------------------------------------------------ timer tick (1 s, monotonic) */
  const tick = () => {
    const now = performance.now();
    const p = phaseRef.current;
    setGpsQuality(gpsQualityFor(accuracyRef.current, lastFixPerfRef.current, now));
    if ((p === 'acquiring' || p === 'ready') && !goodFixSeenRef.current && acquireStartRef.current != null) {
      if (now - acquireStartRef.current >= START_WAIT_MS) {
        setWeakSignalHint(true);
        setStartEnabled(true);
        if (p === 'acquiring') setPhase('ready');
      }
    }
    if (isRunPhase(p) && startPerfRef.current != null) {
      const elapsedMs = now - startPerfRef.current;
      if (elapsedMs >= MAX_DURATION_S * 1000) {
        finishRun(); // R9.4 24 h cap: auto-finish, normal send flow
        return;
      }
      setElapsed(elapsedSecondsBetween(startPerfRef.current, now));
      const stale = lastFixPerfRef.current == null || now - lastFixPerfRef.current > NO_FIX_AFTER_MS;
      if ((watchBrokenRef.current || (stale && !stopRef.current)) && now - lastWatchStartRef.current > WATCH_RESTART_MS) {
        void startWatch();
      }
    }
  };

  /* ------------------------------------------------------------ visibility (wake lock, gap notice) */
  const onVisibility = () => {
    const now = performance.now();
    if (document.visibilityState === 'hidden') {
      hiddenAtRef.current = now;
      return;
    }
    const hiddenAt = hiddenAtRef.current;
    hiddenAtRef.current = null;
    const p = phaseRef.current;
    if (isRunPhase(p)) {
      void acquireWakeLock(); // the sentinel is released by the browser when the page is hidden
      if (hiddenAt != null && now - hiddenAt > GAP_SECONDS * 1000) {
        setGapNotice({ minutes: Math.max(1, Math.round((now - hiddenAt) / 60_000)) });
      }
    }
    // Fixes stopped while hidden: restart a watch that has gone quiet (foreground-only, R9.1).
    const quiet = lastFixPerfRef.current == null || now - lastFixPerfRef.current > NO_FIX_AFTER_MS;
    if ((isRunPhase(p) || p === 'acquiring' || p === 'ready') && (watchBrokenRef.current || quiet)) void startWatch();
  };

  /* ------------------------------------------------------------ back button / browser back (R9.14) */
  /**
   * The one leave-guard used by browser back (popstate) and the Android hardware back button (backButton.ts).
   * running / confirm-finish → "Discard this run?"; confirm-discard and submitting/retrying → stay;
   * any other phase → close the screen (same as the X button outside a run).
   */
  const onBackRequest = (): 'stay' | 'exit' => {
    const p = phaseRef.current;
    if (isRunPhase(p) || isBusy(p)) {
      if (p === 'running' || p === 'confirm-finish') setPhase('confirm-discard');
      return 'stay';
    }
    exit();
    return 'exit';
  };

  const guardIdRef = useRef('');
  if (!guardIdRef.current) guardIdRef.current = `lr${Date.now().toString(36)}-${(guardSeq += 1)}`;
  /** Pushes this instance's guard entry unless it is already on top. */
  const ensureOwnEntry = () => {
    if (guardState()?.liveRunId !== guardIdRef.current) {
      window.history.pushState({ liveRun: true, liveRunId: guardIdRef.current }, '');
    }
  };

  const onPopState = (e: Event) => {
    if (e === staleBackEvent) {
      // The previous instance's cleanup back() landed: not about us. Our push was deferred until now.
      if (mountedRef.current) ensureOwnEntry();
      return;
    }
    // Only react when OUR entry was popped (it is no longer the current one).
    if (guardState()?.liveRunId === guardIdRef.current) return;
    // Put it back while we stay (when exiting it is already gone, so unmount won't go back).
    if (onBackRequest() === 'stay') ensureOwnEntry();
  };

  const latest = useRef({ tick, onVisibility, onPopState, onBackRequest });
  latest.current = { tick, onVisibility, onPopState, onBackRequest };

  /* ------------------------------------------------------------ mount / unmount */
  useEffect(() => {
    mountedRef.current = true;
    void begin('check');
    const interval = window.setInterval(() => latest.current.tick(), TICK_MS);
    const vis = () => latest.current.onVisibility();
    document.addEventListener('visibilitychange', vis);

    const cancelledBack = pendingHistoryBack != null;
    if (pendingHistoryBack) {
      clearTimeout(pendingHistoryBack);
      pendingHistoryBack = null;
    }
    if (cancelledBack && guardState()?.liveRun) {
      // StrictMode remount / same-task re-open: adopt the previous instance's entry (no extra entry).
      window.history.replaceState({ liveRun: true, liveRunId: guardIdRef.current }, '');
    } else if (!staleBackPending) {
      ensureOwnEntry();
    } // else: a previous cleanup back() is in flight; onPopState pushes our entry once its popstate is consumed.
    // Safety net: should that popstate never arrive, stop waiting and arm the guard anyway.
    const deferTimer = staleBackPending
      ? window.setTimeout(() => {
          if (!staleBackPending || !mountedRef.current) return;
          staleBackPending = false;
          ensureOwnEntry();
        }, 1_000)
      : null;
    const pop = (e: Event) => latest.current.onPopState(e);
    window.addEventListener('popstate', pop);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (isRunPhase(phaseRef.current) || isBusy(phaseRef.current)) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    // Android hardware back (native only; registered globally by App via installBackButton): no history
    // round-trip, so it cannot double-fire or leave an extra entry. Always consumed while this screen is open.
    const removeBack = pushBackHandler(() => {
      if (mountedRef.current) latest.current.onBackRequest();
      return true;
    });

    return () => {
      if (deferTimer != null) window.clearTimeout(deferTimer);
      removeBack();
      mountedRef.current = false;
      flowGenRef.current += 1;
      sendGenRef.current += 1;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('popstate', pop);
      window.removeEventListener('beforeunload', beforeUnload);
      stopWatch();
      releaseWakeLock();
      // Remove our history entry if it is still on top (deferred so a StrictMode remount can cancel it).
      const myId = guardIdRef.current;
      pendingHistoryBack = setTimeout(() => {
        pendingHistoryBack = null;
        if (guardState()?.liveRunId !== myId) return;
        staleBackPending = true;
        staleBackEvent = null;
        window.addEventListener(
          'popstate',
          (ev) => {
            staleBackPending = false;
            staleBackEvent = ev;
          },
          { once: true },
        );
        window.history.back();
      }, 0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ------------------------------------------------------------ screen callbacks */
  const onRequestPermission = () => void begin('request');
  const onRetryPermission = () => {
    // Native approximate/denied: ask again (Android offers "precise" / the prompt unless "don't ask again").
    const p = phaseRef.current;
    void begin(platform === 'android' && (p === 'approximate-only' || p === 'permission-denied') ? 'request' : 'check');
  };
  const onOpenManualLog = () => {
    exit();
    optsRef.current.onOpenManualLog();
  };

  const onStart = () => {
    const p = phaseRef.current;
    if (p !== 'ready' && p !== 'acquiring') return;
    if (!startEnabled || pendingRun) return; // R9.15: one pending run at a time
    resetRun();
    startPerfRef.current = performance.now();
    startMsRef.current = Date.now();
    setPhase('running');
    void acquireWakeLock();
    if (!stopRef.current) void startWatch(); // normally the acquiring watch simply continues (R9.10)
  };

  const onFinish = () => {
    if (phaseRef.current === 'running') setPhase('confirm-finish');
  };
  const onConfirmFinish = () => {
    if (phaseRef.current === 'confirm-finish') finishRun();
  };
  const onKeepRunning = () => {
    const p = phaseRef.current;
    if (p === 'confirm-finish' || p === 'confirm-discard') setPhase('running');
    else if (p === 'too-short' && startPerfRef.current != null) {
      // Same started_at and track; the key frozen at the next Finish is a new one (no POST was made).
      frozenRef.current = null;
      setPhase('running');
      void acquireWakeLock();
      void startWatch();
    }
  };

  const onClose = () => {
    const p = phaseRef.current;
    if (isBusy(p)) return;
    if (p === 'running' || p === 'confirm-finish') {
      setPhase('confirm-discard');
      return;
    }
    if (p === 'confirm-discard') return;
    exit(); // includes success (the screen maps its X to onDone there) and error (a kept pending run stays stored)
  };

  const onConfirmDiscard = () => {
    const p = phaseRef.current;
    if (isBusy(p)) return;
    if (p === 'error') {
      clearPendingRun(userId);
      setPendingRun(null);
    }
    frozenRef.current = null;
    exit();
  };

  const onTryAgain = () => {
    if (phaseRef.current !== 'error' || !frozenRef.current) return;
    void send(); // same payload, same key
  };

  const onSavePending = () => {
    if (isBusy(phaseRef.current) || isRunPhase(phaseRef.current)) return;
    const entry = loadPendingRun(userId);
    if (!entry) {
      setPendingRun(null);
      return;
    }
    flowGenRef.current += 1; // cancel a permission check in flight
    stopWatch();
    resetRun();
    // R12.10 / S5-A-2: a stored pending run has no route, so "Save now" sends exactly the four S2 keys.
    frozenRef.current = { payload: entry.payload, key: entry.idempotency_key, routeData: null };
    setDistanceM(Math.round(entry.payload.distance_km * 1000));
    setElapsed(entry.payload.duration_seconds);
    void send();
  };

  const onDiscardPending = () => {
    clearPendingRun(userId);
    setPendingRun(null);
  };

  const onDismissGapNotice = () => setGapNotice(null);
  const onDone = () => exit();
  const onStartAnother = () => {
    if (phaseRef.current !== 'success') return;
    resetRun();
    void begin('check');
  };
  const onCompleteOnboarding = opts.onCompleteOnboarding
    ? () => {
        const fn = optsRef.current.onCompleteOnboarding;
        exit();
        fn?.();
      }
    : undefined;

  const onUserPan = useCallback(() => setFollow(false), []);
  const onRecenter = useCallback(() => setFollow(true), []);

  return {
    screen: {
      phase,
      platform,
      elapsedSeconds,
      distanceM,
      pointsPreview: runPointsFor(distanceM),
      paceSecondsPerKm: paceSecondsPerKm(distanceM, elapsedSeconds),
      gpsQuality,
      accuracyM,
      startEnabled,
      weakSignalHint,
      gapNotice,
      pendingRun,
      retryAttempt,
      maxRetries: MAX_ATTEMPTS,
      error,
      result,
      routeSaved,
      onRequestPermission,
      onRetryPermission,
      onOpenManualLog,
      onStart,
      onFinish,
      onConfirmFinish,
      onKeepRunning,
      onClose,
      onConfirmDiscard,
      onTryAgain,
      onDiscardPending,
      onSavePending,
      onDismissGapNotice,
      onDone,
      onCompleteOnboarding,
      onStartAnother,
    },
    map: { track, position, follow, onUserPan, onRecenter },
  };
}
