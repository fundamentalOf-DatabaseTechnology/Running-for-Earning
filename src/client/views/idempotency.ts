/**
 * Client idempotency keys (R4.4 / R6.8): `crypto.randomUUID()`, with a random-hex fallback for
 * non-secure contexts. Both fit the server format `^[A-Za-z0-9_-]{1,128}$`. Never rendered.
 */
export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
