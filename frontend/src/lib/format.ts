export function formatDuration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.round(totalSeconds % 60);

  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }

  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatPace(secondsPerKm: number): string {
  const minutes = Math.floor(secondsPerKm / 60);
  const seconds = Math.round(secondsPerKm % 60);
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatDistance(km: number): string {
  return km.toFixed(1);
}

export function formatRunDate(isoDate: string, language: string): string {  const date = isoDate.includes('T') ? new Date(isoDate) : new Date(`${isoDate}T00:00:00`);

  return date.toLocaleDateString(language === 'de' ? 'de-DE' : 'en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

export type TimeAgo = { key: 'now' | 'minutes' | 'hours' | 'days'; count: number };

/** Coarse "time ago" unit for the feed; the screen translates it. */
export function getTimeAgo(isoDate: string): TimeAgo {
  const seconds = Math.max(0, (Date.now() - new Date(isoDate).getTime()) / 1000);

  if (seconds < 60) return { key: 'now', count: 0 };
  if (seconds < 3600) return { key: 'minutes', count: Math.floor(seconds / 60) };
  if (seconds < 86400) return { key: 'hours', count: Math.floor(seconds / 3600) };
  return { key: 'days', count: Math.floor(seconds / 86400) };
}
