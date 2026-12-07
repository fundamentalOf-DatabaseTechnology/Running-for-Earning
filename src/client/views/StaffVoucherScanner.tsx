/**
 * Sprint 4 E11 container (D11.5) for `StaffVoucherScannerModal`. Default export, lazy-loaded by WalletView
 * (staff only). `@yudiel/react-qr-scanner` (+ barcode-detector / zxing-wasm / webrtc-adapter) is a second lazy
 * chunk, loaded when the scanner slot first renders (AC-11.14).
 *
 * `<Scanner>` props verified against the installed 2.6.0 typings (dist/components/Scanner.d.ts):
 *   onScan(detectedCodes: IDetectedBarcode[]) — `rawValue: string`; onError(error: IScannerError) —
 *   `{ kind: 'permission-denied' | 'no-camera' | 'in-use' | 'overconstrained' | 'insecure-context' | 'unsupported' |
 *   'aborted' | 'security' | 'type-error' | 'unknown', message, cause }` (cause = the DOMException); constraints
 *   (MediaTrackConstraints); formats (BarcodeFormat[]); paused; components { finder, torch, onOff, zoom, tracker };
 *   styles { container, video }; allowMultiple; sound; ref → IScannerHandle { getVideoElement, getStream }.
 * Deviations from the UX suggestion (and why):
 *   - `paused` is NOT `phase !== 'scanning'`: in 2.6.0 `paused` stops the camera stream (shouldStream = !paused),
 *     so pausing in 'starting' would never start the camera. The slot is only mounted in starting/scanning, and
 *     the phase leaves those the moment a code is handled, which unmounts the scanner (camera off).
 *   - torch/zoom: the library renders its torch/zoom buttons only INSIDE its Finder; with `finder: false` (the
 *     modal draws its own guide) they never show. A small own torch toggle is rendered as Scanner children
 *     when the video track reports the `torch` capability. No zoom control.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { IDetectedBarcode, IScannerError, IScannerHandle } from '@yudiel/react-qr-scanner';
import {
  parseVoucherCode,
  StaffVoucherScannerModal,
  VOUCHER_CODE_ERROR,
  type StaffScanPhase,
  type StaffValidateError,
  type StaffValidateResult,
  type StaffVoucher,
} from '../components';
import { toApiError } from '../api';
import { getAppPlatform } from '../platform';
import { newIdempotencyKey } from './idempotency';
import { MAX_ATTEMPTS, postIdempotent } from './runSubmit';

const Scanner = lazy(() => import('@yudiel/react-qr-scanner').then((m) => ({ default: m.Scanner })));

/** R11.4: the same value is ignored for 2 s (after a detection / after scanning resumes). */
export const SAME_VALUE_IGNORE_MS = 2_000;
const STAFF_REDEEM_PATH = '/api/staff/vouchers/redeem';
/** Key-format/mismatch errors: the next "Try again" must use a fresh key. */
const DROP_KEY_CODES = new Set(['IDEMPOTENCY_KEY_MISMATCH', 'IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_KEY_INVALID']);
const SCANNER_FORMATS: ['qr_code'] = ['qr_code'];
const SCANNER_CONSTRAINTS: MediaTrackConstraints = { facingMode: 'environment' };
const SCANNER_COMPONENTS = { finder: false, torch: false, zoom: false, onOff: false } as const;
const SCANNER_STYLES = { container: { width: '100%', height: '100%' }, video: { objectFit: 'cover' as const } };

/** `getUserMedia` needs a secure context (R11.5). Checked BEFORE the scanner is mounted. */
export function cameraContextAvailable(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === true && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

/**
 * R11.5: camera error → modal phase. Accepts the library's IScannerError (`kind` + `cause`) or a raw
 * DOMException/Error (test doubles). The DOMException name wins over the library's kind.
 */
export function cameraPhaseFor(err: unknown): StaffScanPhase {
  const e = (err ?? {}) as Partial<IScannerError> & { name?: unknown };
  const cause = e.cause as { name?: unknown } | undefined;
  const name = typeof e.name === 'string' && e.name !== 'Error' ? e.name : typeof cause?.name === 'string' ? cause.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'camera-denied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'no-camera';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'camera-busy';
  }
  switch (e.kind) {
    case 'permission-denied':
    case 'security':
      return 'camera-denied';
    case 'no-camera':
    case 'overconstrained':
      return 'no-camera';
    case 'in-use':
    case 'aborted':
      return 'camera-busy';
    case 'insecure-context':
      return 'insecure-context';
    default:
      return 'camera-error'; // unsupported, type-error, unknown (incl. a failed zxing WASM load, R11.8)
  }
}

export interface StaffVoucherScannerProps {
  onClose: () => void;
  /** Called after a 200 (new or replay), e.g. to refresh the staff member's own wallet. */
  onValidated?: (voucher: StaffVoucher) => void;
}

export default function StaffVoucherScanner({ onClose, onValidated }: StaffVoucherScannerProps) {
  const [platform] = useState(getAppPlatform);
  const [phase, setPhaseState] = useState<StaffScanPhase>(() => (cameraContextAvailable() ? 'starting' : 'insecure-context'));
  const [scannerKey, setScannerKey] = useState(0);
  const [pageHidden, setPageHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  const [voucher, setVoucher] = useState<StaffVoucher | null>(null);
  const [lastValue, setLastValue] = useState<string | null>(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [error, setError] = useState<StaffValidateError | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);

  const phaseRef = useRef(phase);
  const mountedRef = useRef(false);
  const genRef = useRef(0);
  const inFlightRef = useRef(false);
  /** The last submitted code + its key: "Try again" reuses both (R11.13). */
  const lastSubRef = useRef<{ code: string; key: string | null } | null>(null);
  const lastScanRef = useRef<{ value: string; at: number } | null>(null);
  const scannerRef = useRef<IScannerHandle | null>(null);
  const onValidatedRef = useRef(onValidated);
  onValidatedRef.current = onValidated;

  const setPhase = (p: StaffScanPhase) => {
    phaseRef.current = p;
    setPhaseState(p);
  };

  useEffect(() => {
    mountedRef.current = true;
    // R11.9: stop the camera while the app is hidden; remount it when visible again.
    const onVis = () => {
      const hidden = document.visibilityState === 'hidden';
      setPageHidden(hidden);
      if (!hidden && (phaseRef.current === 'scanning' || phaseRef.current === 'starting')) {
        setScannerKey((k) => k + 1);
        setPhase('starting');
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      mountedRef.current = false;
      genRef.current += 1;
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  /** One POST (with the Sprint 2 retry policy) for `code` with `key`. Never two at once. */
  const submit = async (code: string, key: string) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const gen = ++genRef.current;
    const isCurrent = () => mountedRef.current && gen === genRef.current;
    lastSubRef.current = { code, key };
    setError(null);
    setManualError(null);
    setRetryAttempt(0);
    setPhase('submitting');
    try {
      const res = await postIdempotent<StaffValidateResult>(STAFF_REDEEM_PATH, { voucher_code: code }, key, {
        onRetry: (attempt) => {
          setRetryAttempt(attempt);
          setPhase('retrying');
        },
        isCurrent,
      });
      if (!res || !isCurrent()) return;
      // 200 new and 200 replay (`replayed: true`) render the same success.
      setVoucher(res.data.voucher);
      setManualCode('');
      setPhase('success');
      onValidatedRef.current?.(res.data.voucher);
    } catch (err) {
      if (!isCurrent()) return;
      const e = toApiError<StaffValidateError>(err);
      switch (e.code) {
        case 'ALREADY_USED':
          setVoucher(e.voucher ?? null);
          setPhase('already-used');
          break;
        case 'VOUCHER_EXPIRED':
          setVoucher(e.voucher ?? null);
          setPhase('expired');
          break;
        case 'VOUCHER_NOT_FOUND':
          setLastValue(code);
          setPhase('not-found');
          break;
        case 'RATE_LIMITED': {
          const s = typeof e.retry_after_seconds === 'number' && Number.isFinite(e.retry_after_seconds) ? e.retry_after_seconds : 60;
          setRetryAfterSeconds(Math.min(60, Math.max(1, Math.ceil(s))));
          setPhase('rate-limited');
          break;
        }
        case 'FORBIDDEN':
          setPhase('forbidden');
          break;
        case 'VALIDATION_ERROR':
          // Pre-validated with parseVoucherCode, so this only happens if the rules ever drift.
          setLastValue(code);
          setManualError(e.fields?.voucher_code ?? VOUCHER_CODE_ERROR);
          setPhase('invalid-code');
          break;
        default:
          // NETWORK_ERROR / INTERNAL_ERROR / MALFORMED_JSON (Try again, same key), UNAUTHENTICATED (the app's
          // session-expired handler has already signed out), key errors (fresh key on the next try).
          if (DROP_KEY_CODES.has(e.code) && lastSubRef.current) lastSubRef.current = { code, key: null };
          setError(e);
          setPhase('error');
      }
    } finally {
      inFlightRef.current = false;
    }
  };

  const onScan = useCallback((codes: IDetectedBarcode[]) => {
    const raw = codes[0]?.rawValue;
    if (typeof raw !== 'string' || raw === '') return;
    const p = phaseRef.current;
    if ((p !== 'scanning' && p !== 'starting') || inFlightRef.current) return; // no double submit
    const now = performance.now();
    const last = lastScanRef.current;
    if (last && last.value === raw && now - last.at < SAME_VALUE_IGNORE_MS) return;
    lastScanRef.current = { value: raw, at: now };
    const code = parseVoucherCode(raw);
    if (!code) {
      // R11.1: never opened or rendered as HTML; plain text, the modal caps it at 64 chars + "…".
      setLastValue(raw.slice(0, 65));
      setPhase('invalid-code');
      return;
    }
    void submit(code, newIdempotencyKey()); // one new key per scanned code
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onError = useCallback((err: IScannerError) => {
    const p = phaseRef.current;
    if (p !== 'starting' && p !== 'scanning') return;
    setPhase(cameraPhaseFor(err));
  }, []);

  const onCameraActive = useCallback(() => {
    if (phaseRef.current === 'starting') setPhase('scanning');
  }, []);

  const resumeScanning = () => {
    setVoucher(null);
    setLastValue(null);
    setError(null);
    setManualError(null);
    setRetryAfterSeconds(null);
    lastSubRef.current = null;
    // The same value stays ignored for 2 s after resuming.
    if (lastScanRef.current) lastScanRef.current = { ...lastScanRef.current, at: performance.now() };
    if (!cameraContextAvailable()) {
      setPhase('insecure-context');
      return;
    }
    setScannerKey((k) => k + 1);
    setPhase('starting');
  };

  const onTryAgain = () => {
    const last = lastSubRef.current;
    if (phaseRef.current !== 'error' || !last) return;
    void submit(last.code, last.key ?? newIdempotencyKey());
  };

  const onRetryCamera = () => {
    if (!cameraContextAvailable()) {
      setPhase('insecure-context');
      return;
    }
    setScannerKey((k) => k + 1); // remount = a fresh getUserMedia
    setPhase('starting');
  };

  const onSubmitManualCode = (raw: string) => {
    const code = parseVoucherCode(raw);
    if (!code) {
      setManualError(VOUCHER_CODE_ERROR);
      return;
    }
    if (phaseRef.current === 'rate-limited') return; // the modal disables it until the countdown ends
    void submit(code, newIdempotencyKey());
  };

  const showScanner = (phase === 'starting' || phase === 'scanning') && !pageHidden && cameraContextAvailable();
  const scannerSlot = useMemo(
    () =>
      showScanner ? (
        <Suspense fallback={null}>
          <Scanner
            key={scannerKey}
            ref={scannerRef}
            onScan={onScan}
            onError={onError}
            formats={SCANNER_FORMATS}
            constraints={SCANNER_CONSTRAINTS}
            sound={false}
            allowMultiple={false}
            paused={false}
            components={SCANNER_COMPONENTS}
            styles={SCANNER_STYLES}
          >
            <CameraWatcher key={scannerKey} scannerRef={scannerRef} onActive={onCameraActive} />
          </Scanner>
        </Suspense>
      ) : null,
    [showScanner, scannerKey, onScan, onError, onCameraActive],
  );

  return (
    <StaffVoucherScannerModal
      open
      phase={phase}
      platform={platform}
      scannerSlot={scannerSlot}
      voucher={voucher}
      lastValue={lastValue}
      retryAfterSeconds={retryAfterSeconds}
      retryAttempt={retryAttempt}
      maxRetries={MAX_ATTEMPTS}
      error={error}
      manualCode={manualCode}
      manualError={manualError}
      onManualCodeChange={(v) => {
        setManualCode(v);
        if (manualError) setManualError(null);
      }}
      onSubmitManualCode={onSubmitManualCode}
      onScanNext={resumeScanning}
      onTryAgain={onTryAgain}
      onRetryCamera={onRetryCamera}
      onClose={() => {
        if (phaseRef.current === 'submitting' || phaseRef.current === 'retrying') return;
        onClose();
      }}
    />
  );
}

/**
 * Rendered inside `<Scanner>` (as children, in its overlay). 2.6.0 has no "camera started" callback, so this
 * polls the scanner handle until the stream's video track is live (→ 'scanning'), then shows a torch toggle
 * when the track reports the `torch` capability. Unmounted together with the scanner.
 */
function CameraWatcher({ scannerRef, onActive }: { scannerRef: MutableRefObject<IScannerHandle | null>; onActive: () => void }) {
  const [torch, setTorch] = useState<{ track: MediaStreamTrack; on: boolean } | null>(null);
  useEffect(() => {
    const id = window.setInterval(() => {
      const track = scannerRef.current?.getStream()?.getVideoTracks()[0];
      if (!track || track.readyState !== 'live') return;
      window.clearInterval(id);
      onActive();
      const caps = (typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}) as MediaTrackCapabilities & { torch?: boolean };
      if (caps.torch) setTorch({ track, on: false });
    }, 250);
    return () => window.clearInterval(id);
  }, [scannerRef, onActive]);

  if (!torch) return null;
  const toggle = async () => {
    const next = !torch.on;
    try {
      await torch.track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorch({ ...torch, on: next });
    } catch {
      setTorch(null); // not actually supported: hide the control
    }
  };
  return (
    <button
      type="button"
      onClick={() => void toggle()}
      aria-pressed={torch.on}
      className="pointer-events-auto absolute bottom-3 right-3 z-10 inline-flex min-h-11 items-center gap-2 rounded-xl bg-white/90 px-3 py-2 text-sm font-bold text-slate-900 shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-400"
    >
      {torch.on ? 'Torch off' : 'Torch on'}
    </button>
  );
}
