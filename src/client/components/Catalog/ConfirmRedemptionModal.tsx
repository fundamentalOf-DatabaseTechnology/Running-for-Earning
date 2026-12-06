import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { CopyButton } from '../shared/CopyButton';
import { Modal } from '../shared/Modal';
import { Spinner } from '../shared/Spinner';
import { cx } from '../shared/cx';
import { formatDate, formatPoints } from '../shared/format';
import { hasErrors, toAddressPayload, validateAddress } from '../shared/validation';
import type { CatalogItem, FieldErrors, RedeemError, RedeemResult, ShippingAddress } from '../types';
import { AddressForm } from './AddressForm';

/**
 * - `confirm`: summary (+ address form for physical items). Also used for INVALID_ADDRESS errors.
 * - `submitting`: request in flight. Locked: Confirm/Cancel disabled, Escape/backdrop ignored.
 * - `retrying`: automatic network retry in progress with the SAME idempotency key. Locked.
 * - `success`: show RDM + RUN codes and the new balance.
 * - `error`: terminal error view chosen by `error.code`.
 */
export type RedemptionPhase = 'confirm' | 'submitting' | 'retrying' | 'success' | 'error';

export interface ConfirmRedemptionModalProps {
  open: boolean;
  item: Pick<CatalogItem, 'id' | 'title' | 'cost' | 'fulfillment' | 'image'>;
  /** Current balance shown in the summary. */
  balance: number;
  phase: RedemptionPhase;
  /** POST /rewards/redeem error (or client NETWORK_ERROR). Read when phase is 'error'. */
  error?: RedeemError | null;
  /** For phase 'retrying': current attempt number and the max, e.g. 2 of 3. */
  retryAttempt?: number;
  maxRetries?: number;
  /** Controlled shipping address (physical items only). Start with EMPTY_ADDRESS. */
  address: ShippingAddress;
  onAddressChange: (address: ShippingAddress) => void;
  /**
   * User pressed "Confirm & Redeem" and client validation passed.
   * Dev: create the idempotency key HERE (crypto.randomUUID()), once per attempt, and keep it for retries.
   * `address` is trimmed, or null for digital items.
   */
  onConfirm: (address: ShippingAddress | null) => void;
  /** "Try again" after ROLLED_BACK or NETWORK_ERROR. Dev MUST resend with the SAME idempotency key (R4.3). */
  onTryAgain: () => void;
  /** Cancel / Close / Back to catalog. Never called while submitting or retrying. */
  onClose: () => void;
  /** Success payload (201 or 200 replay). Read when phase is 'success'. */
  result?: RedeemResult | null;
  /** Success: go to My Rewards wallet. */
  onViewWallet?: () => void;
}

/**
 * FR-4.4 / UX note 6. The idempotency key is never displayed (the mockup's
 * "Idempotency Key" row was a demo affordance and is intentionally removed).
 */
export function ConfirmRedemptionModal(props: ConfirmRedemptionModalProps) {
  const { open, item, balance, phase, error, onClose, result } = props;
  const busy = phase === 'submitting' || phase === 'retrying';
  const isAddressError = phase === 'error' && error?.code === 'INVALID_ADDRESS';
  const view: 'confirm' | 'success' | 'error' = phase === 'success' && result ? 'success' : phase === 'error' && error && !isAddressError ? 'error' : 'confirm';

  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (open && view !== 'confirm') headingRef.current?.focus();
  }, [open, view]);

  const title = view === 'success' ? 'Reward redeemed' : view === 'error' ? 'Redemption not completed' : 'Confirm redemption';

  return (
    <Modal open={open} onClose={onClose} dismissible={!busy} title={title} hideTitle size="md">
      {view === 'confirm' ? <ConfirmView {...props} busy={busy} isAddressError={isAddressError} /> : null}
      {view === 'success' && result ? <SuccessView headingRef={headingRef} result={result} item={item} onClose={onClose} onViewWallet={props.onViewWallet} /> : null}
      {view === 'error' && error ? <ErrorView headingRef={headingRef} error={error} item={item} balance={balance} onClose={onClose} onTryAgain={props.onTryAgain} /> : null}
    </Modal>
  );
}

/* ------------------------------------------------------------------ */

function ConfirmView({
  item,
  balance,
  phase,
  error,
  retryAttempt,
  maxRetries,
  address,
  onAddressChange,
  onConfirm,
  onClose,
  busy,
  isAddressError,
}: ConfirmRedemptionModalProps & { busy: boolean; isAddressError: boolean }) {
  const [localErrors, setLocalErrors] = useState<FieldErrors>({});
  const physical = item.fulfillment === 'physical';
  const newBalance = balance - item.cost;
  const addressErrors: FieldErrors = { ...(isAddressError ? error?.fields ?? {} : {}), ...localErrors };

  const handleAddressChange = (next: ShippingAddress) => {
    setLocalErrors({});
    onAddressChange(next);
  };

  const handleConfirm = () => {
    if (busy) return;
    if (physical) {
      const errs = validateAddress(address);
      setLocalErrors(errs);
      if (hasErrors(errs)) return;
      onConfirm(toAddressPayload(address));
    } else {
      onConfirm(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1.5 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600" aria-hidden="true">
          <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
        </div>
        <p className="text-lg font-extrabold text-slate-900" aria-hidden="true">
          Confirm redemption
        </p>
        <p className="text-xs text-slate-500">Points are deducted only if the whole redemption succeeds.</p>
      </div>

      <dl className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
        <SummaryRow label="Reward" value={<span className="font-bold text-slate-900">{item.title}</span>} />
        <SummaryRow label="Current balance" value={<span className="font-mono font-semibold text-slate-800">{formatPoints(balance)} PTS</span>} />
        <SummaryRow
          label={<span className="text-rose-600">Deduction</span>}
          value={<span className="font-mono font-bold text-rose-600">{'−'}{formatPoints(item.cost)} PTS</span>}
        />
        <div className="flex justify-between border-t border-slate-200 pt-2.5">
          <dt className="font-bold text-slate-900">New balance</dt>
          <dd className={cx('font-mono font-extrabold', newBalance >= 0 ? 'text-emerald-600' : 'text-rose-600')}>{formatPoints(newBalance)} PTS</dd>
        </div>
      </dl>

      {isAddressError ? <Alert tone="error" title="Please check your shipping address." /> : null}

      {physical ? <AddressForm values={address} onChange={handleAddressChange} errors={addressErrors} disabled={busy} /> : null}

      {phase === 'retrying' ? (
        <Alert tone="warning" title="Connection interrupted. Retrying safely…">
          <span className="flex items-center gap-2">
            <Spinner size="sm" label="" />
            {retryAttempt && maxRetries ? `Attempt ${retryAttempt} of ${maxRetries}. ` : ''}You will only be charged once.
          </span>
        </Alert>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={handleConfirm} loading={busy} loadingText={phase === 'retrying' ? 'Retrying…' : 'Redeeming…'}>
          Confirm &amp; Redeem
        </Button>
      </div>
    </div>
  );
}

function SummaryRow({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right">{value}</dd>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function SuccessView({
  headingRef,
  result,
  item,
  onClose,
  onViewWallet,
}: {
  headingRef: RefObject<HTMLHeadingElement>;
  result: RedeemResult;
  item: ConfirmRedemptionModalProps['item'];
  onClose: () => void;
  onViewWallet?: () => void;
}) {
  const r = result.redemption;
  return (
    <div className="space-y-5">
      <div className="space-y-1.5 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600" aria-hidden="true">
          <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h3 ref={headingRef} tabIndex={-1} className="text-lg font-extrabold text-slate-900 focus:outline-none" role="status">
          {r.item.title || item.title} redeemed!
        </h3>
        <p className="text-xs text-slate-500">
          {result.replayed ? 'This redemption was already completed. Here is your voucher.' : 'Your voucher is ready in My Rewards.'}
        </p>
      </div>

      <dl className="space-y-3 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4">
        <div>
          <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Redemption ID</dt>
          <dd className="font-mono text-sm font-bold text-slate-900">{r.redemption_code}</dd>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Voucher code</dt>
            <dd className="font-mono text-lg font-extrabold tracking-wider text-slate-900">{r.voucher_code}</dd>
          </div>
          <CopyButton value={r.voucher_code} />
        </div>
        <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-3 text-xs text-slate-600">
          <span>
            Valid until <strong>{formatDate(r.voucher_expires_at)}</strong>
          </span>
          <span>
            New balance <strong className="font-mono text-emerald-700">{formatPoints(result.balance)} PTS</strong>
          </span>
        </div>
        {r.address ? (
          <div className="border-t border-slate-200 pt-3 text-xs text-slate-600">
            <dt className="font-bold text-slate-900">Ships to</dt>
            <dd>
              {r.address.name}, {r.address.street}, {r.address.postal_code} {r.address.city}, {r.address.country}
            </dd>
          </div>
        ) : null}
      </dl>

      <div className={cx('grid gap-3', onViewWallet ? 'grid-cols-2' : 'grid-cols-1')}>
        <Button variant={onViewWallet ? 'secondary' : 'primary'} onClick={onClose}>
          Done
        </Button>
        {onViewWallet ? <Button onClick={onViewWallet}>View My Rewards</Button> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function ErrorView({
  headingRef,
  error,
  item,
  balance,
  onClose,
  onTryAgain,
}: {
  headingRef: RefObject<HTMLHeadingElement>;
  error: RedeemError;
  item: ConfirmRedemptionModalProps['item'];
  balance: number;
  onClose: () => void;
  onTryAgain: () => void;
}) {
  const noLoss = 'No points were deducted.';
  let title: string;
  let body: string;
  let canRetry = false;
  let closeLabel = 'Close';

  switch (error.code) {
    case 'OUT_OF_STOCK':
      title = 'Just sold out';
      body = `Someone claimed the last ${item.title} while you were confirming. ${noLoss}`;
      closeLabel = 'Back to catalog';
      break;
    case 'INSUFFICIENT_POINTS': {
      const needed = error.points_needed ?? Math.max(0, (error.cost ?? item.cost) - (error.balance ?? balance));
      title = 'Not enough points';
      body = `You need ${formatPoints(needed)} more points for this reward. ${noLoss}`;
      break;
    }
    case 'ROLLED_BACK':
      title = "Redemption didn't go through";
      body = `We hit a problem and safely rolled everything back. ${noLoss} You can try again.`;
      canRetry = true;
      break;
    case 'NETWORK_ERROR':
      title = "We couldn't confirm your redemption";
      body = 'The connection dropped before we heard back. Trying again is safe: you will never be charged twice for this redemption.';
      canRetry = true;
      break;
    case 'UNKNOWN_ITEM':
      title = 'Reward no longer available';
      body = `This reward was removed from the catalog. ${noLoss}`;
      closeLabel = 'Back to catalog';
      break;
    case 'UNAUTHENTICATED':
      title = 'Your session has expired';
      body = `Please sign in again. ${noLoss}`;
      break;
    default:
      title = 'Something went wrong';
      body = `We couldn't complete this redemption. ${noLoss} Please close this window and try again.`;
  }

  return (
    <div className="space-y-5">
      <div className="space-y-1.5 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-600" aria-hidden="true">
          <svg className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
        </div>
        <h3 ref={headingRef} tabIndex={-1} className="text-lg font-extrabold text-slate-900 focus:outline-none">
          {title}
        </h3>
        <p role="alert" className="text-sm leading-relaxed text-slate-600">
          {body}
        </p>
      </div>
      <div className={cx('grid gap-3', canRetry ? 'grid-cols-2' : 'grid-cols-1')}>
        <Button variant={canRetry ? 'secondary' : 'primary'} onClick={onClose}>
          {canRetry ? 'Cancel' : closeLabel}
        </Button>
        {canRetry ? <Button onClick={onTryAgain}>Try again</Button> : null}
      </div>
    </div>
  );
}
