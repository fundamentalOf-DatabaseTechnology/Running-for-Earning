import { Badge } from '../shared/Badge';

export interface StockBadgeProps {
  stock: number;
  className?: string;
}

/** "In Stock" / "Out of Stock" badge. Stock 1 shows "Only 1 left" (mockup last-item edge case). */
export function StockBadge({ stock, className }: StockBadgeProps) {
  if (stock <= 0)
    return (
      <Badge tone="solidDanger" className={className}>
        Out of Stock
      </Badge>
    );
  if (stock === 1)
    return (
      <Badge tone="solidWarning" className={className}>
        In Stock · Only 1 left
      </Badge>
    );
  return (
    <Badge tone="success" className={className}>
      In Stock
    </Badge>
  );
}
