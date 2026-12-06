import { Button } from '../shared/Button';
import { formatDate, formatPoints } from '../shared/format';
import type { ExpiringSoon } from '../types';

export interface ExpiringSoonBannerProps {
  /** `expiring_soon` from GET /profile: unspent points only (FIFO, R3.5). `null` hides the banner. */
  expiring_soon: ExpiringSoon | null;
  onUsePoints?: () => void;
}

/** FR-3.4 30-day expiry warning. Renders nothing when `expiring_soon` is null or its total is 0. */
export function ExpiringSoonBanner({ expiring_soon, onUsePoints }: ExpiringSoonBannerProps) {
  if (!expiring_soon || expiring_soon.total <= 0) return null;
  return (
    <section
      role="status"
      aria-label="Points expiring soon"
      className="flex flex-col justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:flex-row sm:items-center sm:p-5"
    >
      <div className="flex items-start gap-3.5 sm:items-center">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700" aria-hidden="true">
          <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>
        <div>
          <h3 className="text-sm font-bold text-amber-950">Points expiring soon</h3>
          <p className="mt-0.5 text-xs text-amber-800 sm:text-sm">
            <strong className="font-mono">{formatPoints(expiring_soon.total)} PTS</strong> will expire within 30 days (the first on{' '}
            <strong>{formatDate(expiring_soon.earliest_expires_at)}</strong>). Redeem them before they expire.
          </p>
        </div>
      </div>
      {onUsePoints ? (
        <Button variant="warning" size="sm" onClick={onUsePoints} className="shrink-0 self-start sm:self-center">
          Use Points Now
        </Button>
      ) : null}
    </section>
  );
}
