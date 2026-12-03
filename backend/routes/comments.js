const express = require('express');
const mongoose = require('mongoose');
const Comment = require('../models/Comment');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// DELETE /api/comments/:id — the comment's author or an admin.
router.delete('/:id', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid comment id' });
  }

  try {
    const comment = await Comment.findById(req.params.id).select('userId');

    if (!comment) {
      return res.status(404).json({ message: 'Comment not found' });
    }

    const isOwner = String(comment.userId) === String(req.user._id);
    const isAdmin = req.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: 'You can only delete your own comments' });
    }

    await Comment.deleteOne({ _id: comment._id });

    return res.json({ success: true, message: 'Comment deleted' });
  } catch (err) {
    console.error('Delete comment error:', err);
    return res.status(500).json({ message: 'Failed to delete comment' });
  }
});

module.exports = router;
