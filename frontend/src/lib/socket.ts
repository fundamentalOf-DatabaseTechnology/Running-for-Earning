import { io, type Socket } from 'socket.io-client';

import { API_BASE_URL } from '@/services/api';

/** Payload of the backend's `new_notification` event. */
export type RealtimeNotification = {
  id: string;
  type: 'comment' | 'badge' | 'redemption' | 'message' | 'system';
  title: string;
  body: string;
  data: Record<string, string>;
  readAt: string | null;
  createdAt: string | null;
};

export type NotificationListener = (notification: RealtimeNotification) => void;

type AuthenticateOptions = {
  userId: string;
  token: string;
};

let socket: Socket | null = null;

/**
 * Shared Socket.io connection. The backend verifies the JWT and answers
 * `authenticated` (or `auth_error`), then emits `new_notification` for anything
 * addressed to this user. Reconnection is automatic; every (re)connect re-sends
 * `authenticate` because authentication is per socket instance.
 */
export function connectNotificationSocket(
  { userId, token }: AuthenticateOptions,
  onNotification: NotificationListener
): Socket {
  if (!token || !userId) {
    throw new Error('connectNotificationSocket needs a user and a token');
  }

  if (socket) {
    socket.disconnect();
    socket = null;
  }

  socket = io(API_BASE_URL, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
  });

  socket.on('connect', () => {
    socket?.emit('authenticate', { userId, token });
  });

  socket.on('auth_error', (payload: { message?: string }) => {
    console.warn('Notification socket rejected:', payload?.message ?? 'unknown reason');
  });

  socket.on('new_notification', (notification: RealtimeNotification) => {
    if (notification?.id) onNotification(notification);
  });

  return socket;
}

export function disconnectNotificationSocket(): void {
  if (!socket) return;
  socket.removeAllListeners();
  socket.disconnect();
  socket = null;
}

export function isNotificationSocketConnected(): boolean {
  return Boolean(socket?.connected);
}
