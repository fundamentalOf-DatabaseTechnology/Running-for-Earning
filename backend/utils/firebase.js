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

/**
 * Sends one push notification to a device token.
 * Never throws: returns `{ sent, reason }` so callers can log and move on.
 */
async function sendPushNotification(deviceToken, title, body, data) {
  if (!deviceToken) {
    return { sent: false, reason: 'no-device-token' };
  }

  try {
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

    return { sent: true, messageId };
  } catch (err) {
    // Unknown/expired tokens are expected: the client will re-register.
    console.error('FCM send error:', err.code || err.message);
    return { sent: false, reason: err.code || err.message };
  }
}

module.exports = { isFirebaseConfigured, getFirebaseApp, sendPushNotification };
