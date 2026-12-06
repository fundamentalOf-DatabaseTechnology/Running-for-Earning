import type { ReactNode } from 'react';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { CopyButton } from '../shared/CopyButton';
import { Spinner } from '../shared/Spinner';
import { formatDate, formatDateTime, formatPoints } from '../shared/format';
import { ItemImage } from '../shared/ItemImage';
import type { LoadStatus, WalletError, WalletVoucher } from '../types';
import { FULFILLMENT_LABEL } from '../Catalog/eligibility';
import { VoucherQrCode } from './VoucherQrCode';
import { VoucherStatusBadge } from './VoucherStatusBadge';
import { voucherValidityText } from './voucherDates';

export interface VoucherDetailProps {
  voucher: WalletVoucher | null;
  status: LoadStatus;
  /** Load error (e.g. voucher not found / network). */
  error?: WalletError | null;
  onBack: () => void;
  onRetry?: () => void;
  /** BRD D4: renders the QR graphic for the voucher code. See VoucherQrCode. */
  renderQrCode: (value: string) => ReactNode;
  /** Opens MarkUsedConfirmModal. The button shows only for Active vouchers. */
  onRequestMarkUsed?: () => void;
}

/** FR-4.5 voucher detail view: photo (D5), status, voucher code + copy, QR (D4), redemption ID, dates, cost, shipping, Mark as used. */
export function VoucherDetail({ voucher, status, error, onBack, onRetry, renderQrCode, onRequestMarkUsed }: VoucherDetailProps) {
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={onBack}>
        ← Back to My Rewards
      </Button>

      {status === 'loading' ? (
        <div className="flex justify-center rounded-3xl border border-slate-200 bg-white py-16 text-indigo-600">
          <Spinner size="lg" label="Loading voucher" />
        </div>
      ) : null}

      {status === 'error' ? (
        <Alert
          tone="error"
          title="We couldn't load this voucher."
          action={
            onRetry ? (
              <Button variant="secondary" size="sm" onClick={onRetry}>
                Try again
              </Button>
            ) : undefined
          }
        >
          {error?.code === 'NETWORK_ERROR' ? 'Check your connection and try again.' : error?.error}
        </Alert>
      ) : null}

      {status === 'ready' && voucher ? (
        <article aria-labelledby="voucher-title" className="overflow-hidden rounded-3xl border border-slate-200/90 bg-white shadow-sm">
          <div className="relative h-40 sm:h-52">
            <ItemImage src={voucher.item.image} alt={voucher.item.title} className="h-full w-full" />
            <VoucherStatusBadge status={voucher.status} className="absolute right-4 top-4" />
          </div>
          <div className="space-y-6 p-6">
            <div>
              <span className="text-[11px] font-semibold text-slate-500">{FULFILLMENT_LABEL[voucher.item.fulfillment]}</span>
              <h1 id="voucher-title" className="text-xl font-extrabold text-slate-900">
                {voucher.item.title}
              </h1>
              <p className="mt-0.5 text-sm text-slate-500">{voucherValidityText(voucher)}</p>
            </div>

            <div className="grid gap-6 md:grid-cols-2 md:items-center">
              <div className="space-y-3 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Voucher code</span>
                <p className="break-all font-mono text-2xl font-extrabold tracking-wider text-slate-900">{voucher.voucher_code}</p>
                {voucher.status === 'Active' ? <CopyButton value={voucher.voucher_code} /> : null}
              </div>
              <VoucherQrCode value={voucher.voucher_code} status={voucher.status} renderQrCode={renderQrCode} />
            </div>

            <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
              <DetailRow label="Redemption ID" value={<span className="font-mono">{voucher.redemption_code}</span>} />
              <DetailRow label="Redeemed" value={formatDateTime(voucher.created_at)} />
              <DetailRow label="Points spent" value={<span className="font-mono">{formatPoints(voucher.cost)} PTS</span>} />
              <DetailRow label={voucher.status === 'Expired' ? 'Expired on' : 'Valid until'} value={formatDate(voucher.voucher_expires_at)} />
              {voucher.used_at ? <DetailRow label="Used on" value={formatDateTime(voucher.used_at)} /> : null}
              {voucher.address ? (
                <DetailRow
                  label="Ships to"
                  value={
                    <span>
                      {voucher.address.name}
                      <br />
                      {voucher.address.street}
                      <br />
                      {voucher.address.postal_code} {voucher.address.city}, {voucher.address.country}
                    </span>
                  }
                />
              ) : null}
            </dl>

            {voucher.status === 'Active' && onRequestMarkUsed ? (
              <div className="border-t border-slate-100 pt-4">
                <Button variant="secondary" onClick={onRequestMarkUsed}>
                  Mark as used
                </Button>
              </div>
            ) : null}
          </div>
        </article>
      ) : null}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{label}</dt>
      <dd className="text-slate-800">{value}</dd>
    </div>
  );
}
