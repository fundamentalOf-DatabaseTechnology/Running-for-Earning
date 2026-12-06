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

/** "Alex Rivera" → "A" (avatar initial, R3.7). */
export function getInitial(name: string | null | undefined): string {
  const ch = (name ?? '').trim().charAt(0);
  return ch ? ch.toUpperCase() : '?';
}
