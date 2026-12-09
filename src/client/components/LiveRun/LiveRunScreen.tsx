import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { RUN_LIMITS } from '../constants';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { Spinner } from '../shared/Spinner';
import { cx } from '../shared/cx';
import { formatClock, formatDateTime, formatDistanceKm, formatLiveKm, formatPace, formatPoints, formatSpeedKmh } from '../shared/format';
import { exceedsRunSpeedLimit } from '../shared/validation';
import { RunSummary } from '../Runs/RunSummary';
import { getRunErrorCopy } from '../Runs/runErrorCopy';
import type { AppPlatform, GpsQuality, LiveRunPhase, PendingRunSummary, RunLogError, RunLogResult } from '../types';

/**
 * Sprint 4 E9 Live GPS run screen (UX notes 2–8). Presentational only: no timers, no geolocation, no fetch,
 * no Leaflet. The container (`LiveRunContainer`) owns the phase machine, the watch, the 1 s tick, the wake
 * lock, the history guard, the idempotency key, persistence and the POST; it passes everything in here.
 * The map is injected through `mapSlot` (the lazily loaded `LiveRunMap`), so this component runs in jsdom.
 */
export interface LiveRunScreenProps {
  phase: LiveRunPhase;
  platform: AppPlatform;
  /** Whole seconds since Start (the container ticks it every 1 s from performance.now()). Frozen after Finish. */
  elapsedSeconds: number;
  /** Floored metres (R9.5). Shown as `x.xx km`, never rounded up. Frozen after Finish. */
  distanceM: number;
  /** `runPointsFor(distanceM)`. */
  pointsPreview: number;
  /** Average pace; `null` under 100 m (shown as "–:––"). */
  paceSecondsPerKm: number | null;
  /** R9.11 quality band. */
  gpsQuality: GpsQuality;
  /** Last fix accuracy in metres, `null` before any fix. */
  accuracyM: number | null;
  /** R9.10: true after the first good fix or 30 s. The screen also keeps Start disabled while `pendingRun` is set. */
  startEnabled: boolean;
  /** R9.10: 30 s without a good fix → show the weak-signal hint above Start. */
  weakSignalHint: boolean;
  /** R9.20 banner while running. `null` hides it. */
  gapNotice?: { minutes: number } | null;
  /** R9.15 banner in the pre-run phases. `null` hides it. */
  pendingRun?: PendingRunSummary | null;
  /** For `retrying`: the attempt in progress and the max (e.g. 2 of 3). */
  retryAttempt?: number;
  maxRetries?: number;
  /** POST /api/runs error (or client NETWORK_ERROR). Read in `error`. */
  error?: RunLogError | null;
  /** 201 / 200-replay body. Read in `success` (both look the same). */
  result?: RunLogResult | null;
  /**
   * Sprint 5 R12.13: true when the successful POST (201 / 200 replay) carried `route_data`. Shows "Route saved. View it
   * from Points history." in `success`. False/omitted after the R12.7 fallback (route dropped), for "Save now" of a
   * pending run (no route, S5-A-2) and for tracks under 2 points.
   */
  routeSaved?: boolean;
  /** The lazy `LiveRunMap` inside `<Suspense>`. Rendered in acquiring / ready / running / confirm-*. */
  mapSlot: ReactNode;

  /** `explain-permission`: "Allow location" → OS / browser prompt. */
  onRequestPermission: () => void;
  /** `permission-denied` / `approximate-only` / `location-off`: "Try again" → re-check permission + watch. */
  onRetryPermission: () => void;
  /** "Log manually instead" / "Log a run instead" → close this screen and open `LogRunModal`. */
  onOpenManualLog: () => void;
  /** "Start run" (ready). */
  onStart: () => void;
  /** "Finish" while running → container sets `confirm-finish` (the watch keeps going until confirmed). */
  onFinish: () => void;
  /** "Finish" in the confirm dialog → freeze payload + key, then `too-short` or `submitting`. */
  onConfirmFinish: () => void;
  /** "Keep running" in confirm-finish, confirm-discard and too-short → back to `running` (same `started_at`). */
  onKeepRunning: () => void;
  /** X button / Escape (not while busy). While running the container shows `confirm-discard`; otherwise it closes. */
  onClose: () => void;
  /** "Discard" in confirm-discard, too-short and error → drop the run (and its pending entry) and close/reset. */
  onConfirmDiscard: () => void;
  /** "Try again" in `error` (retryable codes) → resend the SAME payload with the SAME key. */
  onTryAgain: () => void;
  /** Pending banner "Discard" (after an inline confirm) → clear the pending entry. */
  onDiscardPending: () => void;
  /** Pending banner "Save now" → send the stored payload with the stored key (→ submitting). */
  onSavePending: () => void;
  /** Gap banner "Dismiss". */
  onDismissGapNotice: () => void;
  /** "Done" in success (and the X button there). */
  onDone: () => void;
  /** ONBOARDING_INCOMPLETE: "Complete setup". Omit to show only Close. */
  onCompleteOnboarding?: () => void;
  /** Success: "Start another run" (new key for the next run). Omit to hide. */
  onStartAnother?: () => void;
}

/* ------------------------------------------------------------------ */
/* Copy (exported so tests and the handoff stay in sync)               */
/* ------------------------------------------------------------------ */

export const LIVE_RUN_COPY = {
  title: 'GPS run',
  /** R9.1 mandatory foreground-only guidance (ready + running). */
  foreground:
    'Keep Running & Earning open and your screen on while you run. Tracking pauses if you lock the phone or switch apps.',
  webInfo: 'GPS tracking works best in the Running & Earning Android app.',
  weakSignal: 'Weak GPS signal: you can start, but distance may be under-counted until the signal improves',
  tooShort: "Runs under 0.1 km can't earn points",
  unsupported: 'GPS tracking needs a secure (https) connection and location support. Use Log a run instead.',
  locationOff: 'Location is turned off. Turn on Location in your phone’s quick settings, then tap Try again.',
  savedOnPhone: 'Your run is saved on this phone.',
  /** Sprint 5 R12.13 (S5-Q-1 approved): pre-permission explainer, third bullet. */
  routeExplainer:
    'When you finish, we save your distance, time and a simplified map of your route to your account, so you can view it later.',
  /** Sprint 5 R12.13: success line, only when the POST carried a route and returned 201/200 (`routeSaved`). */
  routeSaved: 'Route saved. View it from Points history.',
  /** Sprint 5 (PO, 2026-12-09): "Finish run?" confirm dialog, shown when the run is long enough to be saved. */
  finishRouteNote: 'A simplified map of your route will be saved to your account.',
} as const;

const MAP_PHASES: ReadonlySet<LiveRunPhase> = new Set<LiveRunPhase>(['acquiring', 'ready', 'running', 'confirm-finish', 'confirm-discard']);
const PRE_RUN_PHASES: ReadonlySet<LiveRunPhase> = new Set<LiveRunPhase>([
  'checking',
  'explain-permission',
  'permission-denied',
  'approximate-only',
  'location-off',
  'unsupported',
  'acquiring',
  'ready',
]);

/* ------------------------------------------------------------------ */
/* Icons                                                               */
/* ------------------------------------------------------------------ */

const ICON = {
  pin: 'M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0zM15 11a3 3 0 11-6 0 3 3 0 016 0z',
  check: 'M5 13l4 4L19 7',
  warn: 'M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z',
  info: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  lock: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z',
  close: 'M6 18L18 6M6 6l12 12',
  ruler: 'M13 10V3L4 14h7v7l9-11h-7z',
} as const;

function Svg({ d, className }: { d: string; className?: string }) {
  return (
    <svg className={cx('h-6 w-6', className)} fill="none" stroke="currentColor" strokeWidth={2.25} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d={d} />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* GPS quality chip (text + bars; never colour only)                   */
/* ------------------------------------------------------------------ */

const GPS_CHIP: Record<GpsQuality, { label: string; bars: number; cls: string }> = {
  good: { label: 'GPS good', bars: 3, cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  fair: { label: 'GPS fair', bars: 2, cls: 'border-amber-200 bg-amber-50 text-amber-900' },
  weak: { label: 'GPS weak', bars: 1, cls: 'border-rose-200 bg-rose-50 text-rose-800' },
  none: { label: 'No GPS signal', bars: 0, cls: 'border-slate-300 bg-slate-100 text-slate-700' },
};

export function GpsQualityChip({ quality, accuracyM }: { quality: GpsQuality; accuracyM: number | null }) {
  const c = GPS_CHIP[quality];
  const acc = quality !== 'none' && accuracyM != null && Number.isFinite(accuracyM) ? ` ±${Math.round(accuracyM)} m` : '';
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold', c.cls)} data-testid="gps-quality">
      <span className="flex items-end gap-0.5" aria-hidden="true">
        {[1, 2, 3].map((i) => (
          <span key={i} className={cx('w-1 rounded-sm', i === 1 ? 'h-1.5' : i === 2 ? 'h-2.5' : 'h-3.5', i <= c.bars ? 'bg-current' : 'bg-current opacity-25')} />
        ))}
      </span>
      {c.label}
      {acc ? <span className="font-mono font-semibold">{acc}</span> : null}
    </span>
  );
}

/** Suspense fallback for `mapSlot` while the Leaflet chunk loads. Has no Leaflet import. */
export function LiveRunMapFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-slate-200 text-sm font-bold text-slate-600">
      <Spinner size="sm" label="" className="mr-2" />
      Loading map…
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Error mapping                                                       */
/* ------------------------------------------------------------------ */

type LiveErrorKind = 'retry' | 'terminal' | 'onboarding' | 'session';

interface LiveErrorView {
  kind: LiveErrorKind;
  title: string;
  body: string;
}

const NO_POINTS = 'No points were awarded.';
const SAFE_RETRY = 'Trying again is safe: this run will only be credited once.';

/** POST /api/runs error → live-run error view (E9 UX note 6). Exported for tests. */
export function getLiveRunErrorView(error: RunLogError | null | undefined): LiveErrorView {
  if (!error) {
    return { kind: 'retry', title: "We couldn't save your run", body: `${LIVE_RUN_COPY.savedOnPhone} ${SAFE_RETRY}` };
  }
  switch (error.code) {
    case 'NETWORK_ERROR':
      // Never say "no points": the request may have committed before the connection dropped.
      return {
        kind: 'retry',
        title: "We couldn't confirm your run",
        body: `The connection dropped before we heard back. ${LIVE_RUN_COPY.savedOnPhone} Try again when you're online. ${SAFE_RETRY}`,
      };
    case 'ROLLED_BACK':
      return {
        kind: 'retry',
        title: "Your run wasn't saved yet",
        body: `We hit a problem and safely rolled everything back. ${LIVE_RUN_COPY.savedOnPhone} Try again. ${SAFE_RETRY}`,
      };
    case 'INTERNAL_ERROR':
    case 'MALFORMED_JSON':
      return {
        kind: 'retry',
        title: 'Something went wrong on our side',
        body: `${LIVE_RUN_COPY.savedOnPhone} Try again. ${SAFE_RETRY}`,
      };
    case 'SPEED_LIMIT_EXCEEDED': {
      const max = error.max_speed_kmh ?? RUN_LIMITS.max_speed_kmh;
      const speed = typeof error.speed_kmh === 'number' ? formatSpeedKmh(error.speed_kmh) : `over ${max} km/h`;
      return {
        kind: 'terminal',
        title: getRunErrorCopy(error)?.title ?? `Run not credited: faster than ${max} km/h`,
        body: `Your average speed was ${speed}. The limit is ${max} km/h. ${NO_POINTS}`,
      };
    }
    case 'RUN_ALREADY_LOGGED':
      return {
        kind: 'terminal',
        title: 'Run already logged',
        body: `You've already logged a run that started at this exact time. ${NO_POINTS}`,
      };
    case 'VALIDATION_ERROR': {
      const msgs = Object.values(error.fields ?? {}).filter((m): m is string => !!m);
      const text = msgs.length ? msgs.join(' ') : error.error ?? 'This run is not valid.';
      const clock = /future/i.test(text) ? " Check your phone's date and time." : '';
      return { kind: 'terminal', title: "This run couldn't be saved", body: `${text}${clock} ${NO_POINTS}` };
    }
    case 'ONBOARDING_INCOMPLETE':
      return {
        kind: 'onboarding',
        title: 'Finish setting up first',
        body: `${error.error ?? 'Please complete onboarding before saving a run.'} ${LIVE_RUN_COPY.savedOnPhone} You can save it once setup is done.`,
      };
    case 'UNAUTHENTICATED':
      return {
        kind: 'session',
        title: 'Your session has expired',
        body: `Please sign in again. ${LIVE_RUN_COPY.savedOnPhone} We'll offer to save it after you sign in.`,
      };
    default:
      return { kind: 'terminal', title: 'Something went wrong', body: `We couldn't save this run. ${NO_POINTS}` };
  }
}

/* ------------------------------------------------------------------ */
/* Root                                                                */
/* ------------------------------------------------------------------ */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function LiveRunScreen(props: LiveRunScreenProps) {
  const { phase, platform, onClose, onDone, onKeepRunning } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const finishRef = useRef<HTMLButtonElement>(null);
  const keepRunningRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  const busy = phase === 'submitting' || phase === 'retrying';
  const confirming = phase === 'confirm-finish' || phase === 'confirm-discard';
  const isMap = MAP_PHASES.has(phase);
  const isSuccess = phase === 'success' && !!props.result;

  // Lock page scroll behind the full-screen overlay (UI only).
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Focus management: every state lands on its heading; running lands on Finish; confirms on the safe choice.
  useEffect(() => {
    if (confirming) keepRunningRef.current?.focus();
    else if (phase === 'running') finishRef.current?.focus();
    else headingRef.current?.focus();
  }, [phase, confirming]);

  const handleClose = () => {
    if (busy) return;
    if (isSuccess) onDone();
    else onClose();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (confirming) onKeepRunning();
      else handleClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const root = rootRef.current;
    if (!root) return;
    // Trap focus inside the overlay (the confirm dialog when it is open).
    const scope = (confirming ? root.querySelector<HTMLElement>('[role="alertdialog"]') : null) ?? root;
    const focusable = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && (document.activeElement === first || !scope.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !scope.contains(document.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-50 flex flex-col bg-slate-50 text-slate-900"
      data-phase={phase}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 bg-slate-950 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-white">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-volt-400 text-slate-950" aria-hidden="true">
            <Svg d={ICON.pin} className="h-4 w-4" />
          </span>
          <h2 id={titleId} className="truncate text-base font-extrabold">
            {LIVE_RUN_COPY.title}
          </h2>
        </div>
        {!busy ? (
          <button
            type="button"
            onClick={handleClose}
            aria-label={isSuccess ? 'Close' : 'Close GPS run'}
            className="flex h-11 w-11 items-center justify-center rounded-full text-slate-300 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-400"
          >
            <Svg d={ICON.close} className="h-5 w-5" />
          </button>
        ) : (
          <span className="h-11 w-11" aria-hidden="true" />
        )}
      </header>

      {isMap ? (
        <MapLayout {...props} headingRef={headingRef} finishRef={finishRef} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-md space-y-5 px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6">
            {PRE_RUN_PHASES.has(phase) ? <PendingRunBanner {...props} /> : null}
            <StateView {...props} headingRef={headingRef} keepRunningRef={keepRunningRef} />
            {platform === 'web' && PRE_RUN_PHASES.has(phase) ? <WebInfo /> : null}
          </div>
        </div>
      )}

      {confirming ? <ConfirmDialog {...props} keepRunningRef={keepRunningRef} /> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Map layout: acquiring / ready / running / confirm-*                 */
/* ------------------------------------------------------------------ */

function MapLayout(
  props: LiveRunScreenProps & { headingRef: RefObject<HTMLHeadingElement>; finishRef: RefObject<HTMLButtonElement> },
) {
  const { phase, platform, elapsedSeconds, distanceM, pointsPreview, paceSecondsPerKm, gpsQuality, accuracyM, headingRef, finishRef } = props;
  const running = phase === 'running' || phase === 'confirm-finish' || phase === 'confirm-discard';
  const preRun = phase === 'acquiring' || phase === 'ready';
  const startDisabled = !props.startEnabled || !!props.pendingRun;
  const fullKm = Math.floor(Math.max(0, distanceM) / 1000);
  const tooFast = running && distanceM >= RUN_LIMITS.distance_m.min && elapsedSeconds > 0 && exceedsRunSpeedLimit(distanceM, elapsedSeconds);
  const heading = phase === 'acquiring' ? 'Finding GPS…' : phase === 'ready' ? 'Ready to run' : 'Running';

  return (
    <>
      {/* Map: visual only; every number it conveys is in the labelled stats panel below. */}
      <div className="relative isolate min-h-[35dvh] flex-1 overflow-hidden bg-slate-200" role="group" aria-label="Route map (visual only; your stats are listed below)">
        {props.mapSlot}
      </div>

      <section
        aria-labelledby="live-run-stats-heading"
        className="shrink-0 space-y-3 border-t border-slate-200 bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 shadow-[0_-8px_24px_rgba(15,23,42,0.08)]"
      >
        <div className="mx-auto w-full max-w-md space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 id="live-run-stats-heading" ref={headingRef} tabIndex={-1} className="text-sm font-extrabold uppercase tracking-wider text-slate-700 focus:outline-none">
              {heading}
            </h3>
            <GpsQualityChip quality={gpsQuality} accuracyM={accuracyM} />
          </div>

          {preRun ? <PendingRunBanner {...props} /> : null}

          {running && props.gapNotice ? (
            <div role="status" className="flex items-start gap-3 rounded-2xl border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-900">
              <Svg d={ICON.info} className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600" />
              <p className="min-w-0 flex-1 leading-relaxed">
                Tracking paused while the app was in the background ({props.gapNotice.minutes} min). Distance for that gap was estimated in a straight line.
              </p>
              <button
                type="button"
                onClick={props.onDismissGapNotice}
                aria-label="Dismiss notice"
                className="-m-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-indigo-700 hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <Svg d={ICON.close} className="h-4 w-4" />
              </button>
            </div>
          ) : null}

          <dl className="grid grid-cols-3 gap-x-3 gap-y-2" aria-label="Run stats">
            <div className="col-span-3 text-center">
              <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Time</dt>
              <dd aria-live="off" className="font-mono text-5xl font-extrabold tabular-nums text-slate-950" data-testid="live-run-time">
                {formatClock(elapsedSeconds)}
              </dd>
            </div>
            <Stat label="Distance" value={formatLiveKm(distanceM)} unit="km" testId="live-run-distance" />
            <Stat label="Avg pace" value={paceSecondsPerKm == null ? '–:––' : formatPace(paceSecondsPerKm).replace(' /km', '')} unit="/km" testId="live-run-pace" />
            <Stat label="Points" value={`+${formatPoints(Math.max(0, pointsPreview))}`} unit="PTS" testId="live-run-points" accent />
          </dl>

          {/* Announce each full km only (the timer itself is aria-live="off"). */}
          <p className="sr-only" aria-live="polite">
            {running && fullKm >= 1 ? `${fullKm} km completed` : ''}
          </p>

          {tooFast ? (
            <p role="status" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
              <Svg d={ICON.warn} className="h-4 w-4 shrink-0" />
              Your average speed is over {RUN_LIMITS.max_speed_kmh} km/h. Runs faster than that don't earn points.
            </p>
          ) : null}

          {preRun && props.weakSignalHint ? (
            <p role="status" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
              <Svg d={ICON.warn} className="h-4 w-4 shrink-0" />
              {LIVE_RUN_COPY.weakSignal}
            </p>
          ) : null}

          {/* R9.1 mandatory guidance: full above Start, compact while running. */}
          <p
            className={cx(
              'flex items-start gap-2 text-xs leading-relaxed',
              running ? 'text-slate-500' : 'rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-medium text-slate-700',
            )}
          >
            <Svg d={ICON.lock} className="h-4 w-4 shrink-0 text-slate-400" />
            {LIVE_RUN_COPY.foreground}
          </p>

          {platform === 'web' ? <WebInfo compact /> : null}

          {preRun ? (
            <div className="space-y-2">
              <Button
                variant="success"
                size="lg"
                fullWidth
                onClick={props.onStart}
                disabled={startDisabled}
                className="min-h-14 text-base"
                aria-describedby={startDisabled && !props.pendingRun ? 'live-run-start-hint' : undefined}
              >
                Start run
              </Button>
              {startDisabled ? (
                <p id="live-run-start-hint" className="text-center text-xs text-slate-500">
                  {props.pendingRun ? 'Save or discard your unsaved run first.' : 'Start unlocks when GPS finds you (or after 30 seconds).'}
                </p>
              ) : null}
              <Button variant="ghost" size="md" fullWidth onClick={props.onOpenManualLog}>
                Log a run manually instead
              </Button>
            </div>
          ) : (
            <Button ref={finishRef} variant="primary" size="lg" fullWidth onClick={props.onFinish} disabled={phase !== 'running'} className="min-h-14 text-base">
              Finish run
            </Button>
          )}
        </div>
      </section>
    </>
  );
}

function Stat({ label, value, unit, testId, accent = false }: { label: string; value: string; unit: string; testId: string; accent?: boolean }) {
  return (
    <div className="rounded-2xl bg-slate-50 px-2 py-2 text-center">
      <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</dt>
      <dd className="font-mono text-xl font-extrabold tabular-nums text-slate-900" data-testid={testId}>
        {value} <span className={cx('text-xs font-bold', accent ? 'text-emerald-600' : 'text-slate-400')}>{unit}</span>
      </dd>
    </div>
  );
}

function WebInfo({ compact = false }: { compact?: boolean }) {
  return (
    <p className={cx('flex items-start gap-2 text-xs text-slate-500', !compact && 'justify-center text-center')}>
      <Svg d={ICON.info} className="h-4 w-4 shrink-0 text-slate-400" />
      {LIVE_RUN_COPY.webInfo}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Pending-run banner (R9.15)                                          */
/* ------------------------------------------------------------------ */

function PendingRunBanner({ pendingRun, onSavePending, onDiscardPending }: LiveRunScreenProps) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  if (!pendingRun) return null;
  return (
    <Alert
      tone="warning"
      title={`You have an unsaved run from ${formatDateTime(pendingRun.startedAt)}, ${formatDistanceKm(pendingRun.distanceKm)}`}
      action={
        confirmDiscard ? (
          <>
            <Button size="sm" variant="danger" onClick={onDiscardPending}>
              Yes, discard it
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setConfirmDiscard(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" onClick={onSavePending}>
              Save now
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setConfirmDiscard(true)}>
              Discard
            </Button>
          </>
        )
      }
    >
      {confirmDiscard
        ? 'Discard this unsaved run? It will be deleted from this phone and no points will be awarded.'
        : "It's stored on this phone only. Save it before starting a new run."}
    </Alert>
  );
}

/* ------------------------------------------------------------------ */
/* Confirm dialogs: confirm-finish / confirm-discard                   */
/* ------------------------------------------------------------------ */

function ConfirmDialog(props: LiveRunScreenProps & { keepRunningRef: RefObject<HTMLButtonElement> }) {
  const { phase, distanceM, elapsedSeconds, pointsPreview, keepRunningRef } = props;
  const titleId = useId();
  const descId = useId();
  const finish = phase === 'confirm-finish';
  const short = distanceM < RUN_LIMITS.distance_m.min;
  const tooFast = !short && elapsedSeconds > 0 && exceedsRunSpeedLimit(distanceM, elapsedSeconds);

  return (
    <div className="absolute inset-0 z-20 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-sm sm:items-center">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="w-full max-w-sm animate-enter space-y-4 rounded-3xl bg-white p-6 shadow-2xl"
      >
        <h3 id={titleId} className="text-lg font-extrabold text-slate-900">
          {finish ? 'Finish run?' : 'Discard this run?'}
        </h3>
        <div id={descId} className="space-y-2 text-sm leading-relaxed text-slate-600">
          {finish ? (
            <>
              <p>
                <span className="font-mono font-bold text-slate-900">{formatLiveKm(distanceM)} km</span> in{' '}
                <span className="font-mono font-bold text-slate-900">{formatClock(elapsedSeconds)}</span>
                {short ? '.' : <>. You'll earn <span className="font-mono font-bold text-emerald-700">+{formatPoints(pointsPreview)} PTS</span>.</>}
              </p>
              {short ? <p className="font-semibold text-amber-800">{LIVE_RUN_COPY.tooShort}. Keep running to reach 0.1 km.</p> : <p>{LIVE_RUN_COPY.finishRouteNote}</p>}
              {tooFast ? (
                <p className="font-semibold text-amber-800">
                  Your average speed is over {RUN_LIMITS.max_speed_kmh} km/h, so this run will probably not earn points.
                </p>
              ) : null}
            </>
          ) : (
            <p>Your progress will be lost.</p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Button ref={keepRunningRef} variant="secondary" onClick={props.onKeepRunning}>
            Keep running
          </Button>
          {finish ? (
            <Button onClick={props.onConfirmFinish}>Finish</Button>
          ) : (
            <Button variant="danger" onClick={props.onConfirmDiscard}>
              Discard
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Non-map states                                                      */
/* ------------------------------------------------------------------ */

type Tone = 'brand' | 'success' | 'warning' | 'error' | 'neutral';

const TONE_TILE: Record<Tone, string> = {
  brand: 'bg-indigo-50 text-indigo-600',
  success: 'bg-emerald-50 text-emerald-600',
  warning: 'bg-amber-50 text-amber-600',
  error: 'bg-rose-50 text-rose-600',
  neutral: 'bg-slate-100 text-slate-600',
};

function StateHeader({
  headingRef,
  icon,
  tone,
  title,
  children,
  alert = false,
}: {
  headingRef: RefObject<HTMLHeadingElement>;
  icon: ReactNode;
  tone: Tone;
  title: ReactNode;
  children?: ReactNode;
  /** Announce the body immediately (errors). */
  alert?: boolean;
}) {
  return (
    <div className="space-y-2 text-center">
      <div className={cx('mx-auto flex h-14 w-14 items-center justify-center rounded-2xl', TONE_TILE[tone])} aria-hidden="true">
        {icon}
      </div>
      <h3 ref={headingRef} tabIndex={-1} className="text-xl font-extrabold text-slate-900 focus:outline-none">
        {title}
      </h3>
      {children ? (
        <div role={alert ? 'alert' : undefined} className="space-y-2 text-sm leading-relaxed text-slate-600">
          {children}
        </div>
      ) : null}
    </div>
  );
}

function FrozenStats({ distanceM, elapsedSeconds }: { distanceM: number; elapsedSeconds: number }) {
  return (
    <dl className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-center">
      <div>
        <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Distance</dt>
        <dd className="font-mono text-lg font-extrabold text-slate-900">{formatLiveKm(distanceM)} km</dd>
      </div>
      <div>
        <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Time</dt>
        <dd className="font-mono text-lg font-extrabold text-slate-900">{formatClock(elapsedSeconds)}</dd>
      </div>
    </dl>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="grid gap-3">{children}</div>;
}

function StateView(props: LiveRunScreenProps & { headingRef: RefObject<HTMLHeadingElement>; keepRunningRef: RefObject<HTMLButtonElement> }) {
  const { phase, platform, headingRef } = props;
  const android = platform === 'android';
  const manual = (
    <Button variant="secondary" fullWidth onClick={props.onOpenManualLog}>
      Log manually instead
    </Button>
  );

  switch (phase) {
    case 'checking':
      return (
        <StateHeader headingRef={headingRef} tone="brand" icon={<Spinner size="md" label="" />} title="Checking location access…">
          <p>This only takes a moment.</p>
        </StateHeader>
      );

    case 'explain-permission':
      return (
        <>
          <StateHeader headingRef={headingRef} tone="brand" icon={<Svg d={ICON.pin} />} title="Allow location to track your run" />
          <ul className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
            <li className="flex gap-3">
              <Svg d={ICON.ruler} className="h-5 w-5 shrink-0 text-indigo-600" />
              We use your location to measure your distance while you run.
            </li>
            <li className="flex gap-3">
              <Svg d={ICON.lock} className="h-5 w-5 shrink-0 text-indigo-600" />
              Only while the app is open. Tracking pauses if you lock the phone or switch apps.
            </li>
            <li className="flex gap-3">
              <Svg d={ICON.pin} className="h-5 w-5 shrink-0 text-indigo-600" />
              {LIVE_RUN_COPY.routeExplainer}
            </li>
          </ul>
          <Actions>
            <Button size="lg" fullWidth onClick={props.onRequestPermission}>
              Allow location
            </Button>
            {manual}
          </Actions>
        </>
      );

    case 'permission-denied':
      return (
        <>
          <StateHeader headingRef={headingRef} tone="error" icon={<Svg d={ICON.pin} />} title="Location access is blocked" alert>
            {android ? (
              <p>
                To track runs, open <strong>Settings → Apps → Running & Earning → Permissions → Location</strong>, choose{' '}
                <strong>“Allow only while using the app”</strong> and turn on <strong>“Use precise location”</strong>. Then come back and tap Try again.
              </p>
            ) : (
              <p>
                Your browser blocked location for this site. Allow location in the browser's site settings (the icon next to the address bar), then tap
                Try again.
              </p>
            )}
          </StateHeader>
          <Actions>
            <Button size="lg" fullWidth onClick={props.onRetryPermission}>
              Try again
            </Button>
            {manual}
          </Actions>
        </>
      );

    case 'approximate-only':
      return (
        <>
          <StateHeader headingRef={headingRef} tone="warning" icon={<Svg d={ICON.pin} />} title="Precise location needed" alert>
            <p>You shared your approximate location only. It isn't accurate enough to measure a run.</p>
            {android ? (
              <p>
                Open <strong>Settings → Apps → Running & Earning → Permissions → Location</strong>, keep <strong>“Allow only while using the app”</strong> and
                turn on <strong>“Use precise location”</strong>. Then tap Try again.
              </p>
            ) : (
              <p>Allow precise location for this site in your browser settings, then tap Try again.</p>
            )}
          </StateHeader>
          <Actions>
            <Button size="lg" fullWidth onClick={props.onRetryPermission}>
              Try again
            </Button>
            {manual}
          </Actions>
        </>
      );

    case 'location-off':
      return (
        <>
          <StateHeader headingRef={headingRef} tone="warning" icon={<Svg d={ICON.pin} />} title="Location is turned off" alert>
            <p>{LIVE_RUN_COPY.locationOff}</p>
          </StateHeader>
          <Actions>
            <Button size="lg" fullWidth onClick={props.onRetryPermission}>
              Try again
            </Button>
            {manual}
          </Actions>
        </>
      );

    case 'unsupported':
      return (
        <>
          <StateHeader headingRef={headingRef} tone="neutral" icon={<Svg d={ICON.info} />} title="GPS tracking isn't available here">
            <p>{LIVE_RUN_COPY.unsupported}</p>
          </StateHeader>
          <Actions>
            <Button size="lg" fullWidth onClick={props.onOpenManualLog}>
              Log a run instead
            </Button>
          </Actions>
        </>
      );

    case 'too-short':
      return (
        <>
          <StateHeader headingRef={headingRef} tone="warning" icon={<Svg d={ICON.ruler} />} title="Too short to save">
            <p>
              {LIVE_RUN_COPY.tooShort}. You covered <span className="font-mono font-bold text-slate-900">{Math.max(0, Math.floor(props.distanceM))} m</span>.
              Nothing was sent.
            </p>
          </StateHeader>
          <FrozenStats distanceM={props.distanceM} elapsedSeconds={props.elapsedSeconds} />
          <Actions>
            <Button ref={props.keepRunningRef} size="lg" fullWidth onClick={props.onKeepRunning}>
              Keep running
            </Button>
            <Button variant="secondary" fullWidth onClick={props.onConfirmDiscard}>
              Discard
            </Button>
          </Actions>
        </>
      );

    case 'submitting':
    case 'retrying':
      return (
        <>
          <StateHeader
            headingRef={headingRef}
            tone="brand"
            icon={<Spinner size="md" label="" />}
            title={phase === 'retrying' ? 'Connection problem. Retrying…' : 'Saving your run…'}
          >
            <p role="status">
              {phase === 'retrying' && props.retryAttempt && props.maxRetries
                ? `Saving your run… attempt ${props.retryAttempt} of ${props.maxRetries}. `
                : ''}
              Your run will only be credited once.
            </p>
          </StateHeader>
          <FrozenStats distanceM={props.distanceM} elapsedSeconds={props.elapsedSeconds} />
        </>
      );

    case 'success':
      return props.result ? (
        <SuccessView
          headingRef={headingRef}
          result={props.result}
          routeSaved={props.routeSaved === true}
          onDone={props.onDone}
          onStartAnother={props.onStartAnother}
        />
      ) : (
        <StateHeader headingRef={headingRef} tone="brand" icon={<Spinner size="md" label="" />} title="Saving your run…" />
      );

    case 'error':
      return <ErrorView {...props} />;

    default:
      // Map phases are rendered by MapLayout; nothing to show here.
      return null;
  }
}

function SuccessView({
  headingRef,
  result,
  routeSaved,
  onDone,
  onStartAnother,
}: {
  headingRef: RefObject<HTMLHeadingElement>;
  result: RunLogResult;
  routeSaved: boolean;
  onDone: () => void;
  onStartAnother?: () => void;
}) {
  // A 200 replay renders exactly like a 201: the run WAS credited, once.
  return (
    <>
      <StateHeader headingRef={headingRef} tone="success" icon={<Svg d={ICON.check} />} title={`+${formatPoints(result.run.points_awarded)} PTS credited`}>
        <p role="status">Nice run! Your GPS run is saved and the points are in your balance.</p>
        {routeSaved ? <p>{LIVE_RUN_COPY.routeSaved}</p> : null}
      </StateHeader>
      <div className="flex items-baseline justify-between rounded-2xl bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 p-4 text-white">
        <span className="text-xs font-bold uppercase tracking-wider text-indigo-200">New balance</span>
        <span>
          <span className="font-mono text-2xl font-extrabold">{formatPoints(result.balance)}</span>{' '}
          <span className="font-mono text-sm font-bold text-volt-400">PTS</span>
        </span>
      </div>
      <RunSummary run={result.run} />
      <div className={cx('grid gap-3', onStartAnother ? 'grid-cols-2' : 'grid-cols-1')}>
        {onStartAnother ? (
          <Button variant="secondary" onClick={onStartAnother}>
            Start another run
          </Button>
        ) : null}
        <Button onClick={onDone}>Done</Button>
      </div>
    </>
  );
}

function ErrorView(props: LiveRunScreenProps & { headingRef: RefObject<HTMLHeadingElement> }) {
  const view = getLiveRunErrorView(props.error);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const tone: Tone = view.kind === 'retry' || view.kind === 'onboarding' || view.kind === 'session' ? 'warning' : 'error';

  return (
    <>
      <StateHeader headingRef={props.headingRef} tone={tone} icon={<Svg d={tone === 'error' ? ICON.warn : ICON.info} />} title={view.title} alert>
        <p>{view.body}</p>
      </StateHeader>
      <FrozenStats distanceM={props.distanceM} elapsedSeconds={props.elapsedSeconds} />

      {view.kind === 'retry' ? (
        confirmDiscard ? (
          <div className="space-y-3 rounded-2xl border border-rose-200 bg-rose-50 p-4">
            <p className="text-sm font-semibold text-rose-900">Discard this run? It hasn't been saved to your account and will be deleted from this phone.</p>
            <div className="grid grid-cols-2 gap-3">
              <Button variant="secondary" onClick={() => setConfirmDiscard(false)}>
                Keep it
              </Button>
              <Button variant="danger" onClick={props.onConfirmDiscard}>
                Discard run
              </Button>
            </div>
          </div>
        ) : (
          <Actions>
            <Button size="lg" fullWidth onClick={props.onTryAgain}>
              Try again
            </Button>
            <Button variant="secondary" fullWidth onClick={() => setConfirmDiscard(true)}>
              Discard
            </Button>
          </Actions>
        )
      ) : null}

      {view.kind === 'terminal' ? (
        <Actions>
          <Button variant="secondary" size="lg" fullWidth onClick={props.onConfirmDiscard}>
            Discard run
          </Button>
        </Actions>
      ) : null}

      {view.kind === 'onboarding' ? (
        <div className={cx('grid gap-3', props.onCompleteOnboarding ? 'grid-cols-2' : 'grid-cols-1')}>
          <Button variant={props.onCompleteOnboarding ? 'secondary' : 'primary'} onClick={props.onClose}>
            Close
          </Button>
          {props.onCompleteOnboarding ? <Button onClick={props.onCompleteOnboarding}>Complete setup</Button> : null}
        </div>
      ) : null}

      {view.kind === 'session' ? (
        <Actions>
          <Button fullWidth onClick={props.onClose}>
            Close
          </Button>
        </Actions>
      ) : null}
    </>
  );
}
