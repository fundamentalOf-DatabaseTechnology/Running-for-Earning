import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { RUN_LIMITS } from '../constants';
import { BrandMark, DEFAULT_APP_NAME } from '../shared/BrandMark';
import { cx } from '../shared/cx';

export type AuthTab = 'login' | 'register';

export interface AuthScreenProps {
  tab: AuthTab;
  onTabChange: (tab: AuthTab) => void;
  /** Optional notice above the form, e.g. <SessionExpiredNotice />. */
  notice?: ReactNode;
  /** The active form: <LoginForm /> or <RegisterForm />. */
  children: ReactNode;
  appName?: string;
}

const HEADINGS: Record<AuthTab, { title: string; subtitle: string }> = {
  login: { title: 'Welcome back, runner', subtitle: 'Sign in with your email and password to access your rewards.' },
  register: { title: 'Create your runner account', subtitle: 'Join in a minute and claim a +250 point welcome bonus after setup.' },
};

const TABS: ReadonlyArray<{ id: AuthTab; label: string }> = [
  { id: 'login', label: 'Sign In' },
  { id: 'register', label: 'Create Account' },
];

/**
 * UX note 1 layout: brand panel (left on desktop, top on mobile) + card with
 * Sign In / Create Account tabs (ARIA tabs, arrow keys switch tabs).
 */
export function AuthScreen({ tab, onTabChange, notice, children, appName = DEFAULT_APP_NAME }: AuthScreenProps) {
  const baseId = useId();
  const tabRefs = useRef<Record<AuthTab, HTMLButtonElement | null>>({ login: null, register: null });
  const heading = HEADINGS[tab];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const next: AuthTab = e.key === 'Home' ? 'login' : e.key === 'End' ? 'register' : tab === 'login' ? 'register' : 'login';
    onTabChange(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="flex min-h-screen flex-col bg-white lg:flex-row">
      <section className="relative flex flex-col justify-between overflow-hidden bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 p-8 text-white sm:p-12 lg:w-5/12 lg:p-16 xl:w-1/2">
        <div className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-indigo-600/20 blur-3xl" aria-hidden="true" />
        <div className="pointer-events-none absolute -bottom-24 -left-24 h-80 w-80 rounded-full bg-emerald-500/10 blur-3xl" aria-hidden="true" />
        <BrandMark appName={appName} theme="dark" className="relative z-10" />
        <div className="relative z-10 my-10 max-w-lg space-y-6 lg:my-0">
          <h1 className="text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl xl:text-5xl">Turn your daily miles into tangible rewards.</h1>
          <p className="hidden text-sm leading-relaxed text-slate-300 sm:block sm:text-base">
            Track your running points in a transparent ledger and redeem them for running socks, hydration gear and race passes.
          </p>
          <ul className="hidden grid-cols-3 gap-3 pt-2 sm:grid">
            <li className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
              {/* Sprint 2: restored from the Mock now that run logging earns points (S2 UX note 5). */}
              <p className="font-mono text-lg font-extrabold text-volt-400">+{RUN_LIMITS.points_per_km} PTS</p>
              <p className="mt-0.5 text-xs text-slate-300">Per kilometre</p>
            </li>
            <li className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
              <p className="font-mono text-lg font-extrabold text-white">12 Mos</p>
              <p className="mt-0.5 text-xs text-slate-300">Point validity</p>
            </li>
            <li className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
              <p className="font-mono text-lg font-extrabold text-indigo-300">Instant</p>
              <p className="mt-0.5 text-xs text-slate-300">Digital vouchers</p>
            </li>
          </ul>
        </div>
      </section>

      <section className="flex flex-1 items-start justify-center bg-slate-50 p-4 sm:items-center sm:p-10 lg:w-7/12 lg:p-14 xl:w-1/2">
        <div className="w-full max-w-md animate-enter space-y-6 rounded-3xl border border-slate-200/90 bg-white p-6 shadow-xl shadow-slate-200/50 sm:p-8">
          <div>
            <div role="tablist" aria-label="Account" onKeyDown={onKeyDown} className="grid grid-cols-2 rounded-2xl bg-slate-100 p-1 text-sm font-semibold">
              {TABS.map((t) => {
                const selected = t.id === tab;
                return (
                  <button
                    key={t.id}
                    ref={(el) => {
                      tabRefs.current[t.id] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`${baseId}-tab-${t.id}`}
                    aria-selected={selected}
                    aria-controls={`${baseId}-panel`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => onTabChange(t.id)}
                    className={cx(
                      'min-h-11 rounded-xl py-2.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
                      selected ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900',
                    )}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
            <h2 className="mt-5 text-2xl font-extrabold text-slate-900">{heading.title}</h2>
            <p className="mt-1 text-sm text-slate-500">{heading.subtitle}</p>
          </div>
          {notice}
          <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${tab}`}>
            {children}
          </div>
        </div>
      </section>
    </div>
  );
}
