const Notification = require('../models/Notification');
const User = require('../models/User');
const { isUserOnline, sendRealtimeNotification } = require('../socket');
const { sendPushNotification } = require('./firebase');

const toPayload = (notification) => ({
  id: String(notification._id),
  type: notification.type,
  title: notification.title,
  body: notification.body,
  data: Object.fromEntries(notification.data ?? []),
  readAt: notification.readAt ?? null,
  createdAt: notification.createdAt ?? null
});

/**
 * Persists a notification, then delivers it over Socket.io when the user has a
 * live connection, or over FCM when they do not (never both, so nobody sees the
 * same alert twice).
 *
 * Never throws: notification delivery must not fail the action that triggered
 * it. Returns `{ notification, delivered }` with `delivered` one of
 * `socket` | `push` | `stored` (saved but undeliverable) | `failed`.
 */
async function sendNotification({ recipientId, type = 'system', title, body, data }) {
  try {
    const notification = await Notification.create({
      recipientId,
      type,
      title,
      body,
      data: data ?? {}
    });

    const payload = toPayload(notification);

    if (isUserOnline(recipientId)) {
      sendRealtimeNotification(recipientId, payload);
      return { notification: payload, delivered: 'socket' };
    }

    const user = await User.findById(recipientId).select('deviceToken');
    const push = await sendPushNotification(user?.deviceToken, title, body, payload.data);

    // Expo/FCM report dead tokens this way; clear it so later sends do not keep
    // failing until the app registers a fresh one.
    if (
      !push.sent &&
      user?.deviceToken &&
      ['DeviceNotRegistered', 'InvalidRegistration', 'UNREGISTERED'].includes(push.reason)
    ) {
      await User.updateOne(
        { _id: recipientId, deviceToken: user.deviceToken },
        { $set: { deviceToken: null } }
      ).catch(() => {});
    }

    return {
      notification: payload,
      delivered: push.sent ? 'push' : 'stored',
      pushReason: push.sent ? undefined : push.reason
    };
  } catch (err) {
    console.error('Send notification error:', err);
    return { notification: null, delivered: 'failed', error: err.message };
  }
}

module.exports = { sendNotification, toPayload };
