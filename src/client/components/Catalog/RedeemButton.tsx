import { Button } from '../shared/Button';
import { cx } from '../shared/cx';
import { formatPoints } from '../shared/format';
import { getRedeemEligibility } from './eligibility';

export interface RedeemButtonProps {
  balance: number | null;
  cost: number;
  stock: number;
  /** Opens the Confirm Redemption modal. Only callable in the enabled state. */
  onRedeem: () => void;
  className?: string;
}

/**
 * FR-4.3 "Redeem Now" in three states (+ a defensive fourth):
 * - enabled: "Redeem Now (600 PTS)"
 * - disabled: "Need 300 more points" (AC-4.2)
 * - disabled: "Out of Stock"
 * - disabled: "Balance unavailable" when balance is null (never guess)
 */
export function RedeemButton({ balance, cost, stock, onRedeem, className }: RedeemButtonProps) {
  const e = getRedeemEligibility(balance, cost, stock);
  if (e.state === 'enabled') {
    return (
      <Button size="lg" onClick={onRedeem} className={cx('flex-1', className)}>
        Redeem Now ({formatPoints(cost)} PTS)
      </Button>
    );
  }
  const label =
    e.state === 'out_of_stock' ? 'Out of Stock' : e.state === 'insufficient' ? `Need ${formatPoints(e.pointsNeeded)} more points` : 'Balance unavailable';
  return (
    <Button size="lg" disabled variant={e.state === 'insufficient' ? 'caution' : 'muted'} className={cx('flex-1 disabled:!opacity-100', className)}>
      {label}
    </Button>
  );
}
