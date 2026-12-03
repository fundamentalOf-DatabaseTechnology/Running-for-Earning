/**
 * Retry token for a redemption attempt. The server stores it with the
 * redemption and replays the original result for a repeated key, so a retry
 * after a timeout can never spend points twice.
 *
 * Generated once per attempt and reused until the outcome is known.
 */
export function newIdempotencyKey(): string {
  const webCrypto = typeof globalThis === 'undefined' ? undefined : globalThis.crypto;

  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }

  const random = () => Math.random().toString(36).slice(2, 10);

  return `rdm-${Date.now().toString(36)}-${random()}${random()}`;
}
