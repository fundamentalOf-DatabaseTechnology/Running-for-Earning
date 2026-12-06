import { cx } from '../shared/cx';
import { formatDate } from '../shared/format';
import { ItemImage } from '../shared/ItemImage';
import type { WalletVoucher } from '../types';
import { VoucherStatusBadge } from './VoucherStatusBadge';
import { voucherValidityText } from './voucherDates';

export interface WalletVoucherCardProps {
  voucher: WalletVoucher;
  /** Opens the voucher detail view. */
  onSelect: (voucherId: number) => void;
}

/** Wallet list card: item photo (D5), title, redemption code + date, status, voucher code, validity. One button. */
export function WalletVoucherCard({ voucher, onSelect }: WalletVoucherCardProps) {
  const active = voucher.status === 'Active';
  return (
    <button
      type="button"
      onClick={() => onSelect(voucher.id)}
      aria-label={`${voucher.item.title}, ${voucher.status}, voucher ${voucher.voucher_code}. ${voucherValidityText(voucher)}. Open details.`}
      className={cx(
        'flex w-full flex-col gap-4 rounded-3xl border bg-white p-5 text-left shadow-sm transition hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2',
        active ? 'border-indigo-200/90' : 'border-slate-200',
      )}
    >
      <div className="flex w-full items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3.5">
          <ItemImage src={voucher.item.image} alt="" className={cx('h-12 w-12 shrink-0 rounded-2xl', !active && 'grayscale')} />
          <div className="min-w-0">
            <h3 className="truncate text-base font-extrabold text-slate-900">{voucher.item.title}</h3>
            <p className="mt-0.5 font-mono text-xs text-slate-500">
              {voucher.redemption_code} • {formatDate(voucher.created_at)}
            </p>
          </div>
        </div>
        <VoucherStatusBadge status={voucher.status} className="shrink-0" />
      </div>
      <div className="flex w-full flex-wrap items-end justify-between gap-2 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-3.5">
        <div>
          <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Voucher code</span>
          <span className={cx('font-mono text-sm font-extrabold tracking-wider', active ? 'text-slate-900' : 'text-slate-500 line-through')}>{voucher.voucher_code}</span>
        </div>
        <span className={cx('text-xs font-semibold', voucher.status === 'Expired' ? 'text-rose-600' : 'text-slate-500')}>{voucherValidityText(voucher)}</span>
      </div>
    </button>
  );
}
