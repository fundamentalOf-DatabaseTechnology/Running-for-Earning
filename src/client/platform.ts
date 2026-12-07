import type { AppPlatform } from './components/types';

/**
 * 'android' inside the Capacitor Android shell, 'web' everywhere else. Reads the `window.Capacitor` global
 * that the native bridge injects before the app's JS runs, so this module adds no dependency to the entry
 * chunk (importing `@capacitor/core` here would pull it into every page).
 */
export function getAppPlatform(): AppPlatform {
  if (typeof window === 'undefined') return 'web';
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  try {
    return cap?.getPlatform?.() === 'android' ? 'android' : 'web';
  } catch {
    return 'web';
  }
}
