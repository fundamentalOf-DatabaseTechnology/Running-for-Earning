import { router } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Platform } from 'react-native';

import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { getNotifications } from '@/lib/notifications';
import {
  configureNotificationHandler,
  registerForPushNotifications,
  unregisterPushNotifications,
} from '@/lib/pushNotifications';
import {
  connectNotificationSocket,
  disconnectNotificationSocket,
  type RealtimeNotification,
} from '@/lib/socket';
import {
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type AppNotification,
} from '@/services/api';

type NotificationContextValue = {
  notifications: AppNotification[];
  unreadCount: number;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  markAsRead: (id: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
};

const NotificationContext = createContext<NotificationContextValue | undefined>(undefined);

/**
 * Owns the notification list for the signed-in user: initial fetch, live
 * Socket.io updates, foreground push refreshes, and the read actions.
 */
export function NotificationProvider({ children }: { children: ReactNode }) {
  const { user, token, isAuthenticated } = useAuth();
  const { t } = useI18n();

  const userId = user?._id ?? user?.id ?? '';

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Guards against a stale response landing after a logout / user switch.
  const activeUserRef = useRef('');

  const refresh = useCallback(async () => {
    if (!token || !userId) return;

    try {
      const inbox = await fetchNotifications(token);
      if (activeUserRef.current !== userId) return;
      setNotifications(inbox.notifications);
      setUnreadCount(inbox.unreadCount);
      setError(null);
    } catch (err) {
      if (activeUserRef.current !== userId) return;
      setError(err instanceof Error && err.message ? err.message : t('notifications.errorBody'));
    }
  }, [token, userId, t]);

  useEffect(() => {
    configureNotificationHandler();
  }, []);

  useEffect(() => {
    activeUserRef.current = userId;

    let active = true;

    (async () => {
      if (!isAuthenticated || !token || !userId) {
        disconnectNotificationSocket();
        if (!active) return;
        setNotifications([]);
        setUnreadCount(0);
        setIsLoading(false);
        return;
      }

      // Push registration is best-effort: web, simulators, Expo Go and a missing
      // EAS projectId all skip it without breaking the in-app notifications.
      registerForPushNotifications(token).catch(() => {});

      setIsLoading(true);

      try {
        const inbox = await fetchNotifications(token);
        if (!active) return;
        setNotifications(inbox.notifications);
        setUnreadCount(inbox.unreadCount);
        setError(null);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error && err.message ? err.message : t('notifications.errorBody'));
      } finally {
        if (active) setIsLoading(false);
      }

      if (!active) return;

      // Live updates: the new notification is prepended and counted as unread.
      connectNotificationSocket({ userId, token }, (incoming: RealtimeNotification) => {
        if (!active) return;

        setNotifications((current) =>
          current.some((item) => item.id === incoming.id) ? current : [incoming, ...current]
        );
        setUnreadCount((current) => current + 1);
      });
    })();

    return () => {
      active = false;
      disconnectNotificationSocket();
    };
  }, [isAuthenticated, token, userId, t]);

  // A push that arrives while the app is open also refreshes the list.
  useEffect(() => {
    if (!isAuthenticated || Platform.OS === 'web') return undefined;

    const Notifications = getNotifications();
    if (!Notifications) return undefined;

    const subscription = Notifications.addNotificationReceivedListener(() => {
      refresh().catch(() => {});
    });

    return () => subscription.remove();
  }, [isAuthenticated, refresh]);

  // Tapping a push opens the matching chat or the notification inbox.
  useEffect(() => {
    if (!isAuthenticated || Platform.OS === 'web') return undefined;

    const Notifications = getNotifications();
    if (!Notifications) return undefined;

    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as Record<string, unknown> | undefined;
      const chatId = typeof data?.chatId === 'string' ? data.chatId : null;

      if (chatId) {
        router.push(`/(app)/chats/${chatId}`);
      } else {
        router.push('/(app)/notifications');
      }
    });

    return () => subscription.remove();
  }, [isAuthenticated]);

  const markAsRead = useCallback(
    async (id: string) => {
      const target = notifications.find((item) => item.id === id);
      if (!target || target.readAt) return;

      // Optimistic: the badge should clear immediately.
      setNotifications((current) =>
        current.map((item) =>
          item.id === id ? { ...item, readAt: new Date().toISOString() } : item
        )
      );
      setUnreadCount((current) => Math.max(0, current - 1));

      try {
        await markNotificationRead(token, id);
      } catch {
        setNotifications((current) =>
          current.map((item) => (item.id === id ? { ...item, readAt: null } : item))
        );
        setUnreadCount((current) => current + 1);
      }
    },
    [notifications, token]
  );

  const markAllAsRead = useCallback(async () => {
    if (unreadCount === 0) return;

    const snapshot = notifications;
    const stamp = new Date().toISOString();

    setNotifications((current) =>
      current.map((item) => (item.readAt ? item : { ...item, readAt: stamp }))
    );
    setUnreadCount(0);

    try {
      await markAllNotificationsRead(token);
    } catch {
      setNotifications(snapshot);
      setUnreadCount(snapshot.filter((item) => !item.readAt).length);
    }
  }, [notifications, unreadCount, token]);

  const value = useMemo<NotificationContextValue>(
    () => ({
      notifications,
      unreadCount,
      isLoading,
      error,
      refresh,
      markAsRead,
      markAllAsRead,
    }),
    [notifications, unreadCount, isLoading, error, refresh, markAsRead, markAllAsRead]
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications(): NotificationContextValue {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotifications must be used inside a NotificationProvider');
  }
  return context;
}

/** Clears the stored push token; call before signing out. */
export async function releasePushToken(token: string | null | undefined): Promise<void> {
  await unregisterPushNotifications(token);
}
