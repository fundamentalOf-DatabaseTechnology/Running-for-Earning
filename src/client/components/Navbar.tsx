/**
 * Site navbar (StrideRewards palette). Rendered only on authenticated
 * screens (the onboarding flow uses the design's own dark top bar inside
 * the card, and the anonymous login is a full-bleed split-screen). Nav
 * items are visual placeholders; Dashboard gets the active tint while the
 * dashboard is shown. KAN-4: the Log out button destroys the server-side
 * session (AC-6).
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
            <svg fill="none" stroke="#ffffff" strokeWidth="2.5" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </span>
          Running &amp; Earning
        </div>
        <div className="nav-right">
          <nav className="nav-links" aria-label="Main navigation (visual placeholders)">
            <span className={dashboardActive ? 'nav-link is-active' : 'nav-link'} data-testid="nav-dashboard">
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
