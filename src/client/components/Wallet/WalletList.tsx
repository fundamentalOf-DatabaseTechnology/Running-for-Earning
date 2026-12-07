import { useState } from 'react';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { cx } from '../shared/cx';
import type { LoadStatus, VoucherStatus, WalletVoucher } from '../types';
import { WalletVoucherCard } from './WalletVoucherCard';

export type WalletFilter = 'all' | VoucherStatus;

export interface WalletListProps {
  /** The user's vouchers (newest first), each with the redemption fields. */
  vouchers: WalletVoucher[] | null;
  status: LoadStatus;
  onSelectVoucher: (voucherId: number) => void;
  onRetry?: () => void;
  /** Empty-state call to action. */
  onBrowseCatalog?: () => void;
  /** Initial status tab. The tab itself is local UI state. */
  initialFilter?: WalletFilter;
  /**
   * Sprint 4 E11 (staff only): opens `StaffVoucherScannerModal`. Pass it ONLY when the user is staff
   * (`user.is_admin`, R11.12); when omitted nothing is rendered. Shown in every list status, because a
   * staff member's own wallet may be empty, loading or failed.
   */
  onValidateVoucher?: () => void;
}

const QR_ICON = (
  <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z"
    />
  </svg>
);

const FILTERS: ReadonlyArray<{ id: WalletFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'Active', label: 'Active' },
  { id: 'Used', label: 'Used' },
  { id: 'Expired', label: 'Expired' },
];

/** FR-4.5 My Rewards wallet: status filter (All / Active / Used / Expired), voucher cards, loading/error/empty states. */
export function WalletList({
  vouchers,
  status,
  onSelectVoucher,
  onRetry,
  onBrowseCatalog,
  initialFilter = 'all',
  onValidateVoucher,
}: WalletListProps) {
  const [filter, setFilter] = useState<WalletFilter>(initialFilter);
  const all = vouchers ?? [];
  const count = (f: WalletFilter) => (f === 'all' ? all.length : all.filter((v) => v.status === f).length);
  const shown = filter === 'all' ? all : all.filter((v) => v.status === filter);

  const filters =
    status === 'ready' && all.length > 0 ? (
      <div role="group" aria-label="Filter by status" className="flex items-center gap-1 rounded-xl bg-slate-100 p-1 text-xs font-bold">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={cx(
              'min-h-9 rounded-lg px-3 py-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
              filter === f.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900',
            )}
          >
            {f.label} <span className="font-mono text-slate-400">{count(f.id)}</span>
          </button>
        ))}
      </div>
    ) : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-3xl border border-slate-200/90 bg-white p-6 shadow-sm sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">My Rewards</h1>
          <p className="mt-0.5 text-sm text-slate-500">Your redeemed vouchers, redemption IDs and voucher codes.</p>
        </div>
        {onValidateVoucher ? (
          <div className="flex flex-col gap-3 sm:items-end">
            <Button onClick={onValidateVoucher} leftIcon={QR_ICON} className="self-start sm:self-auto">
              Validate voucher
            </Button>
            {filters}
          </div>
        ) : (
          filters
        )}
      </div>

      {status === 'loading' ? (
        <div aria-busy="true" aria-label="Loading your rewards" className="grid grid-cols-1 gap-5 md:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-44 animate-pulse rounded-3xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : null}

      {status === 'error' ? (
        <Alert
          tone="error"
          title="We couldn't load your rewards."
          action={
            onRetry ? (
              <Button variant="secondary" size="sm" onClick={onRetry}>
                Try again
              </Button>
            ) : undefined
          }
        >
          Your vouchers are safe. Please try again.
        </Alert>
      ) : null}

      {status === 'ready' && all.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white">
          <EmptyState
            title="No rewards yet"
            description="Redeem your running points in the catalog and your vouchers will appear here."
            action={onBrowseCatalog ? <Button onClick={onBrowseCatalog}>Browse Rewards</Button> : undefined}
          />
        </div>
      ) : null}

      {status === 'ready' && all.length > 0 && shown.length === 0 ? (
        <div className="rounded-3xl border border-slate-200 bg-white">
          <EmptyState title={`No ${filter.toLowerCase()} vouchers`} description="Try another status filter." />
        </div>
      ) : null}

      {status === 'ready' && shown.length > 0 ? (
        <ul className="grid grid-cols-1 gap-5 md:grid-cols-2" aria-label="Vouchers">
          {shown.map((v) => (
            <li key={v.id} className="flex">
              <WalletVoucherCard voucher={v} onSelect={onSelectVoucher} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
