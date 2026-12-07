/** Display formatting helpers (pure). Locale defaults to en-US to match the mockup copy. */

const DEFAULT_LOCALE = 'en-US';

/** 1250 → "1,250" */
export function formatPoints(points: number, locale: string = DEFAULT_LOCALE): string {
  return points.toLocaleString(locale);
}

/** 250 → "+250", -600 → "−600" (true minus sign). */
export function formatSignedPoints(delta: number, locale: string = DEFAULT_LOCALE): string {
  const abs = Math.abs(delta).toLocaleString(locale);
  return delta >= 0 ? `+${abs}` : `−${abs}`;
}

/** ISO timestamp → "Dec 6, 2026" */
export function formatDate(iso: string, locale: string = DEFAULT_LOCALE): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric' }).format(d);
}

/** ISO timestamp → "Dec 6, 2026, 10:00 AM" */
export function formatDateTime(iso: string, locale: string = DEFAULT_LOCALE): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

/** 754 → "12:34" (mm:ss). */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/** 5.25 → "5.25 km", 5 → "5 km", 42.195 → "42.195 km" (up to 3 decimals, no trailing zeros). */
export function formatDistanceKm(km: number, locale: string = DEFAULT_LOCALE): string {
  return `${km.toLocaleString(locale, { minimumFractionDigits: 0, maximumFractionDigits: 3 })} km`;
}

/** 1800 → "30:00", 3930 → "1:05:30" (h:mm:ss from 1 hour). */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** 343 (seconds per km) → "5:43 /km"; ≥ 1 h → "1:02:05 /km". */
export function formatPace(secondsPerKm: number): string {
  return `${formatDuration(secondsPerKm)} /km`;
}

/** 25 → "25.00 km/h" (always 2 decimals). */
export function formatSpeedKmh(kmh: number, locale: string = DEFAULT_LOCALE): string {
  return `${kmh.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} km/h`;
}

/** Sprint 4 live-run timer: 0 → "0:00:00", 3930 → "1:05:30" (always h:mm:ss, whole seconds floored). */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const sec = String(s % 60).padStart(2, '0');
  return `${h}:${m}:${sec}`;
}

/**
 * Sprint 4 live distance: floored metres → km with exactly 2 decimals, never rounded up
 * (1239 → "1.23", 1999 → "1.99"). R9.5: the client never overstates distance.
 */
export function formatLiveKm(distanceM: number): string {
  const m = Math.max(0, Math.floor(Number.isFinite(distanceM) ? distanceM : 0));
  const tens = Math.floor(m / 10);
  return `${Math.floor(tens / 100)}.${String(tens % 100).padStart(2, '0')}`;
}

/** "Alex Rivera" → "A" (avatar initial, R3.7). */
export function getInitial(name: string | null | undefined): string {
  const ch = (name ?? '').trim().charAt(0);
  return ch ? ch.toUpperCase() : '?';
}
