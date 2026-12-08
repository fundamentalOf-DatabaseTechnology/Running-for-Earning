/**
 * Sprint 4 E9 geolocation seam (D9.3). The default source wraps `@capacitor/geolocation@9.0.0`, which is
 * imported DYNAMICALLY so neither the plugin nor its web fallback lands in the entry chunk and the module can
 * be imported in jsdom tests without a device. Tests replace the source with `setGeoSource()`.
 *
 * Verified against the installed 9.0.0 sources (node_modules/@capacitor/geolocation):
 *  - `watchPosition(options, (position | null, err?) => void): Promise<CallbackID>` (CallbackID = string),
 *    `clearWatch({ id })`, `checkPermissions()` / `requestPermissions({ permissions: ['location','coarseLocation'] })`
 *    → `{ location, coarseLocation }` (PermissionState: 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale').
 *  - PositionOptions: enableHighAccuracy, timeout, maximumAge, minimumUpdateInterval (Android, default 5000 ms),
 *    interval (Android; defaults to `timeout` when omitted), enableLocationFallback.
 *  - Web: `requestPermissions()` throws "Not implemented on web."; `checkPermissions()` uses the Permissions API
 *    and throws "Permissions API not available in this browser" without it; watch errors are the browser's
 *    GeolocationPositionError (code 1 PERMISSION_DENIED, 2 POSITION_UNAVAILABLE, 3 TIMEOUT).
 *  - Because of the above, the WEB path of `capacitorGeoSource` uses `navigator.permissions` and
 *    `navigator.geolocation.watchPosition` directly; only native (Android) goes through the plugin.
 *  - Android: errors carry `code` 'OS-PLUG-GLOC-00NN' (GeolocationErrors.kt). `checkPermissions` and
 *    `requestPermissions` reject with 0007 when Location services are off.
 */
import type { AppPlatform } from './components/types';
import type { GeoFix } from './liveRunTrack';
import { getAppPlatform } from './platform';

export type GeoPermission = 'granted' | 'approximate' | 'prompt' | 'denied';
export type GeoErrorKind = 'denied' | 'location-off' | 'timeout' | 'unavailable' | 'unsupported';
export interface GeoError {
  kind: GeoErrorKind;
  message: string;
  /** Raw plugin/browser code, for logs and QA notes. */
  code?: string | number;
}

export interface GeoSource {
  platform(): AppPlatform;
  /** Web: secure context + navigator.geolocation (R9.18). Native: always true. */
  supported(): boolean;
  /** Rejects with a GeoError (e.g. location-off on Android). */
  check(): Promise<GeoPermission>;
  /** Native only (web has no request API: the browser prompts on the first watch). Rejects with a GeoError. */
  request(): Promise<GeoPermission>;
  /** Starts a high-accuracy watch. Resolves to an idempotent stop function. Rejects with a GeoError. */
  watch(onFix: (f: GeoFix) => void, onError: (e: GeoError) => void): Promise<() => Promise<void>>;
}

/** Android OS-PLUG-GLOC-00NN codes (GeolocationErrors.kt, 9.0.0) → kind. */
const ANDROID_CODES: Record<string, GeoErrorKind> = {
  'OS-PLUG-GLOC-0002': 'unavailable', // POSITION_UNAVAILABLE "There was en error trying to obtain the location."
  'OS-PLUG-GLOC-0003': 'denied', // LOCATION_PERMISSIONS_DENIED
  'OS-PLUG-GLOC-0007': 'location-off', // LOCATION_DISABLED "Location services are not enabled."
  'OS-PLUG-GLOC-0009': 'location-off', // LOCATION_ENABLE_REQUEST_DENIED (user declined the "turn on location" dialog)
  'OS-PLUG-GLOC-0010': 'timeout', // GET_LOCATION_TIMEOUT
  'OS-PLUG-GLOC-0014': 'unavailable', // GOOGLE_SERVICES_RESOLVABLE
  'OS-PLUG-GLOC-0015': 'unavailable', // GOOGLE_SERVICES_ERROR
  'OS-PLUG-GLOC-0016': 'location-off', // LOCATION_SETTINGS_ERROR
  'OS-PLUG-GLOC-0017': 'location-off', // NETWORK_LOCATION_DISABLED_ERROR (Network and Location both off)
  'OS-PLUG-GLOC-0018': 'unsupported', // LOCATION_MANIFEST_PERMISSIONS_MISSING
};

/** Normalises anything the plugin or the browser throws / reports into a GeoError. Exported for tests. */
export function toGeoError(err: unknown): GeoError {
  const e = (err ?? {}) as { code?: unknown; message?: unknown };
  const message = typeof e.message === 'string' ? e.message : String(err ?? 'Location error');
  if (typeof e.code === 'string' && ANDROID_CODES[e.code]) return { kind: ANDROID_CODES[e.code], message, code: e.code };
  if (typeof e.code === 'number') {
    // Browser GeolocationPositionError.
    if (e.code === 1) return { kind: 'denied', message, code: 1 };
    if (e.code === 2) return { kind: 'location-off', message, code: 2 };
    if (e.code === 3) return { kind: 'timeout', message, code: 3 };
  }
  if (/not enabled|turned off|disabled/i.test(message)) return { kind: 'location-off', message, code: e.code as string | undefined };
  if (/denied/i.test(message)) return { kind: 'denied', message, code: e.code as string | undefined };
  return { kind: 'unavailable', message, code: e.code as string | number | undefined };
}

type PermState = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';

/** R9.17: location granted → granted; only coarse granted → approximate; prompt* → prompt; else denied. */
export function mapPermissionStatus(s: { location: PermState; coarseLocation: PermState }): GeoPermission {
  if (s.location === 'granted') return 'granted';
  if (s.coarseLocation === 'granted') return 'approximate';
  if (s.location === 'prompt' || s.location === 'prompt-with-rationale') return 'prompt';
  return 'denied';
}

/** Watch options (names verified against PositionOptions in 9.0.0). Android: 1 s updates instead of the 5 s default. */
export const WATCH_OPTIONS = {
  enableHighAccuracy: true,
  timeout: 10_000,
  maximumAge: 0,
  interval: 1_000,
  minimumUpdateInterval: 1_000,
} as const;

type GeoPlugin = typeof import('@capacitor/geolocation').Geolocation;

/**
 * Loads the plugin WRAPPED in a plain object. Never resolve a promise with the plugin itself: Capacitor plugins are
 * Proxies that return a method wrapper for any property, so promise resolution sees a `then` and calls
 * `Geolocation.then(resolve, reject)` — which rejects with "'Geolocation.then()' is not implemented on web" (or the
 * native equivalent) and never settles the outer promise, hanging the caller forever.
 */
const loadPlugin = async (): Promise<{ plugin: GeoPlugin }> => {
  const m = await import('@capacitor/geolocation');
  return { plugin: m.Geolocation };
};

const isNative = () => getAppPlatform() !== 'web';

/** Web: Permissions API state → GeoPermission. Unknown / unavailable → 'prompt' (the browser asks on the first watch). */
async function checkWebPermission(): Promise<GeoPermission> {
  try {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return 'prompt';
    const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
    if (status.state === 'granted') return 'granted';
    if (status.state === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

/** Web: browser watchPosition (callback API). Resolves to an idempotent stop function. */
function watchWeb(onFix: (f: GeoFix) => void, onError: (e: GeoError) => void): Promise<() => Promise<void>> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.reject<() => Promise<void>>({ kind: 'unsupported', message: 'Geolocation is not available in this browser.' } satisfies GeoError);
  }
  const id = navigator.geolocation.watchPosition(
    (pos) => onFix({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy, timestamp: pos.timestamp }),
    (err) => onError(toGeoError(err)),
    { enableHighAccuracy: WATCH_OPTIONS.enableHighAccuracy, timeout: WATCH_OPTIONS.timeout, maximumAge: WATCH_OPTIONS.maximumAge },
  );
  let stopped = false;
  return Promise.resolve(async () => {
    if (stopped) return;
    stopped = true;
    navigator.geolocation.clearWatch(id);
  });
}

export const capacitorGeoSource: GeoSource = {
  platform: getAppPlatform,
  supported() {
    if (isNative()) return true;
    return typeof window !== 'undefined' && window.isSecureContext === true && typeof navigator !== 'undefined' && !!navigator.geolocation;
  },
  async check() {
    if (!isNative()) return checkWebPermission();
    try {
      const { plugin } = await loadPlugin();
      return mapPermissionStatus(await plugin.checkPermissions());
    } catch (err) {
      throw toGeoError(err);
    }
  },
  async request() {
    // Web has no request API: the browser prompts on the first watch.
    if (!isNative()) return checkWebPermission();
    try {
      const { plugin } = await loadPlugin();
      return mapPermissionStatus(await plugin.requestPermissions({ permissions: ['location', 'coarseLocation'] }));
    } catch (err) {
      throw toGeoError(err);
    }
  },
  async watch(onFix, onError) {
    if (!isNative()) return watchWeb(onFix, onError);
    let id: string;
    let g: GeoPlugin;
    try {
      g = (await loadPlugin()).plugin;
      id = await g.watchPosition({ ...WATCH_OPTIONS }, (pos, err) => {
        if (err || !pos) {
          onError(toGeoError(err));
          return;
        }
        onFix({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy, timestamp: pos.timestamp });
      });
    } catch (err) {
      throw toGeoError(err);
    }
    let stopped = false;
    return async () => {
      if (stopped) return;
      stopped = true;
      try {
        await g.clearWatch({ id });
      } catch {
        /* already cleared / watch id not found (OS-PLUG-GLOC-0012) */
      }
    };
  },
};

let current: GeoSource = capacitorGeoSource;
export function getGeoSource(): GeoSource {
  return current;
}
/** Test seam (same pattern as `setObjectStorage`). Pass null to restore the Capacitor source. */
export function setGeoSource(source: GeoSource | null): void {
  current = source ?? capacitorGeoSource;
}
