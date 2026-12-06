/** FR-4.3 eligibility, computed on the client from catalog/detail payloads. The server always re-validates. */
export type RedeemEligibility =
  | { state: 'enabled'; pointsNeeded: 0 }
  | { state: 'insufficient'; pointsNeeded: number }
  | { state: 'out_of_stock'; pointsNeeded: number }
  | { state: 'balance_unavailable'; pointsNeeded: 0 };

/** Out of stock wins over insufficient points (matches server order, step 9 before step 10). */
export function getRedeemEligibility(balance: number | null, cost: number, stock: number): RedeemEligibility {
  if (stock <= 0) return { state: 'out_of_stock', pointsNeeded: balance == null ? 0 : Math.max(0, cost - balance) };
  if (balance == null) return { state: 'balance_unavailable', pointsNeeded: 0 };
  if (balance < cost) return { state: 'insufficient', pointsNeeded: cost - balance };
  return { state: 'enabled', pointsNeeded: 0 };
}

export const FULFILLMENT_LABEL = {
  digital: 'Digital voucher',
  physical: 'Physical item · shipped to you',
} as const;
