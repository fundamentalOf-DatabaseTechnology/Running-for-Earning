import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { Button } from '../shared/Button';
import { ItemImage } from '../shared/ItemImage';
import { Modal } from '../shared/Modal';
import { Spinner } from '../shared/Spinner';
import { TextField } from '../shared/TextField';
import { cx } from '../shared/cx';
import { formatDate, formatDateTime } from '../shared/format';
import { VOUCHER_CODE_ERROR, parseVoucherCode } from '../shared/validation';
import { useCountdown } from '../shared/useCountdown';
import type { AppPlatform, StaffScanPhase, StaffValidateError, StaffVoucher } from '../types';

/**
 * Sprint 4 E11 staff voucher validation (UX notes 2–4). Presentational only: no camera, no fetch.
 * The container (`views/StaffVoucherScanner.tsx`) renders `@yudiel/react-qr-scanner`'s `<Scanner>` into
 * `scannerSlot`, owns the phase machine, the idempotency key, retries and the camera lifecycle.
 * There is NO confirm step: a scan marks the voucher used immediately, so every result view is unmistakable.
 */
export interface StaffVoucherScannerModalProps {
  open: boolean;
  phase: StaffScanPhase;
  platform: AppPlatform;
  /** The lazy `<Scanner>`. Rendered (mounted) only in 'starting' | 'scanning'; unmounted otherwise, which stops the camera. */
  scannerSlot: ReactNode;
  /** success / already-used / expired (from the 200 body or the 409's `voucher`). */
  voucher: StaffVoucher | null;
  /** Raw scanned/typed value for not-found / invalid-code. Rendered as plain text only, truncated to 64 chars here too. */
  lastValue: string | null;
  /** rate-limited: `retry_after_seconds` (1…60). The modal counts down locally; remount (new React key) for a new 429. */
  retryAfterSeconds: number | null;
  /** retrying: attempt in progress and max (e.g. 2 of 3). */
  retryAttempt: number;
  maxRetries: number;
  /** 'error' phase: NETWORK_ERROR / INTERNAL_ERROR / anything unmapped. */
  error: StaffValidateError | null;
  /** Controlled manual-entry value. */
  manualCode: string;
  /** Extra manual-entry error from the container (e.g. a server 400 `fields.voucher_code`). The modal adds its own format check. */
  manualError: string | null;
  onManualCodeChange: (value: string) => void;
  /**
   * Manual "Validate". Called ONLY with a code that passed `parseVoucherCode` (trimmed + upper-cased, RUN-XXX-9999).
   * Container: same request as a scan (new key per code).
   */
  onSubmitManualCode: (code: string) => void;
  /** "Scan next" from every result phase → back to 'scanning' (new key for the next code). */
  onScanNext: () => void;
  /** 'error' "Try again": resend the SAME code with the SAME key. */
  onTryAgain: () => void;
  /** camera-* "Retry camera": remount the scanner (→ 'starting'). */
  onRetryCamera: () => void;
  /** Close / Escape / backdrop. Never called while submitting or retrying. Container: unmount the scanner. */
  onClose: () => void;
}

export const STAFF_SCAN_COPY = {
  hint: "Point the camera at the customer's voucher QR code",
  starting: 'Starting camera…',
  submitting: 'Validating…',
  successTitle: 'Voucher validated',
  successSub: 'Marked as used',
  alreadyUsedTitle: 'Already used',
  expiredTitle: 'Expired',
  doNotHandOver: 'Do not hand over the reward.',
  notFound: 'No voucher with this code.',
  invalid: "This QR code isn't a Running & Earning voucher.",
  forbidden: "Your account doesn't have staff access.",
  error: "Couldn't validate. Check the connection.",
  memberFallback: 'Running & Earning member',
  cameraDeniedAndroid: 'Allow camera access in Settings → Apps → Running & Earning → Permissions → Camera, then tap Retry camera.',
  cameraDeniedWeb: "Allow camera access in your browser's site settings, then tap Retry camera.",
  noCamera: "This device has no camera we can use. Type the code instead.",
  cameraBusy: 'The camera is being used by another app',
  insecure: 'The camera needs a secure (https) connection',
  cameraError: "The scanner couldn't start. Check your connection or type the code instead.",
} as const;

const MAX_SHOWN = 64;

/** Plain-text, length-capped display of an untrusted scanned value (R11.1: never a link, never HTML). */
export function displayScannedValue(value: string | null | undefined): string {
  if (!value) return '';
  return value.length > MAX_SHOWN ? `${value.slice(0, MAX_SHOWN)}…` : value;
}

const CAMERA_PHASES: ReadonlySet<StaffScanPhase> = new Set<StaffScanPhase>(['camera-denied', 'no-camera', 'camera-busy', 'insecure-context', 'camera-error']);
const ASSERTIVE_RESULTS: ReadonlySet<StaffScanPhase> = new Set<StaffScanPhase>(['success', 'already-used', 'expired']);

/* ------------------------------------------------------------------ */

const ICON = {
  check: 'M5 13l4 4L19 7',
  warn: 'M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z',
  x: 'M6 18L18 6M6 6l12 12',
  search: 'M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z',
  info: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  clock: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
  lock: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z',
  camera:
    'M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9zM15 13a3 3 0 11-6 0 3 3 0 016 0z',
} as const;

function Svg({ d, className, strokeWidth = 2.25 }: { d: string; className?: string; strokeWidth?: number }) {
  return (
    <svg className={cx('h-6 w-6', className)} fill="none" stroke="currentColor" strokeWidth={strokeWidth} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d={d} />
    </svg>
  );
}

/* ------------------------------------------------------------------ */

export function StaffVoucherScannerModal(props: StaffVoucherScannerModalProps) {
  const { open, phase, onClose } = props;
  const busy = phase === 'submitting' || phase === 'retrying';
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Move focus to the state heading whenever a result / camera problem arrives.
  useEffect(() => {
    if (!open) return;
    if (phase !== 'starting' && phase !== 'scanning' && !busy) headingRef.current?.focus();
  }, [open, phase, busy]);

  const showManual = !busy && phase !== 'forbidden';
  const assertive = ASSERTIVE_RESULTS.has(phase) ? liveSummary(props) : '';

  return (
    <Modal open={open} onClose={onClose} dismissible={!busy} title="Validate voucher" size="md">
      <div className="space-y-5" aria-busy={busy || undefined} data-phase={phase}>
        {/* Results that change what staff hand over are announced immediately. */}
        <p className="sr-only" aria-live="assertive" aria-atomic="true">
          {assertive}
        </p>

        <PhaseView {...props} headingRef={headingRef} />

        {showManual ? <ManualEntry {...props} /> : null}

        {phase === 'forbidden' ? (
          <Button fullWidth onClick={onClose}>
            Close
          </Button>
        ) : null}
      </div>
    </Modal>
  );
}

function liveSummary({ phase, voucher }: StaffVoucherScannerModalProps): string {
  const title = voucher?.item.title ?? 'Voucher';
  if (phase === 'success') return `${STAFF_SCAN_COPY.successTitle}. ${STAFF_SCAN_COPY.successSub}. ${title}.`;
  if (phase === 'already-used') return `${STAFF_SCAN_COPY.alreadyUsedTitle}. ${STAFF_SCAN_COPY.doNotHandOver}`;
  if (phase === 'expired') return `${STAFF_SCAN_COPY.expiredTitle}. ${STAFF_SCAN_COPY.doNotHandOver}`;
  return '';
}

/* ------------------------------------------------------------------ */
/* Phase views                                                         */
/* ------------------------------------------------------------------ */

type HeadingRef = RefObject<HTMLHeadingElement>;

function PhaseView(props: StaffVoucherScannerModalProps & { headingRef: HeadingRef }) {
  const { phase, headingRef, voucher } = props;

  if (phase === 'starting' || phase === 'scanning') return <Viewfinder {...props} />;

  if (phase === 'submitting' || phase === 'retrying') {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-10 text-center" role="status">
        <Spinner size="lg" label="" className="text-indigo-600" />
        <p className="text-base font-extrabold text-slate-900">
          {phase === 'retrying'
            ? `Connection problem, retrying (${props.retryAttempt || 1} of ${props.maxRetries || 3})…`
            : STAFF_SCAN_COPY.submitting}
        </p>
        <p className="text-xs text-slate-500">Keep this screen open. The voucher will only be marked once.</p>
      </div>
    );
  }

  if (phase === 'success' && voucher) {
    return (
      <ResultCard
        headingRef={headingRef}
        tone="success"
        icon={ICON.check}
        title={STAFF_SCAN_COPY.successTitle}
        subtitle={STAFF_SCAN_COPY.successSub}
        voucher={voucher}
        lines={[
          { label: 'Customer', value: voucher.owner.display_name || STAFF_SCAN_COPY.memberFallback },
          { label: 'Validated', value: voucher.used_at ? formatDateTime(voucher.used_at) : 'Just now' },
        ]}
        footer={<Button variant="success" size="lg" fullWidth onClick={props.onScanNext}>Scan next</Button>}
      />
    );
  }

  if (phase === 'already-used' && voucher) {
    const by = voucher.validated_by ? `by ${voucher.validated_by.display_name || 'a staff member'}` : 'by the customer in the app';
    return (
      <ResultCard
        headingRef={headingRef}
        tone="warning"
        icon={ICON.warn}
        title={STAFF_SCAN_COPY.alreadyUsedTitle}
        subtitle={STAFF_SCAN_COPY.doNotHandOver}
        voucher={voucher}
        lines={[
          { label: 'Used on', value: voucher.used_at ? formatDateTime(voucher.used_at) : 'Unknown date' },
          { label: 'Used', value: by },
          { label: 'Customer', value: voucher.owner.display_name || STAFF_SCAN_COPY.memberFallback },
        ]}
        footer={<Button size="lg" fullWidth onClick={props.onScanNext}>Scan next</Button>}
      />
    );
  }

  if (phase === 'expired' && voucher) {
    return (
      <ResultCard
        headingRef={headingRef}
        tone="error"
        icon={ICON.x}
        title={STAFF_SCAN_COPY.expiredTitle}
        subtitle={STAFF_SCAN_COPY.doNotHandOver}
        voucher={voucher}
        lines={[
          { label: 'Expired on', value: formatDate(voucher.voucher_expires_at) },
          { label: 'Customer', value: voucher.owner.display_name || STAFF_SCAN_COPY.memberFallback },
        ]}
        footer={<Button size="lg" fullWidth onClick={props.onScanNext}>Scan next</Button>}
      />
    );
  }

  if (phase === 'success' || phase === 'already-used' || phase === 'expired') {
    // Defensive: a result phase without a voucher body. Never show a success look without data.
    return (
      <Notice headingRef={headingRef} tone="neutral" icon={ICON.info} title="Result unavailable">
        <p>We couldn't show this voucher. Check it again before handing anything over.</p>
        <ScanNext onScanNext={props.onScanNext} />
      </Notice>
    );
  }

  switch (phase) {
    case 'not-found':
      return (
        <Notice headingRef={headingRef} tone="neutral" icon={ICON.search} title="Voucher not found">
          <p>{STAFF_SCAN_COPY.notFound}</p>
          {props.lastValue ? <CodeText value={props.lastValue} /> : null}
          <ScanNext onScanNext={props.onScanNext} />
        </Notice>
      );
    case 'invalid-code':
      return (
        <Notice headingRef={headingRef} tone="neutral" icon={ICON.info} title="Not a Running & Earning voucher">
          <p>{STAFF_SCAN_COPY.invalid}</p>
          {props.lastValue ? <CodeText value={props.lastValue} label="Scanned content" /> : null}
          <ScanNext onScanNext={props.onScanNext} />
        </Notice>
      );
    case 'rate-limited':
      return <RateLimited key={props.retryAfterSeconds ?? 0} {...props} />;
    case 'forbidden':
      return (
        <Notice headingRef={headingRef} tone="error" icon={ICON.lock} title="No staff access" alert>
          <p>{STAFF_SCAN_COPY.forbidden}</p>
        </Notice>
      );
    case 'error':
      return <ErrorNotice {...props} />;
    default:
      if (CAMERA_PHASES.has(phase)) return <CameraProblem {...props} />;
      return null;
  }
}

/* ------------------------------------------------------------------ */

function Viewfinder({ phase, scannerSlot }: StaffVoucherScannerModalProps) {
  return (
    <div className="space-y-3">
      <div aria-label="Camera preview" role="group" className="relative mx-auto aspect-square w-full max-w-sm overflow-hidden rounded-3xl bg-slate-950">
        {/* The library's <Scanner> fills this box. */}
        <div className="absolute inset-0 [&_video]:h-full [&_video]:w-full [&_video]:object-cover">{scannerSlot}</div>

        {/* Square guide: dimmed surround (box-shadow) + corner brackets. Purely visual. */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
          <div className="relative h-[64%] w-[64%] rounded-2xl" style={{ boxShadow: '0 0 0 9999px rgba(2, 6, 23, 0.55)' }}>
            <span className="absolute -left-0.5 -top-0.5 h-8 w-8 rounded-tl-2xl border-l-4 border-t-4 border-volt-400" />
            <span className="absolute -right-0.5 -top-0.5 h-8 w-8 rounded-tr-2xl border-r-4 border-t-4 border-volt-400" />
            <span className="absolute -bottom-0.5 -left-0.5 h-8 w-8 rounded-bl-2xl border-b-4 border-l-4 border-volt-400" />
            <span className="absolute -bottom-0.5 -right-0.5 h-8 w-8 rounded-br-2xl border-b-4 border-r-4 border-volt-400" />
          </div>
        </div>

        {phase === 'starting' ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/70 text-white">
            <Spinner size="lg" label="" />
            <span className="text-sm font-bold">{STAFF_SCAN_COPY.starting}</span>
          </div>
        ) : null}
      </div>
      <p role="status" className="text-center text-sm font-semibold text-slate-700">
        {phase === 'starting' ? STAFF_SCAN_COPY.starting : STAFF_SCAN_COPY.hint}
      </p>
    </div>
  );
}

type Tone = 'success' | 'warning' | 'error' | 'neutral';

const BAND: Record<Tone, string> = {
  success: 'bg-emerald-600 text-white',
  warning: 'bg-amber-400 text-amber-950',
  error: 'bg-rose-600 text-white',
  neutral: 'bg-slate-100 text-slate-800',
};
const BORDER: Record<Tone, string> = {
  success: 'border-emerald-300',
  warning: 'border-amber-300',
  error: 'border-rose-300',
  neutral: 'border-slate-200',
};

function ResultCard({
  headingRef,
  tone,
  icon,
  title,
  subtitle,
  voucher,
  lines,
  footer,
}: {
  headingRef: HeadingRef;
  tone: Tone;
  icon: string;
  title: string;
  subtitle: string;
  voucher: StaffVoucher;
  lines: Array<{ label: string; value: string }>;
  footer: ReactNode;
}) {
  return (
    <div className="space-y-4" data-result={tone}>
      <div className={cx('overflow-hidden rounded-3xl border-2', BORDER[tone])}>
        <div className={cx('flex flex-col items-center gap-2 px-4 py-6 text-center', BAND[tone])}>
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white/20 ring-4 ring-white/30">
            <Svg d={icon} className="h-9 w-9" strokeWidth={3} />
          </span>
          <h3 ref={headingRef} tabIndex={-1} className="text-2xl font-extrabold focus:outline-none">
            {title}
          </h3>
          <p className="text-sm font-bold uppercase tracking-wider">{subtitle}</p>
        </div>
        <div className="flex items-center gap-3 bg-white p-4">
          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl">
            <ItemImage src={voucher.item.image} alt="" className="h-full w-full" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-base font-extrabold text-slate-900">{voucher.item.title}</p>
            <p className="font-mono text-sm font-bold text-slate-600">{voucher.voucher_code}</p>
          </div>
        </div>
        <dl className="grid gap-2 border-t border-slate-100 bg-white p-4 text-sm">
          {lines.map((l) => (
            <div key={l.label} className="flex items-baseline justify-between gap-3">
              <dt className="text-xs font-bold uppercase tracking-wider text-slate-400">{l.label}</dt>
              <dd className="text-right font-semibold text-slate-900">{l.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {footer}
    </div>
  );
}

function Notice({
  headingRef,
  tone,
  icon,
  title,
  children,
  alert = false,
}: {
  headingRef: HeadingRef;
  tone: Tone;
  icon: string;
  title: string;
  children?: ReactNode;
  alert?: boolean;
}) {
  const tile =
    tone === 'error' ? 'bg-rose-50 text-rose-600' : tone === 'warning' ? 'bg-amber-50 text-amber-600' : tone === 'success' ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-600';
  return (
    <div className="space-y-3 text-center">
      <div className={cx('mx-auto flex h-14 w-14 items-center justify-center rounded-2xl', tile)} aria-hidden="true">
        <Svg d={icon} />
      </div>
      <h3 ref={headingRef} tabIndex={-1} className="text-xl font-extrabold text-slate-900 focus:outline-none">
        {title}
      </h3>
      <div role={alert ? 'alert' : 'status'} className="space-y-3 text-sm leading-relaxed text-slate-600">
        {children}
      </div>
    </div>
  );
}

/** Untrusted scanned text: plain text only, capped, wrapped. Never a link. */
function CodeText({ value, label = 'Code' }: { value: string; label?: string }) {
  return (
    <p className="mx-auto max-w-full break-all rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left font-mono text-xs text-slate-800">
      <span className="mb-0.5 block font-sans text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</span>
      {displayScannedValue(value)}
    </p>
  );
}

function ScanNext({ onScanNext, disabled = false }: { onScanNext: () => void; disabled?: boolean }) {
  return (
    <Button size="lg" fullWidth onClick={onScanNext} disabled={disabled}>
      Scan next
    </Button>
  );
}

function RateLimited(props: StaffVoucherScannerModalProps & { headingRef: HeadingRef }) {
  const remaining = useCountdown(props.retryAfterSeconds ?? 0);
  return (
    <Notice headingRef={props.headingRef} tone="warning" icon={ICON.clock} title="Too many unknown codes">
      <p>
        {remaining > 0 ? (
          <>
            Too many unknown codes. Try again in <span className="font-mono font-bold text-slate-900">{remaining} s</span>.
          </>
        ) : (
          'You can scan again now.'
        )}
      </p>
      <ScanNext onScanNext={props.onScanNext} disabled={remaining > 0} />
    </Notice>
  );
}

function ErrorNotice(props: StaffVoucherScannerModalProps & { headingRef: HeadingRef }) {
  const code = props.error?.code;
  const retryable = !code || code === 'NETWORK_ERROR' || code === 'INTERNAL_ERROR' || code === 'MALFORMED_JSON';
  const body =
    code === 'INTERNAL_ERROR' || code === 'MALFORMED_JSON'
      ? "Something went wrong on our side. Couldn't validate."
      : code === 'UNAUTHENTICATED'
        ? 'Your session has expired. Please sign in again.'
        : retryable
          ? STAFF_SCAN_COPY.error
          : props.error?.error ?? "Couldn't validate this voucher.";
  return (
    <Notice headingRef={props.headingRef} tone="error" icon={ICON.warn} title="Couldn't validate" alert>
      <p>{body}</p>
      {retryable ? (
        <p className="text-xs text-slate-500">The voucher may or may not have been marked. Trying again is safe: it will only be marked once.</p>
      ) : null}
      <div className={cx('grid gap-3', retryable ? 'grid-cols-2' : 'grid-cols-1')}>
        {retryable ? <Button onClick={props.onTryAgain}>Try again</Button> : null}
        <Button variant="secondary" onClick={props.onScanNext}>
          Scan next
        </Button>
      </div>
    </Notice>
  );
}

function CameraProblem(props: StaffVoucherScannerModalProps & { headingRef: HeadingRef }) {
  const { phase, platform } = props;
  const view: { title: string; body: string; retry: boolean } =
    phase === 'camera-denied'
      ? { title: 'Camera access is off', body: platform === 'android' ? STAFF_SCAN_COPY.cameraDeniedAndroid : STAFF_SCAN_COPY.cameraDeniedWeb, retry: true }
      : phase === 'no-camera'
        ? { title: 'No camera found', body: STAFF_SCAN_COPY.noCamera, retry: true }
        : phase === 'camera-busy'
          ? { title: 'Camera in use', body: `${STAFF_SCAN_COPY.cameraBusy}. Close it, then tap Retry camera.`, retry: true }
          : phase === 'insecure-context'
            ? { title: 'Camera unavailable', body: `${STAFF_SCAN_COPY.insecure}. Type the code instead.`, retry: false }
            : { title: "Scanner couldn't start", body: STAFF_SCAN_COPY.cameraError, retry: true };
  return (
    <Notice headingRef={props.headingRef} tone="warning" icon={ICON.camera} title={view.title} alert>
      <p>{view.body}</p>
      {view.retry ? (
        <Button variant="secondary" fullWidth onClick={props.onRetryCamera}>
          Retry camera
        </Button>
      ) : null}
    </Notice>
  );
}

/* ------------------------------------------------------------------ */
/* Manual entry (R11.6)                                                */
/* ------------------------------------------------------------------ */

function ManualEntry({ phase, manualCode, manualError, onManualCodeChange, onSubmitManualCode, retryAfterSeconds }: StaffVoucherScannerModalProps) {
  const [localError, setLocalError] = useState<string | null>(null);
  const inputId = useId();
  const cameraDown = CAMERA_PHASES.has(phase);
  const limited = phase === 'rate-limited' && (retryAfterSeconds ?? 0) > 0;
  const remaining = useCountdown(limited ? retryAfterSeconds ?? 0 : 0);
  const blocked = limited && remaining > 0;
  const error = localError ?? manualError;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (blocked) return;
    const code = parseVoucherCode(manualCode);
    if (!code) {
      setLocalError(VOUCHER_CODE_ERROR);
      document.getElementById(inputId)?.focus();
      return;
    }
    setLocalError(null);
    onSubmitManualCode(code);
  };

  return (
    <form noValidate onSubmit={submit} className={cx('space-y-3 rounded-2xl border p-4', cameraDown ? 'border-indigo-200 bg-indigo-50/60' : 'border-slate-200 bg-slate-50')}>
      <TextField
        id={inputId}
        label="Type the code instead"
        value={manualCode}
        onChange={(e) => {
          if (localError) setLocalError(null);
          onManualCodeChange(e.target.value);
        }}
        placeholder="RUN-ABC-1234"
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        maxLength={64}
        inputMode="text"
        enterKeyHint="go"
        error={error}
        hint="The voucher code under the customer's QR code, e.g. RUN-ABC-1234."
        className="font-mono uppercase"
      />
      <Button type="submit" variant={cameraDown ? 'primary' : 'secondary'} fullWidth disabled={blocked}>
        Validate code
      </Button>
    </form>
  );
}
