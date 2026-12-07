import type { ReactNode } from 'react';
import { BrandMark, DEFAULT_APP_NAME } from './BrandMark';
import { cx } from './cx';
import { formatPoints, getInitial } from './format';

export type AppSection = 'dashboard' | 'catalog' | 'wallet';

export interface AppShellProps {
  current: AppSection;
  onNavigate: (section: AppSection) => void;
  /** Live balance; `null` renders "—" (R3.7: never fake numbers). */
  balance: number | null;
  user: { display_name: string; email: string };
  onLogout: () => void;
  /** True while POST /auth/logout is in flight. */
  loggingOut?: boolean;
  /** Number of Active vouchers, shown as a nav badge. Omit to hide. */
  activeVoucherCount?: number;
  appName?: string;
  /**
   * Sprint 2: opens the Log-a-run dialog (`LogRunModal`). Renders a "Log a run" button under the
   * balance in the desktop sidebar and a compact "Log run" button in the mobile header, so a run can be
   * logged from any section. Omit to hide.
   */
  onLogRun?: () => void;
  /**
   * Sprint 4 E9: opens `LiveRunScreen`. Renders "Start GPS run" under "Log a run" in the desktop sidebar
   * and a compact "GPS" button in the mobile header. Omit to hide.
   */
  onStartLiveRun?: () => void;
  children: ReactNode;
}

const PLUS_ICON = 'M12 4v16m8-8H4';
const PIN_ICON =
  'M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0zM15 11a3 3 0 11-6 0 3 3 0 016 0z';

const NAV: ReadonlyArray<{ id: AppSection; label: string; short: string; icon: string }> = [
  {
    id: 'dashboard',
    label: 'Dashboard & Points',
    short: 'Dashboard',
    icon: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6',
  },
  { id: 'catalog', label: 'Reward Catalog', short: 'Catalog', icon: 'M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z' },
  {
    id: 'wallet',
    label: 'My Rewards',
    short: 'My Rewards',
    icon: 'M15 5v2m0 4v2m0 4v2M5 5a2 2 0 00-2 2v3a2 2 0 110 4v3a2 2 0 002 2h14a2 2 0 002-2v-3a2 2 0 110-4V7a2 2 0 00-2-2H5z',
  },
];

const LOGOUT_ICON = 'M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1';

/** Authenticated layout: dark sidebar on desktop (lg+), sticky header + pill nav on mobile. */
export function AppShell({
  current,
  onNavigate,
  balance,
  user,
  onLogout,
  loggingOut = false,
  activeVoucherCount,
  appName = DEFAULT_APP_NAME,
  onLogRun,
  onStartLiveRun,
  children,
}: AppShellProps) {
  const balanceText = balance == null ? '—' : formatPoints(balance);
  const balanceLabel = balance == null ? 'Balance unavailable' : `${formatPoints(balance)} points available`;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 lg:flex-row">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen shrink-0 flex-col justify-between bg-slate-950 p-5 text-white lg:flex lg:w-64 xl:w-72">
        <div className="space-y-8">
          <BrandMark appName={appName} theme="dark" className="px-2" />
          <div className="space-y-1 rounded-2xl border border-white/10 bg-white/5 p-4" aria-label={balanceLabel} role="group">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Available Points</span>
            <div className="flex items-baseline gap-1.5" aria-hidden="true">
              <span className="font-mono text-2xl font-extrabold text-white">{balanceText}</span>
              <span className="font-mono text-xs font-bold text-volt-400">PTS</span>
            </div>
          </div>
          {onLogRun ? (
            <button
              type="button"
              onClick={onLogRun}
              className="-mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-volt-400 px-3.5 py-3 text-sm font-bold text-slate-950 shadow-md transition hover:bg-volt-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d={PLUS_ICON} />
              </svg>
              Log a run
            </button>
          ) : null}
          {onStartLiveRun ? (
            <button
              type="button"
              onClick={onStartLiveRun}
              className={cx(
                'flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/10 px-3.5 py-3 text-sm font-bold text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950',
                onLogRun ? '-mt-6' : '-mt-4',
              )}
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d={PIN_ICON} />
              </svg>
              Start GPS run
            </button>
          ) : null}
          <nav aria-label="Primary" className="space-y-1.5">
            {NAV.map((item) => {
              const active = item.id === current;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400',
                    active ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950/50' : 'text-slate-300 hover:bg-white/10 hover:text-white',
                  )}
                >
                  <span className="flex items-center gap-3">
                    <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d={item.icon} />
                    </svg>
                    {item.label}
                  </span>
                  {item.id === 'wallet' && activeVoucherCount ? (
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/20 px-2 py-0.5 font-mono text-xs font-bold text-emerald-300">
                      {activeVoucherCount}
                      <span className="sr-only"> active vouchers</span>
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-slate-800 px-2 pt-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-xs font-bold text-white" aria-hidden="true">
              {getInitial(user.display_name)}
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-bold text-white">{user.display_name}</p>
              <p className="truncate text-[11px] text-slate-400">{user.email}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            disabled={loggingOut}
            aria-label="Log out"
            className="rounded-lg p-2 text-slate-400 transition hover:bg-white/5 hover:text-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:opacity-50"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d={LOGOUT_ICON} />
            </svg>
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile header */}
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur-md lg:hidden">
          <div className="flex items-center justify-between">
            <BrandMark appName={appName} size="sm" />
            <div className="flex items-center gap-2">
              <div className="rounded-xl border border-indigo-100 bg-indigo-50 px-2.5 py-1 font-mono text-xs font-extrabold text-indigo-700" aria-label={balanceLabel} role="group">
                <span aria-hidden="true">{balanceText} PTS</span>
              </div>
              {onLogRun ? (
                <button
                  type="button"
                  onClick={onLogRun}
                  aria-label="Log a run"
                  className="inline-flex min-h-9 items-center gap-1 rounded-xl bg-indigo-600 px-2.5 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
                >
                  <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d={PLUS_ICON} />
                  </svg>
                  <span aria-hidden="true">Log run</span>
                </button>
              ) : null}
              {onStartLiveRun ? (
                <button
                  type="button"
                  onClick={onStartLiveRun}
                  aria-label="Start GPS run"
                  className="inline-flex min-h-9 items-center gap-1 rounded-xl bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
                >
                  <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d={PIN_ICON} />
                  </svg>
                  <span aria-hidden="true">GPS</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={onLogout}
                disabled={loggingOut}
                aria-label="Log out"
                className="rounded-xl p-2 text-slate-500 hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d={LOGOUT_ICON} />
                </svg>
              </button>
            </div>
          </div>
          <nav aria-label="Primary" className="mt-3 grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1 text-xs font-semibold">
            {NAV.map((item) => {
              const active = item.id === current;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'min-h-9 rounded-lg py-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
                    active ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-600',
                  )}
                >
                  {item.short}
                  {item.id === 'wallet' && activeVoucherCount ? ` (${activeVoucherCount})` : ''}
                </button>
              );
            })}
          </nav>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
