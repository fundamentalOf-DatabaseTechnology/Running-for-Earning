const express = require('express');
const mongoose = require('mongoose');

const { requireAuth } = require('../middleware/auth');
const {
  MAX_UPLOAD_BYTES,
  SCOPES,
  baseUrlOf,
  buildObjectKey,
  createUploadTarget,
  isValidObjectKey,
  saveLocalObject,
  storageMode
} = require('../utils/storage');

const router = express.Router();

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

// POST /api/uploads/presign — where a client uploads one image.
// `scope` decides the key prefix (and therefore who may later clear it).
router.post('/presign', requireAuth, async (req, res) => {
  const { fileName, contentType, scope, eventId } = req.body || {};

  if (typeof fileName !== 'string' || fileName.trim().length === 0) {
    return res.status(400).json({ message: 'fileName is required' });
  }

  if (!ALLOWED_IMAGE_TYPES.includes(contentType)) {
    return res.status(400).json({
      message: `contentType must be one of ${ALLOWED_IMAGE_TYPES.join(', ')}`
    });
  }

  if (!SCOPES.includes(scope)) {
    return res.status(400).json({ message: `scope must be one of ${SCOPES.join(', ')}` });
  }

  let ownerId = String(req.user._id);

  if (scope === 'events') {
    if (!mongoose.isValidObjectId(eventId)) {
      return res.status(400).json({ message: 'eventId is required for event photos' });
    }
    ownerId = String(eventId);
  }

  try {
    const key = buildObjectKey(scope, ownerId, fileName);
    const target = await createUploadTarget({
      key,
      contentType,
      origin: baseUrlOf(req)
    });

    return res.json(target);
  } catch (err) {
    console.error('Presign upload error:', err);
    return res.status(500).json({ message: 'Failed to create an upload URL' });
  }
});

// PUT /api/uploads/local?key=... — dev fallback when R2 is not configured.
// The body is the raw image, so it is streamed straight to disk.
router.put(
  '/local',
  requireAuth,
  express.raw({ type: ['image/*', 'application/octet-stream'], limit: MAX_UPLOAD_BYTES }),
  async (req, res) => {
    const key = typeof req.query.key === 'string' ? req.query.key : '';

    if (!isValidObjectKey(key)) {
      return res.status(400).json({ message: 'A valid upload key is required' });
    }

    if (storageMode() !== 'local') {
      return res.status(409).json({ message: 'Direct uploads are handled by cloud storage' });
    }

    // Keys are `<scope>/<ownerId>/<file>`; the owner segment must be the caller
    // (or, for event photos, an event id, which the confirm step authorises).
    const [scope, ownerId] = key.split('/');
    if (scope !== 'events' && ownerId !== String(req.user._id)) {
      return res.status(403).json({ message: 'This upload key belongs to another user' });
    }

    try {
      await saveLocalObject(key, req.body, req.headers['content-type']);

      return res.status(201).json({ success: true, key });
    } catch (err) {
      if (err.status) {
        return res.status(err.status).json({ message: err.message });
      }
      console.error('Local upload error:', err);
      return res.status(500).json({ message: 'Failed to store the image' });
    }
  }
);

// GET /api/uploads/config — lets the app show a clear hint when uploads are off.
router.get('/config', requireAuth, (req, res) => {
  res.json({ mode: storageMode(), maxBytes: MAX_UPLOAD_BYTES });
});

module.exports = router;
