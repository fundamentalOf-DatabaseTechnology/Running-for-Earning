/**
 * KAN-7 (US-04) API client for the session-guarded rewards endpoints
 * (catalog / redeem / wallet). Same conventions as dashboard/api.ts:
 * credentials: 'include' (cross-origin cookie, KAN-6 rework 1) and
 * truthful error propagation — callers render real states, never fake data.
 */

const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

export type Fulfillment = 'digital' | 'physical';

export interface RewardItem {
  id: number;
  slug: string;
  title: string;
  description: string;
  terms: string;
  cost: number;
  stock: number;
  fulfillment: Fulfillment;
  image: string;
  voucher_valid_days: number;
}

export type VoucherStatus = 'Active' | 'Used' | 'Expired';

export interface ShippingAddress {
  name: string;
  street: string;
  city: string;
  postal_code: string;
  country: string;
}

export interface Voucher {
  id: number;
  redemption_code: string;
  voucher_code: string;
  item_id: number;
  item_title: string;
  item_image: string;
  item_slug: string;
  cost: number;
  fulfillment: Fulfillment;
  status: VoucherStatus;
  redeemed_at: string;
  voucher_expires_at: string;
  used_at: string | null;
  address: ShippingAddress | null;
}

export interface CatalogResponse {
  items: RewardItem[];
  balance: number;
}

export interface WalletResponse {
  vouchers: Voucher[];
  active_count: number;
}

export interface RedeemSuccess {
  outcome: 'created' | 'replayed';
  voucher: Voucher;
}

/** Machine-readable redemption failure payload (server/routes/rewards.ts). */
export interface RedeemApiError extends Error {
  code?: string;
  fieldErrors?: Record<string, string>;
}

async function parseError(response: Response): Promise<RedeemApiError> {
  let message = `Request failed (HTTP ${response.status}).`;
  let code: string | undefined;
  let fieldErrors: Record<string, string> | undefined;
  try {
    const body = (await response.json()) as { error?: string; code?: string; fieldErrors?: Record<string, string> };
    if (body.error) message = body.error;
    code = body.code;
    fieldErrors = body.fieldErrors;
  } catch {
    // Non-JSON failure body: keep the generic message.
  }
  const error = new Error(message) as RedeemApiError;
  error.code = code;
  error.fieldErrors = fieldErrors;
  return error;
}

/** AC-2: session-guarded catalog (items come from the DB, never client data). */
export async function fetchCatalog(): Promise<CatalogResponse> {
  const response = await fetch(`${API_BASE_URL}/api/rewards/catalog`, { credentials: 'include' });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as CatalogResponse;
}

/** AC-4: item detail with a fresh balance (FR-4.2). */
export async function fetchRewardItem(itemId: number): Promise<{ item: RewardItem; balance: number }> {
  const response = await fetch(`${API_BASE_URL}/api/rewards/items/${itemId}`, { credentials: 'include' });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as { item: RewardItem; balance: number };
}

/**
 * AC-10/AC-11: confirm a redemption. `idempotencyKey` is generated per
 * attempt (generateIdempotencyKey) and deduplicates server-side (AC-21).
 */
export async function redeemReward(input: {
  itemId: number;
  idempotencyKey: string;
  address?: ShippingAddress;
}): Promise<RedeemSuccess> {
  const response = await fetch(`${API_BASE_URL}/api/rewards/redeem`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as RedeemSuccess;
}

/** AC-16/AC-17: session-scoped wallet with computed-on-read status (D1). */
export async function fetchWallet(): Promise<WalletResponse> {
  const response = await fetch(`${API_BASE_URL}/api/rewards/wallet`, { credentials: 'include' });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as WalletResponse;
}

/** AC-18: mark an Active voucher Used. */
export async function markVoucherUsed(voucherId: number): Promise<Voucher> {
  const response = await fetch(`${API_BASE_URL}/api/rewards/vouchers/${voucherId}/use`, {
    method: 'POST',
    credentials: 'include',
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  const body = (await response.json()) as { voucher: Voucher };
  return body.voucher;
}

/**
 * AC-10: `idem_` + 8 random hex chars, unique per attempt. Regenerated
 * every time the confirm modal is opened (mockup: `idem_9a8f2c`).
 */
export function generateIdempotencyKey(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `idem_${hex}`;
}

/** AC-6: `600` -> "600 PTS" (mockup cost label). */
export function formatCost(cost: number): string {
  return `${cost.toLocaleString('en-US')} PTS`;
}
