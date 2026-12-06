import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { formatPoints } from '../shared/format';
import type { CatalogItem, LoadStatus } from '../types';
import { CatalogCard } from './CatalogCard';

export interface CatalogGridProps {
  /** `items` from GET /api/rewards/catalog. */
  items: CatalogItem[] | null;
  /** `balance` from the same response; `null` → "—". */
  balance: number | null;
  status: LoadStatus;
  onSelectItem: (itemId: number) => void;
  onRetry?: () => void;
}

/** FR-4.1 catalog: header with balance + responsive grid (1 / 2 / 3 columns) with loading, error, empty states. */
export function CatalogGrid({ items, balance, status, onSelectItem, onRetry }: CatalogGridProps) {
  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-3xl border border-slate-200/90 bg-white p-6 shadow-sm sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">Rewards Catalog</h1>
          <p className="mt-0.5 text-sm text-slate-500">Exchange your running points for gear, hydration and race passes.</p>
        </div>
        <div className="rounded-2xl border border-indigo-100 bg-indigo-50 px-4 py-3">
          <span className="block text-[11px] font-bold uppercase tracking-wider text-indigo-500">Available balance</span>
          <span className="font-mono text-xl font-extrabold text-indigo-700">{balance == null ? '—' : `${formatPoints(balance)} PTS`}</span>
          {balance == null ? <span className="sr-only">Balance unavailable</span> : null}
        </div>
      </div>

      {status === 'loading' ? (
        <div aria-busy="true" aria-label="Loading rewards" className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-72 animate-pulse rounded-3xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : null}

      {status === 'error' ? (
        <Alert
          tone="error"
          title="We couldn't load the rewards catalog."
          action={
            onRetry ? (
              <Button variant="secondary" size="sm" onClick={onRetry}>
                Try again
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {status === 'ready' && (!items || items.length === 0) ? (
        <div className="rounded-3xl border border-slate-200 bg-white">
          <EmptyState title="No rewards available right now" description="Check back soon for new gear and race passes." />
        </div>
      ) : null}

      {status === 'ready' && items && items.length > 0 ? (
        <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3" aria-label="Rewards">
          {items.map((item) => (
            <li key={item.id} className="flex">
              <CatalogCard item={item} balance={balance} onSelect={onSelectItem} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
