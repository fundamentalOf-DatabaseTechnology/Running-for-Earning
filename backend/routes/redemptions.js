const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const Product = require('../models/Product');
const Redemption = require('../models/Redemption');
const { appendLedgerEntry, withUserLedgerLock } = require('../utils/hashChain');
const { getBalance } = require('../utils/ledger');
const { sendNotification } = require('../utils/notifications');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

// Voucher alphabet skips look-alike characters (0/O, 1/I) so codes survive
// being read aloud or copied by hand.
const VOUCHER_PREFIX = 'RDM-';
const VOUCHER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const VOUCHER_LENGTH = 8;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_TRANSACTION_ATTEMPTS = 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Jittered backoff: concurrent transactions on the same product all hit a
// write conflict, and staggering the retries stops them colliding again.
const retryDelay = (attempt) => 10 * attempt + Math.floor(Math.random() * 15 * attempt);

function generateVoucherCode() {
  const bytes = crypto.randomBytes(VOUCHER_LENGTH);
  let code = VOUCHER_PREFIX;

  for (const byte of bytes) {
    code += VOUCHER_ALPHABET[byte % VOUCHER_ALPHABET.length];
  }

  return code;
}

const isWriteConflict = (err) => err?.code === 112 || err?.codeName === 'WriteConflict';

// Any TransientTransactionError (write conflict, deadlock, an aborted
// transaction) is safe to retry from the start of the transaction.
const isTransientTransactionError = (err) =>
  isWriteConflict(err) ||
  err?.errorLabelSet?.has?.('TransientTransactionError') === true ||
  (typeof err?.hasErrorLabel === 'function' && err.hasErrorLabel('TransientTransactionError'));

const isDuplicateKey = (err) => err?.code === 11000;

// A colliding voucher code is retried with a fresh code; a colliding
// idempotency key means a parallel request already did the work.
const duplicateVoucher = (err) => isDuplicateKey(err) && Boolean(err?.keyPattern?.voucherCode);
const duplicateIdempotencyKey = (err) =>
  isDuplicateKey(err) && Boolean(err?.keyPattern?.idempotencyKey);

const transactionUnsupported = (err) =>
  err?.code === 20 ||
  /Transaction numbers are only allowed on a replica set/i.test(err?.message ?? '');

const replayResponse = async (req, res, redemption) =>
  res.status(200).json({
    success: true,
    replayed: true,
    remainingPoints: await getBalance(req.user._id),
    redemption
  });

// POST /api/redemptions — spend points on a product.
router.post('/', requireAuth, requireRole('runner'), async (req, res) => {
  const { productId, idempotencyKey } = req.body || {};

  if (!mongoose.isValidObjectId(productId)) {
    return res.status(400).json({ message: 'productId must be a valid product id' });
  }

  if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey.trim())) {
    return res.status(400).json({
      message: 'idempotencyKey must be 8-128 characters using letters, digits, "-" or "_"'
    });
  }

  const key = idempotencyKey.trim();

  try {
    // A retry of a request that already succeeded returns the original
    // redemption instead of charging the runner twice.
    const existing = await Redemption.findOne({ userId: req.user._id, idempotencyKey: key });

    if (existing) {
      return replayResponse(req, res, existing);
    }

    // The ledger entry is hash-chained, so the whole transaction (head read +
    // insert + commit) holds the user's ledger lock. Without it a concurrent
    // run or redemption could read the same head hash and fork the chain.
    await withUserLedgerLock(req.user._id, async () => {
      for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
        const session = await mongoose.startSession();

        try {
          session.startTransaction();

          const product = await Product.findOne({ _id: productId, isActive: true }).session(session);

          if (!product) {
            await session.abortTransaction();
            return res.status(404).json({ message: 'Product not found' });
          }

          const balance = await getBalance(req.user._id, session);

          if (balance < product.pointsCost) {
            await session.abortTransaction();
            return res.status(400).json({ message: 'Not enough points to redeem this product' });
          }

          // Conditional decrement keeps the stock check atomic: two transactions
          // cannot both take the last unit, one of them gets a write conflict.
          const reserved = await Product.findOneAndUpdate(
            { _id: product._id, isActive: true, stock: { $gt: 0 } },
            { $inc: { stock: -1 } },
            { returnDocument: 'after', session }
          );

          if (!reserved) {
            await session.abortTransaction();
            return res.status(409).json({ message: 'Product is out of stock' });
          }

          await appendLedgerEntry(req.user._id, -product.pointsCost, 'redemption', { session });

          const [redemption] = await Redemption.create(
            [
              {
                userId: req.user._id,
                productId: product._id,
                pointsSpent: product.pointsCost,
                idempotencyKey: key,
                voucherCode: generateVoucherCode(),
                status: 'active'
              }
            ],
            { session }
          );

          await session.commitTransaction();

          // Voucher is live: tell the runner (replays skip this below).
          await sendNotification({
            recipientId: req.user._id,
            type: 'redemption',
            title: 'Voucher ready',
            body: `${product.name} — code ${redemption.voucherCode}`,
            data: {
              redemptionId: String(redemption._id),
              productId: String(product._id),
              productName: product.name,
              voucherCode: redemption.voucherCode
            }
          });

          return res.status(201).json({
            success: true,
            replayed: false,
            remainingPoints: await getBalance(req.user._id),
            redemption
          });
        } catch (err) {
          if (session.inTransaction()) {
            await session.abortTransaction().catch(() => {});
          }

          if (duplicateIdempotencyKey(err)) {
            const replay = await Redemption.findOne({ userId: req.user._id, idempotencyKey: key });
            if (replay) return replayResponse(req, res, replay);
          }

          if (transactionUnsupported(err)) {
            console.error('Redemption transactions unavailable:', err.message);
            return res.status(503).json({
              message: 'Redemptions need a MongoDB replica set (Atlas or a local replica set)'
            });
          }

          if (isTransientTransactionError(err) || duplicateVoucher(err)) {
            if (attempt < MAX_TRANSACTION_ATTEMPTS) {
              await sleep(retryDelay(attempt));
              continue;
            }

            return res.status(409).json({ message: 'Could not complete the redemption, please retry' });
          }

          throw err;
        } finally {
          await session.endSession();
        }
      }

      return res.status(409).json({ message: 'Could not complete the redemption, please retry' });
    });
  } catch (err) {
    console.error('Create redemption error:', err);
    return res.status(500).json({ message: 'Failed to redeem product' });
  }
});

// GET /api/redemptions/my — the runner's own history, newest first.
router.get('/my', requireAuth, requireRole('runner'), async (req, res) => {
  try {
    const redemptions = await Redemption.find({ userId: req.user._id })
      .sort({ createdAt: -1 })
      .populate('productId', 'name imageUrl pointsCost');

    return res.json({ redemptions });
  } catch (err) {
    console.error('List redemptions error:', err);
    return res.status(500).json({ message: 'Failed to load redemptions' });
  }
});

module.exports = router;
