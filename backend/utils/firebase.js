const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

let app = null;
let warned = false;

/** True when a service-account file is configured. */
function isFirebaseConfigured() {
  return Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_PATH);
}

/**
 * Lazily initialises the Admin SDK. Returns null when the key file is missing,
 * so the API keeps working without push notifications.
 */
function getFirebaseApp() {
  if (app) return app;

  if (!isFirebaseConfigured()) {
    if (!warned) {
      console.warn(
        'FCM disabled: set FIREBASE_SERVICE_ACCOUNT_PATH to a service account JSON to enable push notifications'
      );
      warned = true;
    }
    return null;
  }

  const keyPath = path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH);

  if (!fs.existsSync(keyPath)) {
    if (!warned) {
      console.warn(`FCM disabled: service account file not found at ${keyPath}`);
      warned = true;
    }
    return null;
  }

  const serviceAccount = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
  app = admin.initializeApp(
    {
      credential: admin.credential.cert(serviceAccount),
      projectId: serviceAccount.project_id
    },
    'running-for-earning'
  );

  return app;
}

/** FCM only accepts string values in `data`. */
const toDataStrings = (data) => {
  if (!data || typeof data !== 'object') return undefined;

  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    out[key] = String(value);
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

// `getExpoPushTokenAsync()` produces these; they must go through Expo's push
// service, which relays to FCM/APNs. Native FCM tokens go straight to Firebase.
const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const EXPO_TOKEN_PATTERN = /^(Exponent|Expo)PushToken\[.+\]$/;

const isExpoPushToken = (deviceToken) => EXPO_TOKEN_PATTERN.test(deviceToken ?? '');

/** Sends through Expo's push API (no service account required). */
async function sendExpoPush(deviceToken, title, body, data) {
  const res = await fetch(EXPO_PUSH_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      to: deviceToken,
      title,
      body,
      data: toDataStrings(data),
      sound: 'default',
      // Android 8+ drops notifications without a matching channel; the app
      // creates `default` on startup, and priority wakes the device.
      channelId: 'default',
      priority: 'high'
    })
  });

  const payload = await res.json().catch(() => null);
  const ticket = Array.isArray(payload?.data) ? payload.data[0] : payload?.data;

  if (res.ok && ticket?.status === 'ok') {
    return { sent: true, provider: 'expo', messageId: ticket.id };
  }

  return {
    sent: false,
    provider: 'expo',
    reason: ticket?.details?.error ?? ticket?.message ?? payload?.errors?.[0]?.message ?? `http-${res.status}`
  };
}

/**
 * Sends one push notification to a device token.
 * Never throws: returns `{ sent, reason }` so callers can log and move on.
 */
async function sendPushNotification(deviceToken, title, body, data) {
  if (!deviceToken) {
    return { sent: false, reason: 'no-device-token' };
  }

  try {
    if (isExpoPushToken(deviceToken)) {
      return await sendExpoPush(deviceToken, title, body, data);
    }

    const firebaseApp = getFirebaseApp();

    if (!firebaseApp) {
      return { sent: false, reason: 'not-configured' };
    }

    const messageId = await admin.messaging(firebaseApp).send({
      token: deviceToken,
      notification: { title, body },
      data: toDataStrings(data),
      android: { priority: 'high' },
      apns: { payload: { aps: { sound: 'default' } } }
    });

    return { sent: true, provider: 'fcm', messageId };
  } catch (err) {
    // Unknown/expired tokens are expected: the client will re-register.
    console.error('Push send error:', err.code || err.message);
    return { sent: false, reason: err.code || err.message };
  }
}

module.exports = { isFirebaseConfigured, getFirebaseApp, sendPushNotification };
