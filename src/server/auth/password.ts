import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * Password hashing for US-01 (KAN-4).
 *
 * Format: `scrypt$N$r$p$saltHex$hashHex` — self-describing so parameters can
 * evolve without invalidating existing rows. Verification is timing-safe
 * (timingSafeEqual over equal-length derived keys).
 */

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const KEY_LENGTH_BYTES = 64;

/** Hash a plaintext password for storage. Never log the result or input. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH_BYTES, SCRYPT_PARAMS);
  const parts = [
    'scrypt',
    String(SCRYPT_PARAMS.N),
    String(SCRYPT_PARAMS.r),
    String(SCRYPT_PARAMS.p),
    salt.toString('hex'),
    derived.toString('hex'),
  ];
  return parts.join('$');
}

/**
 * Verify a plaintext password against a stored hash. Returns false for
 * malformed stored formats instead of throwing.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const expected = Buffer.from(parts[5], 'hex');
  try {
    const derived = await scrypt(
      password,
      Buffer.from(parts[4], 'hex'),
      expected.length,
      { N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]) },
    );
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Fixed-format dummy hash used to keep "unknown email" responses on the same
 * code path (and thus comparable timing) as "wrong password" responses.
 * Generated once per process for a random unreachable password.
 */
let dummyHashPromise: Promise<string> | null = null;
export function getDummyPasswordHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomBytes(32).toString('hex'));
  return dummyHashPromise;
}
