/**
 * Authenticated app shell (mockup VIEW 3: desktop left sidebar + content
 * column; sticky mobile header + nav pills below lg). Replaces the KAN-5
 * top navbar for authenticated views — auth (login/register) and the
 * onboarding flow keep their own full-bleed layouts.
 *
 * KAN-6 (US-03 scope):
 * - The "Available Points" pill is LIVE: the balance comes from the
 *   /api/profile fetch owned by ProfileDashboard and updates after Edit
 *   Profile saves and any ledger change (AC-6). EC-2 truthfulness: when
 *   the balance is unknown (API failure) the pill shows an em dash.
 * - KAN-7 (US-04): "Reward Catalog" and "My Rewards Wallet" are LIVE nav
 *   items now — the disabled "Soon" placeholders were replaced by real
 *   views (CatalogView / WalletView) rendered in the content column; the
 *   wallet nav carries the "My Rewards (n)" Active-count badge (AC-16).
 * - The Log out icon-button keeps the existing onLogout contract (KAN-4
 *   AC-6: destroys the server-side session).
 */

const BRAND_SUBLINE = 'MVP Web App v1.0';

function BoltIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
    </svg>
  );
}

/** US-04 nav view keys (KAN-7): catalog + wallet are live views now. */
export type AppNavView = 'dashboard' | 'catalog' | 'wallet';

function LogoutIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"
      />
    </svg>
  );
}

interface AppShellProps {
  /** AC-5/AC-6: live ledger balance (null = unknown → em dash, EC-2). */
  balance: number | null;
  /** Sidebar/mobile user card display name (initial-letter avatar). */
  displayName: string;
  onLogout: () => void;
  /** Dashboard / catalog / wallet content, rendered in the right column. */
  children: React.ReactNode;
  /** KAN-7: which nav item is active (defaults to dashboard). */
  activeView?: AppNavView;
  /** KAN-7: activates the catalog/wallet nav (AC-1: "Soon" state removed). */
  onNavigate?: (view: AppNavView) => void;
  /** KAN-7 AC-16: number of Active vouchers for the "My Rewards (n)" badge. */
  walletActiveCount?: number;
}

export default function AppShell({
  balance,
  displayName,
  onLogout,
  children,
  activeView = 'dashboard',
  onNavigate,
  walletActiveCount,
}: AppShellProps) {
  const name = displayName.trim();
  const initial = (name ? name.charAt(0) : 'R').toUpperCase();
  const balanceLabel = balance === null ? '—' : balance.toLocaleString('en-US');

  return (
    <div className="app-shell" data-testid="app-shell">
      {/* ---------- Desktop sidebar (lg+) ---------- */}
      <aside className="sidebar" data-testid="sidebar" aria-label="Primary sidebar navigation">
        <div className="sidebar-inner">
          <div className="sidebar-brand">
            <span className="sidebar-brand-mark" aria-hidden="true">
              <BoltIcon />
            </span>
            <div>
              <span className="sidebar-brand-name">Running &amp; Earning</span>
              <span className="sidebar-brand-sub">{BRAND_SUBLINE}</span>
            </div>
          </div>

          {/* Live balance pill — updates on every profile refetch (AC-6) */}
          <div className="sidebar-balance" data-testid="sidebar-balance">
            <div className="sidebar-balance-top">
              <span className="sidebar-balance-label">Available Points</span>
              <span className="pulse-dot" aria-hidden="true" />
            </div>
            <div className="sidebar-balance-row">
              <span
                className={balance === null ? 'sidebar-balance-value unknown' : 'sidebar-balance-value'}
                data-testid="sidebar-balance-value"
              >
                {balanceLabel}
              </span>
              <span className="sidebar-balance-unit">PTS</span>
            </div>
          </div>

          <nav aria-label="Primary navigation">
            <div className="sidebar-nav">
              <button
                type="button"
                className={activeView === 'dashboard' ? 'sidebar-nav-item is-active' : 'sidebar-nav-item'}
                data-testid="nav-dashboard"
                onClick={() => onNavigate?.('dashboard')}
              >
                <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"
                  />
                </svg>
                <span>Dashboard &amp; Ledger</span>
              </button>

              {/* KAN-7 (US-04): live Reward Catalog view (AC-1). */}
              <button
                type="button"
                className={activeView === 'catalog' ? 'sidebar-nav-item is-active' : 'sidebar-nav-item'}
                data-testid="nav-catalog"
                onClick={() => onNavigate?.('catalog')}
              >
                <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
                </svg>
                <span>Reward Catalog</span>
              </button>

              {/* KAN-7 (US-04): live My Rewards wallet (AC-16, "My Rewards (n)"). */}
              <button
                type="button"
                className={activeView === 'wallet' ? 'sidebar-nav-item is-active' : 'sidebar-nav-item'}
                data-testid="nav-wallet"
                onClick={() => onNavigate?.('wallet')}
              >
                <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M15 5v2m0 4v2m0 4v2M5 5a2 2 0 00-2 2v3a2 2 0 110 4v3a2 2 0 002 2h14a2 2 0 002-2v-3a2 2 0 110-4V7a2 2 0 00-2-2H5z"
                  />
                </svg>
                <span>My Rewards Wallet</span>
                {walletActiveCount !== undefined && (
                  <span className="wallet-count-badge" data-testid="nav-wallet-count">
                    {walletActiveCount}
                  </span>
                )}
              </button>
            </div>
          </nav>
        </div>

        {/* Bottom user card + logout */}
        <div className="sidebar-footer">
          <div className="sidebar-user">
            <div className="sidebar-user-main">
              <span className="sidebar-avatar" aria-hidden="true">
                {initial}
              </span>
              <div>
                <p className="sidebar-user-name" data-testid="sidebar-username">
                  {name || 'Runner'}
                </p>
                <p className="sidebar-user-sub">Session active</p>
              </div>
            </div>
            {onLogout !== undefined && (
              <button
                type="button"
                className="sidebar-logout"
                data-testid="logout-button"
                onClick={onLogout}
                title="Log out"
                aria-label="Log out"
              >
                <LogoutIcon />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* ---------- Right content column ---------- */}
      <div className="app-content">
        {/* Mobile / tablet sticky header + nav pills (below lg) */}
        <header className="mobile-header" data-testid="mobile-header">
          <div className="mobile-header-row">
            <div className="mobile-brand">
              <span className="mobile-brand-mark" aria-hidden="true">
                <BoltIcon />
              </span>
              <span>Running &amp; Earning</span>
            </div>
            <div className="mobile-actions">
              <span className="mobile-balance" data-testid="mobile-balance">
                {balanceLabel} PTS
              </span>
              {onLogout !== undefined && (
                <button
                  type="button"
                  className="mobile-logout"
                  data-testid="mobile-logout-button"
                  onClick={onLogout}
                  title="Log out"
                  aria-label="Log out"
                >
                  <LogoutIcon />
                </button>
              )}
            </div>
          </div>

          <nav className="mobile-nav" aria-label="Mobile navigation">
            <button
              type="button"
              className={activeView === 'dashboard' ? 'mobile-nav-item is-active' : 'mobile-nav-item'}
              data-testid="mobile-nav-dashboard"
              onClick={() => onNavigate?.('dashboard')}
            >
              Dashboard
            </button>
            <button
              type="button"
              className={activeView === 'catalog' ? 'mobile-nav-item is-active' : 'mobile-nav-item'}
              data-testid="mobile-nav-catalog"
              onClick={() => onNavigate?.('catalog')}
            >
              Catalog
            </button>
            <button
              type="button"
              className={activeView === 'wallet' ? 'mobile-nav-item is-active' : 'mobile-nav-item'}
              data-testid="mobile-nav-wallet"
              onClick={() => onNavigate?.('wallet')}
            >
              My Rewards ({walletActiveCount ?? 0})
            </button>
          </nav>
        </header>

        {children}
      </div>
    </div>
  );
}
