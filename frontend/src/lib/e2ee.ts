// Must stay the first import: tweetnacl picks its PRNG when it is evaluated, so
// the polyfill has to be installed before that happens or it throws 'no PRNG'
// on device. See cryptoPolyfill.ts.
import '@/lib/cryptoPolyfill';

import nacl from 'tweetnacl';
import { decodeBase64, decodeUTF8, encodeBase64, encodeUTF8 } from 'tweetnacl-util';

import { storage } from '@/lib/storage';
import { ApiError, registerChatKey } from '@/services/api';

/**
 * End-to-end encryption for 1-on-1 chat.
 *
 * Identity: one X25519 key pair per user, generated on this device. The secret
 * key is written to secure storage and never sent anywhere; only the public key
 * is published (`PUT /users/me/chat-key`) and handed to chat partners.
 *
 * Sending (sender S to recipient R):
 *   K          = SHA512(DH(IK_S, IK_R) || DH(EK, IK_R))[0..32]
 *   ciphertext = XSalsa20-Poly1305(K, nonce, plaintext)
 *   wrappedKey = XSalsa20-Poly1305(SHA512(DH(IK_S, IK_S))[0..32], keyNonce, K)
 *
 * The static-static term binds the sender's identity (a server cannot forge a
 * message from S without IK_S), the ephemeral term keeps the payload key out of
 * reach of anyone who later learns the identity keys, and `wrappedKey` lets the
 * sender re-read their own history after a reload.
 *
 * Not provided: a ratchet (no post-compromise security) and multi-device key
 * sharing — the secret key lives on one device by design.
 */
export const E2EE_SCHEME = 'x25519-v1';

export type ChatKeyPair = {
  publicKey: string;
  secretKey: Uint8Array;
};

export type MessageEnvelope = {
  scheme: typeof E2EE_SCHEME;
  ciphertext: string;
  nonce: string;
  senderKey: string;
  wrappedKey: string;
  keyNonce: string;
};

/**
 * ready    - this device holds the registered key
 * mismatch - the account has a different key registered and rotating failed
 * missing  - the key exists locally but could not be published yet
 */
export type IdentityStatus = 'ready' | 'mismatch' | 'missing';

export type ChatIdentity = {
  keys: ChatKeyPair | null;
  status: IdentityStatus;
  /** True when this device replaced a registered key that could not be opened here. */
  recovered?: boolean;
};

const KEY_LENGTH = nacl.box.publicKeyLength;
const storageKeyFor = (userId: string) => `chat_identity_key_${userId}`;

const concat = (first: Uint8Array, second: Uint8Array) => {
  const out = new Uint8Array(first.length + second.length);
  out.set(first, 0);
  out.set(second, first.length);
  return out;
};

/** SHA-512 truncated to a 32-byte secretbox key. */
const digestKey = (...parts: Uint8Array[]) => {
  const merged = parts.reduce((acc, part) => concat(acc, part), new Uint8Array(0));
  return nacl.hash(merged).slice(0, nacl.secretbox.keyLength);
};

async function readStoredKeys(userId: string): Promise<ChatKeyPair | null> {
  const stored = await storage.getItem(storageKeyFor(userId));
  if (!stored) return null;

  try {
    const secretKey = decodeBase64(stored);
    if (secretKey.length !== nacl.box.secretKeyLength) return null;

    const { publicKey } = nacl.box.keyPair.fromSecretKey(secretKey);
    return { publicKey: encodeBase64(publicKey), secretKey };
  } catch {
    return null;
  }
}

async function createStoredKeys(userId: string): Promise<ChatKeyPair> {
  const pair = nacl.box.keyPair();
  await storage.setItem(storageKeyFor(userId), encodeBase64(pair.secretKey));

  return { publicKey: encodeBase64(pair.publicKey), secretKey: pair.secretKey };
}

/**
 * Makes sure this device has an identity that matches the one registered on the
 * account. When the registered key cannot be opened here (wiped app data, a new
 * device, or a stale session snapshot), a local key is generated/claimed and the
 * server registration is rotated automatically so new messages work again.
 * Messages encrypted for the lost key stay unreadable — that is by design.
 */
export async function ensureChatIdentity(
  userId: string,
  token: string | null | undefined,
  registeredPublicKey?: string | null
): Promise<ChatIdentity> {
  const stored = await readStoredKeys(userId);

  if (stored) {
    if (!registeredPublicKey) {
      // The session snapshot may predate this device's registration: confirm it.
      try {
        await registerChatKey(token, stored.publicKey);
        return { keys: stored, status: 'ready' };
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) {
          // Offline or a transient failure: the stored key is still usable here.
          return { keys: stored, status: 'ready' };
        }
      }

      // The account has a different key: this device owns the only secret, so
      // claim the registration and keep new messages readable.
      try {
        await registerChatKey(token, stored.publicKey, { rotate: true });
        return { keys: stored, status: 'ready', recovered: true };
      } catch {
        return { keys: stored, status: 'mismatch' };
      }
    }

    if (registeredPublicKey === stored.publicKey) {
      return { keys: stored, status: 'ready' };
    }

    try {
      await registerChatKey(token, stored.publicKey, { rotate: true });
      return { keys: stored, status: 'ready', recovered: true };
    } catch {
      return { keys: stored, status: 'mismatch' };
    }
  }

  // No secret on this device: the account's old key (if any) can never be opened
  // here. Generate a fresh identity and rotate the registration automatically.
  const created = await createStoredKeys(userId);
  const rotating = Boolean(registeredPublicKey);

  try {
    await registerChatKey(token, created.publicKey, rotating ? { rotate: true } : undefined);
    return { keys: created, status: 'ready', recovered: rotating };
  } catch (err) {
    if (!rotating && err instanceof ApiError && err.status === 409) {
      // The account already had a key the stale session did not know about.
      try {
        await registerChatKey(token, created.publicKey, { rotate: true });
        return { keys: created, status: 'ready', recovered: true };
      } catch {
        // fall through to the retry state below
      }
    }

    // Registration failed (offline or a race): keep the keys, retry next mount.
    return { keys: created, status: 'missing', recovered: rotating };
  }
}

export function encryptMessage(
  plaintext: string,
  me: ChatKeyPair,
  recipientPublicKey: string
): MessageEnvelope {
  const recipientKey = decodeBase64(recipientPublicKey);
  if (recipientKey.length !== KEY_LENGTH) {
    throw new Error('Recipient chat key is not a valid X25519 public key');
  }

  const ephemeral = nacl.box.keyPair();
  const staticShared = nacl.box.before(recipientKey, me.secretKey);
  const ephemeralShared = nacl.box.before(recipientKey, ephemeral.secretKey);
  const messageKey = digestKey(staticShared, ephemeralShared);

  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const ciphertext = nacl.secretbox(decodeUTF8(plaintext), nonce, messageKey);

  // Copy of the message key only this identity can open, for the sender's log.
  const selfShared = nacl.box.before(decodeBase64(me.publicKey), me.secretKey);
  const keyNonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const wrappedKey = nacl.secretbox(messageKey, keyNonce, digestKey(selfShared));

  return {
    scheme: E2EE_SCHEME,
    ciphertext: encodeBase64(ciphertext),
    nonce: encodeBase64(nonce),
    senderKey: encodeBase64(ephemeral.publicKey),
    wrappedKey: encodeBase64(wrappedKey),
    keyNonce: encodeBase64(keyNonce),
  };
}

/**
 * Opens an envelope. `senderPublicKey` is the *identity* key of the author;
 * it is ignored for the viewer's own messages, which use the wrapped key.
 */
export function decryptMessage(
  envelope: Pick<MessageEnvelope, 'ciphertext' | 'nonce' | 'senderKey'> &
    Partial<Pick<MessageEnvelope, 'wrappedKey' | 'keyNonce'>>,
  me: ChatKeyPair,
  senderPublicKey: string | null,
  isMine: boolean
): string | null {
  try {
    const nonce = decodeBase64(envelope.nonce);
    const ciphertext = decodeBase64(envelope.ciphertext);

    let messageKey: Uint8Array | null = null;

    if (isMine) {
      if (!envelope.wrappedKey || !envelope.keyNonce) return null;

      const selfShared = nacl.box.before(decodeBase64(me.publicKey), me.secretKey);
      messageKey = nacl.secretbox.open(
        decodeBase64(envelope.wrappedKey),
        decodeBase64(envelope.keyNonce),
        digestKey(selfShared)
      );
    } else {
      if (!senderPublicKey) return null;

      const staticShared = nacl.box.before(decodeBase64(senderPublicKey), me.secretKey);
      const ephemeralShared = nacl.box.before(decodeBase64(envelope.senderKey), me.secretKey);
      messageKey = digestKey(staticShared, ephemeralShared);
    }

    if (!messageKey) return null;

    const opened = nacl.secretbox.open(ciphertext, nonce, messageKey);
    return opened ? encodeUTF8(opened) : null;
  } catch {
    return null;
  }
}

/** 60-digit fingerprint both sides can read out loud to detect a swapped key. */
export function safetyNumber(firstPublicKey: string, secondPublicKey: string): string {
  const [a, b] = [firstPublicKey, secondPublicKey].sort();
  const digest = nacl.hash(decodeUTF8(`${a}|${b}`));

  const groups: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    const slice = digest.slice(index * 3, index * 3 + 3);
    const value = ((slice[0] << 16) | (slice[1] << 8) | slice[2]) % 100000;
    groups.push(String(value).padStart(5, '0'));
  }

  return groups.join(' ');
}

export type GroupRecipient = {
  userId: string;
  publicKey: string;
};

export type GroupEnvelope = {
  scheme: typeof E2EE_SCHEME;
  ciphertext: string;
  nonce: string;
  senderKey: string;
  wrappedKeys: { userId: string; key: string; nonce: string }[];
};

/** Wraps `contentKey` for one identity, using the same DH the 1:1 path uses. */
function wrapContentKey(
  contentKey: Uint8Array,
  recipientKey: Uint8Array,
  mySecretKey: Uint8Array,
  ephemeralSecretKey: Uint8Array
): { key: string; nonce: string } {
  const staticShared = nacl.box.before(recipientKey, mySecretKey);
  const ephemeralShared = nacl.box.before(recipientKey, ephemeralSecretKey);
  const wrappingKey = digestKey(staticShared, ephemeralShared);

  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);

  return {
    key: encodeBase64(nacl.secretbox(contentKey, nonce, wrappingKey)),
    nonce: encodeBase64(nonce),
  };
}

/**
 * Group/club variant of the 1:1 envelope: one random content key encrypts the
 * text, and that key is wrapped separately for every member (the sender
 * included, so their own history stays readable). A member who has not
 * registered an identity key yet simply has no entry and cannot open it.
 */
export function encryptGroupMessage(
  plaintext: string,
  me: ChatKeyPair,
  myUserId: string,
  recipients: GroupRecipient[]
): GroupEnvelope {
  const contentKey = nacl.randomBytes(nacl.secretbox.keyLength);
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const ciphertext = nacl.secretbox(decodeUTF8(plaintext), nonce, contentKey);

  const ephemeral = nacl.box.keyPair();

  const targets: GroupRecipient[] = [
    { userId: myUserId, publicKey: me.publicKey },
    ...recipients.filter((recipient) => recipient.userId !== myUserId),
  ];

  const wrappedKeys: GroupEnvelope['wrappedKeys'] = [];

  for (const target of targets) {
    const recipientKey = decodeBase64(target.publicKey);

    if (recipientKey.length !== KEY_LENGTH) {
      continue;
    }

    const wrap = wrapContentKey(contentKey, recipientKey, me.secretKey, ephemeral.secretKey);
    wrappedKeys.push({ userId: target.userId, key: wrap.key, nonce: wrap.nonce });
  }

  return {
    scheme: E2EE_SCHEME,
    ciphertext: encodeBase64(ciphertext),
    nonce: encodeBase64(nonce),
    senderKey: encodeBase64(ephemeral.publicKey),
    wrappedKeys,
  };
};

/** Opens a group envelope using the wrap addressed to this user. */
export function decryptGroupMessage(
  envelope: Pick<GroupEnvelope, 'ciphertext' | 'nonce' | 'senderKey'> & {
    wrappedKeys?: { userId: string; key: string; nonce: string }[];
  },
  me: ChatKeyPair,
  senderPublicKey: string | null,
  isMine: boolean,
  myUserId: string
): string | null {
  try {
    const mine = (envelope.wrappedKeys ?? []).find((wrap) => wrap.userId === myUserId);
    if (!mine) return null;

    // Their messages unwrap with the author's identity key; my own with mine.
    const counterKey = isMine ? me.publicKey : senderPublicKey;
    if (!counterKey) return null;

    const staticShared = nacl.box.before(decodeBase64(counterKey), me.secretKey);
    const ephemeralShared = nacl.box.before(decodeBase64(envelope.senderKey), me.secretKey);
    const contentKey = nacl.secretbox.open(
      decodeBase64(mine.key),
      decodeBase64(mine.nonce),
      digestKey(staticShared, ephemeralShared)
    );

    if (!contentKey) return null;

    const opened = nacl.secretbox.open(
      decodeBase64(envelope.ciphertext),
      decodeBase64(envelope.nonce),
      contentKey
    );

    return opened ? encodeUTF8(opened) : null;
  } catch {
    return null;
  }
}