import type * as NotificationsModule from 'expo-notifications';

/**
 * Lazily resolves `expo-notifications`.
 *
 * Importing the package evaluates every submodule, including
 * `getExpoPushTokenAsync.js`, which imports `expo-application` — and that calls
 * `requireNativeModule('ExpoApplication')`, throwing when the running binary
 * does not carry the module (Expo Go on Android since SDK 53, or an app build
 * older than the dependency). A static import therefore takes the whole route
 * tree down before any screen renders: expo-router logs "Route … is missing the
 * required default export" for every route, then `Cannot read property
 * 'ErrorBoundary' of undefined`.
 *
 * Push is best-effort anyway (it already reports `unsupported`/`failed` instead
 * of throwing), so resolve the package on first use and treat a failed load as
 * "notifications unavailable".
 */
let loaded: typeof NotificationsModule | null | undefined;

export function getNotifications(): typeof NotificationsModule | null {
  if (loaded !== undefined) return loaded;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- must stay lazy, see above
    loaded = require('expo-notifications') as typeof NotificationsModule;
  } catch (err) {
    console.warn(
      'expo-notifications is not available in this build:',
      err instanceof Error ? err.message : err
    );
    loaded = null;
  }

  return loaded;
}
