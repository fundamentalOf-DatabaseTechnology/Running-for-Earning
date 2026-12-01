/**
 * Persistent top navbar (visual-only nav placeholders, per the approved
 * KAN-5 mockup). Rendered by App on every authenticated screen; the
 * Dashboard link gets the active tint only while the dashboard is shown.
 * KAN-4: the Log out button destroys the server-side session (AC-6).
 */
interface NavbarProps {
  dashboardActive: boolean;
  onLogout?: () => void;
}

export default function Navbar({ dashboardActive, onLogout }: NavbarProps) {
  return (
    <header className="navbar" data-testid="navbar">
      <div className="navbar-inner">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path
                d="M4 17c3.5-.7 5.5-3.5 7.5-6.3 1.7-2.4 3.4-3.7 6-3.7"
                stroke="#FFFFFF"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <path d="M3.5 20h17" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" />
              <circle cx="17.5" cy="5.5" r="1.8" fill="#FFFFFF" />
            </svg>
          </span>
          Running &amp; Earning
        </div>
        <div className="nav-right">
          <nav className="nav-links" aria-label="Main navigation (visual placeholders)">
            <span
              className={dashboardActive ? 'nav-link is-active' : 'nav-link'}
              data-testid="nav-dashboard"
            >
              Dashboard
            </span>
            <span className="nav-link">Rewards</span>
            <span className="nav-link">Profile</span>
          </nav>
          {onLogout !== undefined && (
            <button type="button" className="logout-button" data-testid="logout-button" onClick={onLogout}>
              Log out
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
