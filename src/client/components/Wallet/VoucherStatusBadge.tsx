import { Badge } from '../shared/Badge';
import type { VoucherStatus } from '../types';

export interface VoucherStatusBadgeProps {
  status: VoucherStatus;
  className?: string;
}

const TONE = { Active: 'success', Used: 'neutral', Expired: 'danger' } as const;

/** FR-4.5 voucher status: Active (green), Used (grey), Expired (red). Status comes from the server (computed on read). */
export function VoucherStatusBadge({ status, className }: VoucherStatusBadgeProps) {
  return (
    <Badge tone={TONE[status]} className={className}>
      {status}
    </Badge>
  );
}
