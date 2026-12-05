const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const PRESIGN_EXPIRES_IN_SECONDS = 15 * 60;

let client;

/** True when every R2 env var needed for uploads is present. */
function isR2Configured() {
  return Boolean(
    process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY &&
      process.env.R2_BUCKET_NAME &&
      process.env.R2_PUBLIC_URL
  );
}

/** Lazily built S3 client for R2 (`region` must be "auto" for R2). */
function getR2Client() {
  if (!isR2Configured()) {
    throw new Error('Cloudflare R2 is not configured (see backend/.env.example)');
  }

  if (!client) {
    client = new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
      }
    });
  }

  return client;
}

/** Public URL a stored object is served from (custom domain or r2.dev). */
function publicUrlFor(key) {
  return `${process.env.R2_PUBLIC_URL.replace(/\/$/, '')}/${key}`;
}

/** Strips characters that would break an object key. */
function sanitizeFileName(fileName) {
  return String(fileName || 'upload')
    .replace(/[^\w.\-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .slice(-120);
}

/** Builds a unique, collision-resistant object key for an event photo. */
function buildEventPhotoKey(eventId, fileName, uploaderId) {
  const stamp = Date.now();
  return `events/${eventId}/${stamp}-${uploaderId}-${sanitizeFileName(fileName)}`;
}

/** Presigned PUT URL the client uploads directly to. */
async function createPresignedPutUrl(key, contentType) {
  const command = new PutObjectCommand({
    Bucket: process.env.R2_BUCKET_NAME,
    Key: key,
    ContentType: contentType
  });

  const uploadUrl = await getSignedUrl(getR2Client(), command, {
    expiresIn: PRESIGN_EXPIRES_IN_SECONDS,
    // Binds the declared image type to the upload, so the object cannot be
    // stored with a different (e.g. text/html) content type.
    signableHeaders: new Set(['content-type'])
  });

  return { uploadUrl, fileUrl: publicUrlFor(key), key };
}

module.exports = {
  isR2Configured,
  getR2Client,
  publicUrlFor,
  buildEventPhotoKey,
  createPresignedPutUrl,
  PRESIGN_EXPIRES_IN_SECONDS
};
