import { Button } from '../shared/Button';
import { formatPoints } from '../shared/format';

export interface BalanceCardProps {
  /** `balance` (SUM of the ledger). `null` = unavailable → shows "—", never a fake number (R3.7). */
  balance: number | null;
  /** True while the profile is loading (skeleton instead of a number). */
  loading?: boolean;
  /** Shown in the unavailable state. */
  onRetry?: () => void;
  onBrowseRewards?: () => void;
  onOpenWallet?: () => void;
}

/** FR-3.2 prominent balance card. */
export function BalanceCard({ balance, loading = false, onRetry, onBrowseRewards, onOpenWallet }: BalanceCardProps) {
  const unavailable = !loading && balance == null;
  return (
    <section
      aria-label="Points balance"
      aria-busy={loading || undefined}
      className="relative flex flex-col justify-between overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 p-6 text-white shadow-xl sm:p-7"
    >
      <div className="pointer-events-none absolute -right-10 -top-10 h-44 w-44 rounded-full bg-indigo-500/20 blur-2xl" aria-hidden="true" />
      <div className="relative">
        <h2 className="text-xs font-bold uppercase tracking-wider text-indigo-200">Available running points</h2>
        <div className="mt-4 flex items-baseline gap-2.5">
          {loading ? (
            <span className="h-12 w-40 animate-pulse rounded-xl bg-white/10">
              <span className="sr-only">Loading balance</span>
            </span>
          ) : (
            <>
              <span className="font-mono text-4xl font-extrabold tracking-tight sm:text-5xl" aria-hidden={unavailable || undefined}>
                {unavailable ? '—' : formatPoints(balance as number)}
              </span>
              <span className="font-mono text-lg font-bold text-volt-400" aria-hidden="true">
                PTS
              </span>
              {unavailable ? <span className="sr-only">Balance unavailable</span> : <span className="sr-only">points</span>}
            </>
          )}
        </div>
        {unavailable ? (
          <p className="mt-2 text-xs text-slate-300">
            We couldn't load your balance right now.
            {onRetry ? (
              <button type="button" onClick={onRetry} className="ml-1 font-bold text-white underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-400">
                Retry
              </button>
            ) : null}
          </p>
        ) : null}
      </div>
      {onBrowseRewards || onOpenWallet ? (
        <div className="relative mt-6 flex items-center gap-3 border-t border-white/10 pt-4">
          {onBrowseRewards ? (
            <Button variant="volt" size="sm" className="flex-1" onClick={onBrowseRewards}>
              Browse Rewards →
            </Button>
          ) : null}
          {onOpenWallet ? (
            <Button variant="inverse" size="sm" onClick={onOpenWallet}>
              My Rewards
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
