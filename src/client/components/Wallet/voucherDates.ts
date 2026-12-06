import { formatDate } from '../shared/format';
import type { WalletVoucher } from '../types';

/** One-line validity text per status: "Valid until …", "Used on …", "Expired on …". */
export function voucherValidityText(v: Pick<WalletVoucher, 'status' | 'voucher_expires_at' | 'used_at'>): string {
  if (v.status === 'Used') return v.used_at ? `Used on ${formatDate(v.used_at)}` : 'Used';
  if (v.status === 'Expired') return `Expired on ${formatDate(v.voucher_expires_at)}`;
  return `Valid until ${formatDate(v.voucher_expires_at)}`;
}
