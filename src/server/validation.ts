/**
 * Shared validation for KAN-5 (US-02 onboarding) payloads.
 *
 * Mirrors the BA spec: the ONLY MVP validation is that mandatory fields are
 * non-empty and Date of Birth is a valid past date (AC-6/AC-7/EC-3). No
 * min-age, range, or unit rules apply. The permissions step is not gated in
 * the API at all — permission denial / "Not now" is non-blocking (AC-9/EC-4).
 */

export function asTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  return value.trim();
}

/** Optional numeric field: missing/empty -> null; must be finite if present. */
export function asOptionalNumeric(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    return undefined; // signals "invalid"
  }
  return parsed;
}

function startOfUtcDay(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** True when `value` is a non-empty, parseable date strictly before today (UTC day granularity). */
export function isValidPastDate(value: string): boolean {
  if (value.trim() === '') {
    return false;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  return startOfUtcDay(parsed) < startOfUtcDay(new Date());
}

/** Format a pg DATE (returned as a local-midnight Date) as YYYY-MM-DD. */
export function formatDateOnly(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
