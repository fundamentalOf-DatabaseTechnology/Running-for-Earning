const fs = require('fs/promises');
const path = require('path');
const { DeleteObjectCommand } = require('@aws-sdk/client-s3');

const {
  PRESIGN_EXPIRES_IN_SECONDS,
  createPresignedPutUrl,
  getR2Client,
  isR2Configured
} = require('./r2Client');

// Uploads land in R2 when it is configured; otherwise they are written to
// `backend/uploads` and served by express.static, so the feature works in
// development without a bucket.
const UPLOAD_ROOT = path.join(__dirname, '..', 'uploads');
const LOCAL_URL_PREFIX = '/uploads/';

const SCOPES = ['avatars', 'products', 'events'];
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;

/** Object keys never leave these shapes: `<scope>/<owner>/<file>`. */
const KEY_PATTERN = /^(avatars|products|events)\/([A-Za-z0-9]{6,40})\/([A-Za-z0-9._-]{1,140})$/;

const storageMode = () => (isR2Configured() ? 'r2' : 'local');

/** Strips characters that would break an object key. */
function sanitizeFileName(fileName) {
  return String(fileName || 'upload')
    .replace(/[^\w.\-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .slice(-90);
}

/** Unique, collision-resistant key: `<scope>/<ownerId>/<stamp>-<rand>-<name>`. */
function buildObjectKey(scope, ownerId, fileName) {
  const stamp = Date.now();
  const random = Math.random().toString(36).slice(2, 8);
  return `${scope}/${ownerId}/${stamp}-${random}-${sanitizeFileName(fileName)}`;
}

function baseUrlOf(req) {
  return `${req.protocol}://${req.get('host')}`;
}

/** Public URL for a stored object, relative to the API host for local files. */
function publicUrlFor(key, origin) {
  if (isR2Configured()) {
    return `${process.env.R2_PUBLIC_URL.replace(/\/$/, '')}/${key}`;
  }

  return `${origin}${LOCAL_URL_PREFIX}${key}`;
}

/**
 * Everything the client needs to upload one image.
 *
 * R2 mode hands out a presigned PUT (direct-to-bucket). Local mode points at
 * `PUT /api/uploads/local`, which the same client code can stream to.
 */
async function createUploadTarget({ key, contentType, origin }) {
  if (isR2Configured()) {
    const { uploadUrl } = await createPresignedPutUrl(key, contentType);

    return {
      mode: 'r2',
      uploadUrl,
      fileUrl: publicUrlFor(key, origin),
      key,
      expiresIn: PRESIGN_EXPIRES_IN_SECONDS
    };
  }

  return {
    mode: 'local',
    uploadUrl: `${origin}/api/uploads/local?key=${encodeURIComponent(key)}`,
    fileUrl: publicUrlFor(key, origin),
    key,
    expiresIn: PRESIGN_EXPIRES_IN_SECONDS
  };
}

/**
 * Recognises a URL this app produced, and returns its object key.
 * Anything else (an external image, a `..` traversal) is rejected.
 */
function parseOwnedUrl(fileUrl) {
  if (typeof fileUrl !== 'string' || fileUrl.includes('..')) return null;

  const r2Base = process.env.R2_PUBLIC_URL?.replace(/\/$/, '');
  if (r2Base && fileUrl.startsWith(`${r2Base}/`)) {
    const key = fileUrl.slice(r2Base.length + 1).split('?')[0];
    return KEY_PATTERN.test(key) ? { key, kind: 'r2' } : null;
  }

  const marker = `${LOCAL_URL_PREFIX}`;
  const index = fileUrl.lastIndexOf(marker);
  if (index !== -1) {
    const key = fileUrl.slice(index + marker.length).split('?')[0];
    return KEY_PATTERN.test(key) ? { key, kind: 'local' } : null;
  }

  return null;
}

const isOwnedFileUrl = (fileUrl) => parseOwnedUrl(fileUrl) !== null;

const keyFromFileUrl = (fileUrl) => parseOwnedUrl(fileUrl)?.key ?? null;

/** Absolute path for a local key, refused when it would escape the upload dir. */
function localPathFor(key) {
  const target = path.resolve(UPLOAD_ROOT, key);
  const root = path.resolve(UPLOAD_ROOT);

  if (target !== root && !target.startsWith(`${root}${path.sep}`)) return null;
  return target;
}

function isValidObjectKey(key) {
  return typeof key === 'string' && KEY_PATTERN.test(key);
}

/** Writes a local-fallback upload. Returns the key, or throws a clear error. */
async function saveLocalObject(key, buffer, contentType) {
  if (!isValidObjectKey(key)) {
    const error = new Error('Invalid upload key');
    error.status = 400;
    throw error;
  }

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const error = new Error('Upload body is empty');
    error.status = 400;
    throw error;
  }

  if (buffer.length > MAX_UPLOAD_BYTES) {
    const error = new Error('Image is larger than 12 MB');
    error.status = 413;
    throw error;
  }

  if (!String(contentType || '').startsWith('image/')) {
    const error = new Error('Only image uploads are accepted');
    error.status = 400;
    throw error;
  }

  const target = localPathFor(key);
  if (!target) {
    const error = new Error('Invalid upload key');
    error.status = 400;
    throw error;
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, buffer);

  return key;
}

/**
 * Best-effort deletion of a stored object. A missing object is not an error:
 * the database row is the source of truth and may outlive the file.
 */
async function deleteStoredObject(fileUrlOrKey) {
  const parsed = parseOwnedUrl(fileUrlOrKey);
  const key = parsed?.key ?? (isValidObjectKey(fileUrlOrKey) ? fileUrlOrKey : null);

  if (!key) return false;

  if (parsed?.kind === 'r2') {
    try {
      await getR2Client().send(
        new DeleteObjectCommand({ Bucket: process.env.R2_BUCKET_NAME, Key: key })
      );
      return true;
    } catch (err) {
      console.error('R2 delete failed:', err.message);
      return false;
    }
  }

  const target = localPathFor(key);
  if (!target) return false;

  try {
    await fs.unlink(target);
    return true;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Local delete failed:', err.message);
    }
    return false;
  }
}

module.exports = {
  MAX_UPLOAD_BYTES,
  SCOPES,
  UPLOAD_ROOT,
  baseUrlOf,
  buildObjectKey,
  createUploadTarget,
  deleteStoredObject,
  isOwnedFileUrl,
  isValidObjectKey,
  keyFromFileUrl,
  parseOwnedUrl,
  publicUrlFor,
  sanitizeFileName,
  saveLocalObject,
  storageMode
};
