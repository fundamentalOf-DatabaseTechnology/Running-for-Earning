const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');

/**
 * Socket.io layer for realtime notifications.
 *
 * One user can have several sockets (tabs, devices), so the registry maps a
 * userId to the set of its socket ids. `sendRealtimeNotification` emits to all
 * of them and reports whether anyone was reached — that boolean is what decides
 * whether the caller falls back to an FCM push.
 */
const userSockets = new Map();

let io = null;

const socketCount = (userId) => userSockets.get(String(userId))?.size ?? 0;

function isUserOnline(userId) {
  return socketCount(userId) > 0;
}

/** Registered sockets for one user (used by tests and diagnostics). */
function socketsForUser(userId) {
  return [...(userSockets.get(String(userId)) ?? [])];
}

function registerSocket(userId, socketId) {
  const key = String(userId);
  const sockets = userSockets.get(key) ?? new Set();
  sockets.add(socketId);
  userSockets.set(key, sockets);
}

function unregisterSocket(socketId) {
  for (const [userId, sockets] of userSockets.entries()) {
    if (!sockets.delete(socketId)) continue;
    if (sockets.size === 0) userSockets.delete(userId);
    return;
  }
}

/**
 * Resolves who owns a connection. A signed token wins; the bare `userId` handshake
 * is only honoured when no JWT secret is configured (local development).
 */
function resolveIdentity(payload = {}) {
  const secret = process.env.JWT_SECRET;
  const token = typeof payload.token === 'string' ? payload.token : '';

  if (secret && token) {
    try {
      const decoded = jwt.verify(token, secret);
      if (decoded?.id) return { userId: String(decoded.id) };
    } catch (err) {
      return { error: err.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token' };
    }
  }

  if (secret) {
    return { error: 'A valid auth token is required' };
  }

  if (payload.userId) {
    return { userId: String(payload.userId) };
  }

  return { error: 'authenticate with { userId, token }' };
}

function initSockets(httpServer) {
  io = new Server(httpServer, {
    cors: { origin: '*', methods: ['GET', 'POST'] }
  });

  io.on('connection', (socket) => {
    socket.on('authenticate', (payload) => {
      const { userId, error } = resolveIdentity(payload);

      if (!userId) {
        socket.emit('auth_error', { message: error });
        return;
      }

      // A socket belongs to exactly one user: drop any previous registration.
      unregisterSocket(socket.id);
      registerSocket(userId, socket.id);
      socket.data.userId = userId;
      socket.emit('authenticated', { userId });
    });

    socket.on('disconnect', () => {
      unregisterSocket(socket.id);
    });
  });

  return io;
}

/**
 * Emits `new_notification` to every socket of `userId`.
 * Returns true when at least one socket received it (so no push is needed).
 */
function sendRealtimeNotification(userId, notificationData) {
  if (!io || !notificationData) return false;

  const sockets = userSockets.get(String(userId));
  if (!sockets || sockets.size === 0) return false;

  for (const socketId of sockets) {
    io.to(socketId).emit('new_notification', notificationData);
  }

  return true;
}

module.exports = {
  initSockets,
  isUserOnline,
  socketsForUser,
  sendRealtimeNotification,
  // exported for tests / diagnostics
  userSockets
};
