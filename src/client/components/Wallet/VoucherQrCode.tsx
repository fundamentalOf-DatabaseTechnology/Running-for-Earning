import type { ReactNode } from 'react';
import { cx } from '../shared/cx';
import type { VoucherStatus } from '../types';

export interface VoucherQrCodeProps {
  /** Value to encode (the voucher code). */
  value: string;
  status: VoucherStatus;
  /**
   * Renders the QR graphic (BRD D4). Keeps this component free of a QR library, e.g.
   * `(v) => <QRCodeSVG value={v} size={176} />` from `qrcode.react`, or the as-built dependency-free encoder (Doc §7).
   */
  renderQrCode: (value: string) => ReactNode;
}

/**
 * D4 QR code area. Active vouchers show a scannable code. Used/Expired vouchers
 * show the code dimmed and overlaid with the status so it can't be scanned by mistake.
 */
export function VoucherQrCode({ value, status, renderQrCode }: VoucherQrCodeProps) {
  const active = status === 'Active';
  return (
    <figure className="flex flex-col items-center gap-2">
      <div className="relative rounded-2xl border border-slate-200 bg-white p-4">
        <div className={cx(!active && 'opacity-20 blur-[2px]')} aria-hidden={!active || undefined}>
          {renderQrCode(value)}
        </div>
        {!active ? (
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="rounded-full bg-slate-900 px-3 py-1 text-xs font-bold uppercase tracking-wider text-white">{status}</span>
          </span>
        ) : null}
      </div>
      <figcaption className="text-xs text-slate-500">{active ? 'Show this QR code at the partner store or checkout.' : `This voucher is ${status.toLowerCase()} and can't be used.`}</figcaption>
    </figure>
  );
}
