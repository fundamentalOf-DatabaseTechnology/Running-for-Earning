/**
 * Sprint 4 E9 / R9.14: Android hardware back button via `@capacitor/app@9` (user-approved 2026-12-07).
 *
 * Verified against node_modules/@capacitor/app (9.0.2): `App.addListener('backButton', (e: { canGoBack: boolean })
 * => void): Promise<PluginListenerHandle>` (handle.remove()), `App.minimizeApp()` (Android only), `App.exitApp()`.
 * Once the plugin is installed its native OnBackPressedCallback is always enabled: with NO JS listener it only does
 * `webView.goBack()` when possible and otherwise NOTHING (the app could never be left with back). With a listener,
 * the native side does nothing itself, so every case is handled explicitly here:
 *   1. the top registered handler (the live run screen while it is open) — `pushBackHandler`;
 *   2. otherwise the topmost open dialog (`[role="dialog"][aria-modal="true"]`) gets a synthetic Escape, the same
 *      path as its X/Escape (a locked dialog, e.g. while submitting, ignores it and back does nothing);
 *   3. otherwise `App.minimizeApp()` — the Android 12+ convention for back on a root activity: the task goes to the
 *      background and session/state survive (exitApp would kill the process and lose in-memory state).
 * The plugin is imported DYNAMICALLY (stays out of the entry chunk) and only on the native platform.
 * Test seam: `setBackButtonSource()` (same pattern as `setGeoSource`), and `handleBackButton()` can be called directly.
 */
import { getAppPlatform } from './platform';

export interface BackButtonEvent {
  canGoBack: boolean;
}

export interface BackButtonSource {
  /** True only inside the native (Android) shell. */
  isNative(): boolean;
  /** Registers the native listener; resolves to its remover. */
  addListener(cb: (e: BackButtonEvent) => void): Promise<() => Promise<void>>;
  /** Fallback when nothing on screen consumes back. */
  minimize(): Promise<void>;
}

const loadApp = () => import('@capacitor/app').then((m) => m.App);

export const capacitorBackButtonSource: BackButtonSource = {
  isNative() {
    if (typeof window === 'undefined') return false;
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    try {
      return cap?.isNativePlatform?.() === true || getAppPlatform() === 'android';
    } catch {
      return false;
    }
  },
  async addListener(cb) {
    const App = await loadApp();
    const handle = await App.addListener('backButton', (e) => cb({ canGoBack: !!e?.canGoBack }));
    return () => handle.remove();
  },
  async minimize() {
    const App = await loadApp();
    await App.minimizeApp();
  },
};

let source: BackButtonSource = capacitorBackButtonSource;
export function getBackButtonSource(): BackButtonSource {
  return source;
}
/** Test seam. Pass null to restore the Capacitor source. */
export function setBackButtonSource(next: BackButtonSource | null): void {
  source = next ?? capacitorBackButtonSource;
}

/** A handler returns true when it consumed the back press. Last pushed = first asked. */
type BackHandler = () => boolean;
const handlers: BackHandler[] = [];

/** Registers a screen-level handler (e.g. the live run). Returns the unregister function (idempotent). */
export function pushBackHandler(handler: BackHandler): () => void {
  handlers.push(handler);
  return () => {
    const i = handlers.lastIndexOf(handler);
    if (i >= 0) handlers.splice(i, 1);
  };
}

export type BackOutcome = 'handler' | 'dialog' | 'minimize';

/** Closes the topmost aria-modal dialog through its own Escape handling. Returns false when none is open. */
function escapeTopDialog(): boolean {
  if (typeof document === 'undefined') return false;
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
  const top = dialogs[dialogs.length - 1];
  if (!top) return false;
  top.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  return true;
}

/** The whole back-button policy. Exported so tests can drive it without a native event. */
export function handleBackButton(): BackOutcome {
  for (let i = handlers.length - 1; i >= 0; i--) {
    if (handlers[i]()) return 'handler';
  }
  if (escapeTopDialog()) return 'dialog';
  void source.minimize().catch(() => undefined);
  return 'minimize';
}

/**
 * Installs the native listener (native only; a no-op on the web, where browser back = popstate). Returns a cleanup
 * that is safe to call before the async registration finishes, so a StrictMode mount → unmount → mount leaves
 * exactly one listener.
 */
export function installBackButton(): () => void {
  const src = source;
  if (!src.isNative()) return () => undefined;
  let disposed = false;
  let remove: (() => Promise<void>) | null = null;
  src
    .addListener(() => {
      if (!disposed) handleBackButton();
    })
    .then((r) => {
      if (disposed) void r().catch(() => undefined);
      else remove = r;
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    if (remove) void remove().catch(() => undefined);
    remove = null;
  };
}
