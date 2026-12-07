/**
 * E7 (Sprint 3): admin-only reward image upload (server-side multipart, R7.4).
 *
 * POST /api/admin/rewards/items/:id/image
 *   requireSession (401) -> requireAdmin (403)       both BEFORE any body parsing (an anonymous or
 *                                                     non-admin upload is never buffered)
 *   -> :id (400) -> storage configured? (503) -> multer memory storage, this route only (400/413)
 *   -> magic-byte sniff (415) -> item exists? (404) -> putObject (502) -> UPDATE image_url (404/500)
 *
 * Never touches point_ledger or users rows (only a single-statement reward_items row update, so it cannot
 * deadlock with redeem's users -> reward_items lock order). Talks to object storage only via storage.ts.
 */
import { randomUUID } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { requireSession, sessionUserId } from './auth.js';
import { getPool } from './db.js';
import { HttpError, validationError } from './errors.js';
import { badId } from './rewards.js';
import { getObjectStorage } from './storage.js';
import { parseIdParam } from './validation.js';

export const MAX_IMAGE_BYTES = 2_097_152; // 2 MiB, inclusive (R7.5)
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
type ImageType = (typeof ALLOWED_IMAGE_TYPES)[number];
const EXT: Record<ImageType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable'; // R7.7: keys are never reused

/** Fault-injection seam for QA (AC-7.10): runs between a successful putObject and the DB UPDATE. */
export const imageHooks: {
  afterPut?: () => Promise<void>;
} = {};

/* ------------------------------------------------------------------ middleware */

/**
 * R7.9 / R11.2: 403 FORBIDDEN with `message` unless users.is_admin. Must run after requireSession.
 * A factory so each router keeps its own 403 copy (the image route's message is asserted verbatim).
 */
export function requireAdminWith(message: string) {
  return async function requireAdminGuard(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const userId = sessionUserId(req);
    const r = await getPool().query<{ is_admin: boolean }>('SELECT is_admin FROM users WHERE id = $1', [userId]);
    if (r.rows[0]?.is_admin !== true) {
      throw new HttpError(403, 'FORBIDDEN', message);
    }
    next();
  };
}

/** R7.9: the Sprint 3 image-route guard (message unchanged). */
export const requireAdmin = requireAdminWith('Only admins can change reward images.');

/* ------------------------------------------------------------------ helpers */

const imageField = (msg: string) => validationError({ image: msg });
const tooLarge = () =>
  new HttpError(413, 'FILE_TOO_LARGE', 'The image must be 2 MB or smaller.', { max_bytes: MAX_IMAGE_BYTES });
const unsupportedType = () =>
  new HttpError(415, 'UNSUPPORTED_IMAGE_TYPE', 'Use a JPG, PNG or WebP image.', { allowed: [...ALLOWED_IMAGE_TYPES] });
const unknownItem = () => new HttpError(404, 'UNKNOWN_ITEM', 'This reward is no longer available.');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 10, parts: 12 },
}).single('image');

/** Runs multer and maps its errors to the R7.5 / API-contract envelope. */
function parseMultipart(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    upload(req, res, (err: unknown) => {
      if (!err) return resolve();
      const code = err instanceof multer.MulterError ? err.code : undefined;
      if (code === 'LIMIT_FILE_SIZE') return reject(tooLarge());
      if (code === 'LIMIT_UNEXPECTED_FILE' || code === 'LIMIT_FILE_COUNT') {
        return reject(imageField('Send exactly one file in the "image" field.'));
      }
      return reject(imageField('The upload could not be read. Send one image as multipart/form-data.'));
    });
  });
}

/** Magic-byte sniff (R7.5). Returns null for anything that is not JPEG, PNG or WebP. */
export function sniffImageType(b: Buffer): ImageType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/** Declared part Content-Type, lowercased, parameters stripped. */
function declaredType(mimetype: string | undefined): string {
  return (mimetype ?? '').split(';')[0].trim().toLowerCase();
}

async function deleteOrphan(storage: { deleteObject(key: string): Promise<void> }, key: string): Promise<void> {
  try {
    await storage.deleteObject(key);
  } catch {
    console.error(`[images] orphan cleanup failed: ${key}`);
  }
}

/* ------------------------------------------------------------------ route */

export const adminRouter = Router();
adminRouter.use(requireSession, requireAdmin);

adminRouter.post('/rewards/items/:id/image', async (req, res) => {
  // 2. Path id.
  const id = parseIdParam(req.params.id);
  if (id === null) throw badId();

  // 3. Storage configured?
  const storage = getObjectStorage();
  if (!storage) {
    throw new HttpError(503, 'STORAGE_NOT_CONFIGURED', 'Image uploads are not set up on this server.');
  }

  // 4-5. Parse the multipart body (this route only).
  await parseMultipart(req, res);
  const file = req.file;
  if (!file) throw imageField('Attach one image in the "image" field.');
  if (file.size === 0 || file.buffer.length === 0) throw imageField('The image file is empty.');

  // 6. Type: declared must be allowed AND equal the sniffed type.
  const declared = declaredType(file.mimetype);
  if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(declared)) throw unsupportedType();
  const sniffed = sniffImageType(file.buffer);
  if (sniffed === null || sniffed !== declared) throw unsupportedType();

  // 7. Item must exist before anything reaches the bucket.
  const exists = await getPool().query('SELECT id FROM reward_items WHERE id = $1', [id]);
  if (exists.rowCount !== 1) throw unknownItem();

  // 8. Put the object under a fresh key (client filename never used).
  const key = `rewards/${id}/${randomUUID()}.${EXT[sniffed]}`;
  try {
    await storage.putObject({ key, body: file.buffer, contentType: sniffed, cacheControl: IMAGE_CACHE_CONTROL });
  } catch (err) {
    console.error(`[images] put failed: ${(err as { name?: string })?.name ?? 'Error'}`);
    throw new HttpError(502, 'STORAGE_UNAVAILABLE', 'The image could not be stored. Please try again.');
  }

  // 9-10. Point the item at the new object; clean up the orphan if the DB write does not land.
  let row: Record<string, unknown> | undefined;
  try {
    await imageHooks.afterPut?.();
    const r = await getPool().query(
      `UPDATE reward_items SET image_url = $1 WHERE id = $2
       RETURNING id, slug, title, image_url, COALESCE(image_url, image) AS image`,
      [storage.publicUrl(key), id],
    );
    row = r.rows[0];
  } catch (err) {
    await deleteOrphan(storage, key);
    console.error('[images] image_url update failed:', (err as Error)?.message ?? err);
    throw new HttpError(500, 'INTERNAL_ERROR', 'Something went wrong. Please try again.');
  }
  if (!row) {
    await deleteOrphan(storage, key);
    throw unknownItem();
  }

  // 11.
  res.json({ item: row });
});
