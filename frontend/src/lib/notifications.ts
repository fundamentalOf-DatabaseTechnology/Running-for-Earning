import { requireOptionalNativeModule } from 'expo';
import type * as NotificationsModule from 'expo-notifications';

/**
 * Lazily resolves `expo-notifications`.
 *
 * Importing the package evaluates every submodule, and several of them call
 * `requireNativeModule(...)` at module scope (e.g. `getExpoPushTokenAsync.js`
 * pulls in `expo-application`, which requires `ExpoApplication`). In a binary
 * that does not carry those modules (Expo Go on Android since SDK 53, or an app
 * build older than the dependency) the module factory throws.
 *
 * That throw cannot be caught with `try/catch` around `require`: Metro's
 * `guardedLoadModule` intercepts it and hands it to `ErrorUtils.reportFatalError`
 * instead of rethrowing, so the caller only sees `undefined`. Probing the
 * required native modules first keeps the failing require (and its error report)
 * from ever happening.
 *
 * Push is best-effort anyway (it already reports `unsupported`/`failed` instead
 * of throwing), so treat a missing module as "notifications unavailable".
 */
const REQUIRED_NATIVE_MODULES = [
  'ExpoApplication',
  'ExpoBackgroundNotificationTasksModule',
  'ExpoBadgeModule',
  'ExpoNotificationCategoriesModule',
  'ExpoNotificationChannelGroupManager',
  'ExpoNotificationChannelManager',
  'ExpoNotificationPermissionsModule',
  'ExpoNotificationPresenter',
  'ExpoNotificationScheduler',
  'ExpoNotificationsEmitter',
  'ExpoNotificationsHandlerModule',
  'ExpoPushTokenManager',
  'NotificationsServerRegistrationModule',
];

let loaded: typeof NotificationsModule | null | undefined;

export function getNotifications(): typeof NotificationsModule | null {
  if (loaded !== undefined) return loaded;

  const missing = REQUIRED_NATIVE_MODULES.find(
    (name) => requireOptionalNativeModule(name) == null
  );

  if (missing) {
    console.log(`Push notifications unavailable: native module '${missing}' is missing`);
    loaded = null;
    return loaded;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- must stay lazy, see above
    const module = require('expo-notifications') as typeof NotificationsModule | undefined;
    loaded = module ?? null;
  } catch (err) {
    console.warn(
      'expo-notifications is not available in this build:',
      err instanceof Error ? err.message : err
    );
    loaded = null;
  }

  return loaded;
}
