const express = require('express');
const mongoose = require('mongoose');
const { verifyLedgerChain } = require('../utils/hashChain');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// GET /api/ledger/verify — recompute the caller's hash chain.
// Admins may pass ?userId=<id> to audit somebody else.
router.get('/verify', requireAuth, async (req, res) => {
  const requestedUserId = req.query.userId;
  const isAdmin = req.user.role === 'admin';

  if (requestedUserId && !isAdmin) {
    return res.status(403).json({ message: 'Only admins can verify another user ledger' });
  }

  const targetUserId = requestedUserId ?? req.user._id;

  if (!mongoose.isValidObjectId(targetUserId)) {
    return res.status(400).json({ message: 'userId must be a valid user id' });
  }

  try {
    const result = await verifyLedgerChain(targetUserId);

    return res.json({
      ...result,
      userId: String(targetUserId)
    });
  } catch (err) {
    console.error('Verify ledger error:', err);
    return res.status(500).json({ message: 'Failed to verify ledger' });
  }
});

module.exports = router;
