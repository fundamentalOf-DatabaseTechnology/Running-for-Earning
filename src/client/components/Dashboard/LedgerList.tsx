import { LEDGER_REASON_LABELS } from '../constants';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { MapIcon } from '../shared/MapIcon';
import { cx } from '../shared/cx';
import { formatDate, formatDateTime, formatSignedPoints } from '../shared/format';
import type { LedgerItem, LoadStatus } from '../types';

export interface LedgerListProps {
  /** `ledger.items` from GET /profile: the COMPLETE history, newest first. No pagination (Q-4/D6). */
  items: LedgerItem[] | null;
  status: LoadStatus;
  onRetry?: () => void;
  /**
   * Sprint 5 E12 (R12.11): when given, rows whose `item.run` is set become one full-row button that opens that run
   * (`RunDetailContainer`). Omit it and the list renders exactly as in Sprints 1–4.
   */
  onOpenRun?: (runId: number) => void;
}

/** FR-3.3 points history: one scrollable list, +/− styling, label, timestamp. No "Load more". */
export function LedgerList({ items, status, onRetry, onOpenRun }: LedgerListProps) {
  return (
    <section aria-labelledby="ledger-heading" className="overflow-hidden rounded-3xl border border-slate-200/90 bg-white shadow-sm">
      <div className="flex items-baseline justify-between gap-3 border-b border-slate-100 p-5 sm:p-6">
        <div>
          <h2 id="ledger-heading" className="text-lg font-extrabold text-slate-900">
            Points history
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">Every point you earned or spent, newest first.</p>
        </div>
        {status === 'ready' && items && items.length > 0 ? (
          <span className="shrink-0 font-mono text-xs font-semibold text-slate-500">
            {items.length} {items.length === 1 ? 'entry' : 'entries'}
          </span>
        ) : null}
      </div>

      {status === 'loading' ? (
        <ul aria-busy="true" aria-label="Loading points history" className="divide-y divide-slate-100">
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="flex items-center gap-4 px-5 py-4 sm:px-6">
              <span className="h-9 w-9 animate-pulse rounded-xl bg-slate-100" />
              <span className="flex-1 space-y-2">
                <span className="block h-3 w-1/3 animate-pulse rounded bg-slate-100" />
                <span className="block h-3 w-1/4 animate-pulse rounded bg-slate-100" />
              </span>
              <span className="h-4 w-16 animate-pulse rounded bg-slate-100" />
            </li>
          ))}
        </ul>
      ) : null}

      {status === 'error' ? (
        <div className="p-5 sm:p-6">
          <Alert
            tone="error"
            title="We couldn't load your points history."
            action={
              onRetry ? (
                <Button variant="secondary" size="sm" onClick={onRetry}>
                  Try again
                </Button>
              ) : undefined
            }
          >
            Your points are safe. Please try again.
          </Alert>
        </div>
      ) : null}

      {status === 'ready' && (!items || items.length === 0) ? (
        <EmptyState title="No points activity yet" description="Finish onboarding to claim your welcome bonus. Earnings and redemptions will appear here." />
      ) : null}

      {status === 'ready' && items && items.length > 0 ? (
        <ul
          tabIndex={0}
          aria-label="Points history entries"
          className="max-h-[36rem] divide-y divide-slate-100 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"
        >
          {items.map((tx) => {
            const earned = tx.delta > 0;
            const label = tx.label || LEDGER_REASON_LABELS[tx.reason];
            const run = onOpenRun ? tx.run ?? null : null;
            if (run && onOpenRun) {
              return (
                <li key={tx.id}>
                  <button
                    type="button"
                    onClick={() => onOpenRun(run.id)}
                    aria-label={`${label}, ${formatSignedPoints(tx.delta)} PTS, view run`}
                    className="flex min-h-12 w-full items-center gap-4 px-5 py-3.5 text-left transition hover:bg-slate-50 focus-visible:bg-indigo-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 sm:px-6"
                  >
                    <span
                      aria-hidden="true"
                      className={cx(
                        'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl font-mono text-base font-extrabold',
                        earned ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600',
                      )}
                    >
                      {earned ? '+' : '−'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-slate-800">{label}</span>
                      <span className="block font-mono text-xs text-slate-500">
                        <time dateTime={tx.created_at}>{formatDateTime(tx.created_at)}</time>
                        {earned && tx.expires_at ? <span className="hidden sm:inline"> • expires {formatDate(tx.expires_at)}</span> : null}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5">
                      <span className={cx('font-mono text-sm font-extrabold', earned ? 'text-emerald-600' : 'text-rose-600')}>
                        {formatSignedPoints(tx.delta)} PTS
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-indigo-600" data-testid="view-run-affordance">
                        {run.has_route ? <MapIcon className="h-3.5 w-3.5" /> : null}
                        View run
                        <svg className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                        </svg>
                      </span>
                    </span>
                  </button>
                </li>
              );
            }
            return (
              <li key={tx.id} className="flex items-center gap-4 px-5 py-3.5 sm:px-6">
                <span
                  aria-hidden="true"
                  className={cx(
                    'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl font-mono text-base font-extrabold',
                    earned ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600',
                  )}
                >
                  {earned ? '+' : '−'}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-800">{label}</p>
                  <p className="font-mono text-xs text-slate-500">
                    <time dateTime={tx.created_at}>{formatDateTime(tx.created_at)}</time>
                    {tx.redemption ? <span> • {tx.redemption.redemption_code}</span> : null}
                    {earned && tx.expires_at ? <span className="hidden sm:inline"> • expires {formatDate(tx.expires_at)}</span> : null}
                  </p>
                </div>
                <span className={cx('shrink-0 text-right font-mono text-sm font-extrabold', earned ? 'text-emerald-600' : 'text-rose-600')}>
                  {formatSignedPoints(tx.delta)} PTS
                  <span className="sr-only">{earned ? ' earned' : ' spent'}</span>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
