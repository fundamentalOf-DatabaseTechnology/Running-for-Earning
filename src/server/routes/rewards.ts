import express, { Router } from 'express';
import { SESSION_COOKIE_NAME, resolveSession } from '../auth/sessions';
import { parseCookies } from './auth';
import { applyExpiryAdjustments, fetchLedgerBalance } from '../ledger';
import {
  getRewardItem,
  getVoucher,
  listRewardItems,
  listUserVouchers,
  markVoucherUsed,
  redeemReward,
  RedeemError,
} from '../rewards';

/**
 * KAN-7 (US-04): session-guarded reward-catalog / redemption / wallet API.
 *
 * Every endpoint resolves the user id from the httpOnly session cookie —
 * the same guard pattern as GET /api/profile (EC-E: 401 without/with an
 * invalid session; the user id NEVER comes from a request parameter).
 */

export const rewardsRouter = Router();

/** Session guard shared by all KAN-7 endpoints (EC-E). */
async function resolveUserId(req: express.Request): Promise<number | null> {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
  if (!token) return null;
  try {
    const session = await resolveSession(token);
    return session === null ? null : session.userId;
  } catch (error) {
    console.error('rewards: session lookup failed:', error);
    throw error;
  }
}

function isValidId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isValidIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 8 && value.length <= 100;
}

/** AC-1/AC-2/AC-3: session-guarded catalog + the session owner's balance. */
rewardsRouter.get('/catalog', async (req, res) => {
  let userId: number | null;
  try {
    userId = await resolveUserId(req);
  } catch {
    res.status(500).json({ error: 'Failed to load the catalog.' });
    return;
  }
  if (userId === null) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  try {
    // D1: settle expired points before reading the balance (KAN-6 contract).
    await applyExpiryAdjustments(userId);
    const [items, balance] = await Promise.all([listRewardItems(), fetchLedgerBalance(userId)]);
    res.status(200).json({ items, balance });
  } catch (error) {
    console.error('GET /api/rewards/catalog failed:', error);
    res.status(500).json({ error: 'Failed to load the catalog.' });
  }
});

/** AC-4: item detail (description, T&Cs, instructions, cost, stock). */
rewardsRouter.get('/items/:id', async (req, res) => {
  let userId: number | null;
  try {
    userId = await resolveUserId(req);
  } catch {
    res.status(500).json({ error: 'Failed to load the reward item.' });
    return;
  }
  if (userId === null) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  const itemId = Number(req.params.id);
  if (!Number.isInteger(itemId) || itemId <= 0) {
    res.status(400).json({ error: 'Invalid item id.' });
    return;
  }
  try {
    await applyExpiryAdjustments(userId);
    const [item, balance] = await Promise.all([getRewardItem(itemId), fetchLedgerBalance(userId)]);
    if (item === null) {
      res.status(404).json({ error: 'Reward item not found.' });
      return;
    }
    res.status(200).json({ item, balance });
  } catch (error) {
    console.error('GET /api/rewards/items/:id failed:', error);
    res.status(500).json({ error: 'Failed to load the reward item.' });
  }
});

/**
 * AC-8..AC-14: atomic redemption confirm. The body carries the item id,
 * the client-generated idempotency key (AC-10) and — for physical items
 * only (D2) — the five mandatory shipping-address fields.
 */
rewardsRouter.post('/redeem', async (req, res) => {
  let userId: number | null;
  try {
    userId = await resolveUserId(req);
  } catch {
    res.status(500).json({ error: 'Failed to redeem the reward.' });
    return;
  }
  if (userId === null) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }

  const body = (req.body ?? {}) as {
    itemId?: unknown;
    idempotencyKey?: unknown;
    address?: unknown;
  };
  if (!isValidId(body.itemId)) {
    res.status(400).json({ error: 'A valid reward item is required.' });
    return;
  }
  if (!isValidIdempotencyKey(body.idempotencyKey)) {
    res.status(400).json({ error: 'A valid idempotency key is required.' });
    return;
  }

  try {
    const result = await redeemReward({
      userId,
      itemId: body.itemId,
      idempotencyKey: body.idempotencyKey,
      address: (body.address ?? null) as Parameters<typeof redeemReward>[0]['address'],
    });
    // 201 created / 200 replayed — same voucher either way (AC-21).
    res.status(result.outcome === 'created' ? 201 : 200).json(result);
  } catch (error) {
    if (error instanceof RedeemError) {
      const status =
        error.code === 'INVALID_ADDRESS'
          ? 400
          : error.code === 'UNKNOWN_ITEM'
            ? 404
            : error.code === 'ROLLED_BACK'
              ? 500
              : 409; // OUT_OF_STOCK / INSUFFICIENT_POINTS
      res
        .status(status)
        .json({ error: error.message, code: error.code, ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}) });
      return;
    }
    console.error('POST /api/rewards/redeem failed:', error);
    res.status(500).json({ error: 'Transaction rolled back — no points lost.', code: 'ROLLED_BACK' });
  }
});

/** AC-16/AC-17/EC-G: session-scoped wallet with computed-on-read status (D1). */
rewardsRouter.get('/wallet', async (req, res) => {
  let userId: number | null;
  try {
    userId = await resolveUserId(req);
  } catch {
    res.status(500).json({ error: 'Failed to load your rewards.' });
    return;
  }
  if (userId === null) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  try {
    const vouchers = await listUserVouchers(userId);
    // Mockup "My Rewards (n)": the nav badge counts Active vouchers.
    const active_count = vouchers.filter((voucher) => voucher.status === 'Active').length;
    res.status(200).json({ vouchers, active_count });
  } catch (error) {
    console.error('GET /api/rewards/wallet failed:', error);
    res.status(500).json({ error: 'Failed to load your rewards.' });
  }
});

/** AC-18: mark an Active voucher Used (no un-Used, Expired blocked). */
rewardsRouter.post('/vouchers/:id/use', async (req, res) => {
  let userId: number | null;
  try {
    userId = await resolveUserId(req);
  } catch {
    res.status(500).json({ error: 'Failed to update the voucher.' });
    return;
  }
  if (userId === null) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  const redemptionId = Number(req.params.id);
  if (!Number.isInteger(redemptionId) || redemptionId <= 0) {
    res.status(400).json({ error: 'Invalid voucher id.' });
    return;
  }
  try {
    const result = await markVoucherUsed(userId, redemptionId);
    if ('error' in result) {
      if (result.error === 'NOT_FOUND') {
        res.status(404).json({ error: 'Voucher not found.' });
      } else {
        res.status(409).json({ error: 'Expired vouchers cannot be marked used.' });
      }
      return;
    }
    res.status(200).json({ voucher: result.voucher });
  } catch (error) {
    console.error('POST /api/rewards/vouchers/:id/use failed:', error);
    res.status(500).json({ error: 'Failed to update the voucher.' });
  }
});

/** AC-16: single-voucher detail (address shown for physical items, D2). */
rewardsRouter.get('/vouchers/:id', async (req, res) => {
  let userId: number | null;
  try {
    userId = await resolveUserId(req);
  } catch {
    res.status(500).json({ error: 'Failed to load the voucher.' });
    return;
  }
  if (userId === null) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  const redemptionId = Number(req.params.id);
  if (!Number.isInteger(redemptionId) || redemptionId <= 0) {
    res.status(400).json({ error: 'Invalid voucher id.' });
    return;
  }
  try {
    const voucher = await getVoucher(userId, redemptionId);
    if (voucher === null) {
      res.status(404).json({ error: 'Voucher not found.' });
      return;
    }
    res.status(200).json({ voucher });
  } catch (error) {
    console.error('GET /api/rewards/vouchers/:id failed:', error);
    res.status(500).json({ error: 'Failed to load the voucher.' });
  }
});
