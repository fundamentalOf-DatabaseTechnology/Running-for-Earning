import type * as ExpoCryptoModule from 'expo-crypto';

/**
 * Gives `globalThis.crypto.getRandomValues` to tweetnacl on native.
 *
 * tweetnacl resolves its PRNG **once, at module load**:
 *
 *   var crypto = typeof self !== 'undefined' ? (self.crypto || self.msCrypto) : null;
 *   if (crypto && crypto.getRandomValues) { randombytes = ... }
 *   else { var randombytes = function () { throw new Error('no PRNG'); }; }
 *
 * React Native defines `self` but never defines `crypto`, so on a device every
 * `nacl.randomBytes()` throws `Error: no PRNG` — which is why the encrypted chat
 * worked in a browser (where `crypto` exists) yet crashed on Android.
 *
 * Because the decision is made at import time, this module must be imported
 * *before* `tweetnacl`, not merely before the first key is generated. ESM
 * evaluates imports in declaration order, so `import './cryptoPolyfill'` placed
 * above `import nacl from 'tweetnacl'` is enough.
 *
 * `expo-crypto` is resolved lazily rather than imported here: the package calls
 * `requireNativeModule('ExpoCrypto')` at import time, which throws in any binary
 * that does not carry the module (Expo Go, or a build older than the dependency)
 * and would take down every screen that imports the chat crypto. Deferring the
 * `require` until randomness is actually requested keeps those screens working —
 * only encrypted chat, which genuinely needs the generator, fails.
 */
type CryptoLike = { getRandomValues?: (array: Uint8Array) => Uint8Array };

const target = globalThis as unknown as { crypto?: CryptoLike };

let expoCrypto: typeof ExpoCryptoModule | null | undefined;

function fillFromExpoCrypto(array: Uint8Array): Uint8Array | null {
  if (expoCrypto === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- must stay lazy, see above
      expoCrypto = require('expo-crypto') as typeof ExpoCryptoModule;
    } catch {
      expoCrypto = null;
    }
  }

  if (!expoCrypto || typeof expoCrypto.getRandomValues !== 'function') {
    return null;
  }

  // expo-crypto fills the supplied TypedArray in place and returns it, which is
  // exactly the shape tweetnacl expects.
  return expoCrypto.getRandomValues(array as never) as Uint8Array;
}

if (!target.crypto) {
  target.crypto = {};
}

if (typeof target.crypto.getRandomValues !== 'function') {
  target.crypto.getRandomValues = (array) => {
    const filled = fillFromExpoCrypto(array);

    if (!filled) {
      throw new Error(
        'No secure random number generator is available in this build (expo-crypto is missing)'
      );
    }

    return filled;
  };
}
