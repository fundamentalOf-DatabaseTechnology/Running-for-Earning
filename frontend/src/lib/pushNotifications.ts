import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

import { getNotifications } from '@/lib/notifications';
import { registerDeviceToken } from '@/services/api';

/**
 * Push registration for the current device.
 *
 * The spec's token type is the Expo push token (`ExponentPushToken[...]`), which is
 * what `getExpoPushTokenAsync` returns. Push is not available in Expo Go on SDK 53+,
 * so this must run in a development build; on web it is skipped entirely.
 */

export type PushRegistration =
  | { status: 'registered'; token: string }
  | { status: 'denied' }
  | { status: 'unsupported'; reason: string }
  | { status: 'failed'; reason: string };

const projectId = (): string | undefined => {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId;
};

/** Foreground presentation: show the banner even while the app is open. */
export function configureNotificationHandler(): void {
  const Notifications = getNotifications();
  if (!Notifications) return;

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

function resolveProjectId(): string | null {
  const id = projectId();

  if (!id) {
    console.warn(
      'Push disabled: no EAS projectId. Add extra.eas.projectId to app.json (or run `eas init`).'
    );
    return null;
  }

  return id;
}

async function resolveToken(): Promise<PushRegistration> {
  if (Platform.OS === 'web') {
    return { status: 'unsupported', reason: 'web' };
  }

  if (!Device.isDevice) {
    return { status: 'unsupported', reason: 'simulator' };
  }

  const Notifications = getNotifications();
  if (!Notifications) {
    return { status: 'unsupported', reason: 'notifications-module' };
  }

  // Android 13+ shows the permission prompt once a channel exists, and Android
  // 8+ drops notifications whose `channelId` has no channel, so create it first.
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Default',
      importance: Notifications.AndroidImportance.HIGH,
      lightColor: '#4f7df9',
    });
  }

  const existing = await Notifications.getPermissionsAsync();
  let granted = existing.granted;

  if (!granted && existing.canAskAgain) {
    const requested = await Notifications.requestPermissionsAsync();
    granted = requested.granted;
  }

  if (!granted) {
    return { status: 'denied' };
  }

  const id = resolveProjectId();
  if (!id) {
    return { status: 'unsupported', reason: 'project-id' };
  }

  const { data } = await Notifications.getExpoPushTokenAsync({ projectId: id });
  return { status: 'registered', token: data };
}

/**
 * Asks for permission, obtains the Expo push token and stores it on the account.
 * Never throws: a missing permission, simulator, web or missing projectId just
 * skips push, and the in-app Socket.io notifications keep working.
 */
export async function registerForPushNotifications(
  token: string | null | undefined
): Promise<PushRegistration> {
  try {
    const result = await resolveToken();

    if (result.status !== 'registered') {
      if (result.status !== 'denied') {
        console.log(`Push not registered (${result.reason})`);
      }
      return result;
    }

    await registerDeviceToken(token, result.token);
    return result;
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown error';
    console.warn('Push registration failed:', reason);
    return { status: 'failed', reason };
  }
}

/** Clears the stored token (called on logout). */
export async function unregisterPushNotifications(
  token: string | null | undefined
): Promise<void> {
  try {
    await registerDeviceToken(token, null);
  } catch {
    // Nothing else to do: the next login re-registers.
  }
}
