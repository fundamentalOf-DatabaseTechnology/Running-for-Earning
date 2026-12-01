/**
 * Site navbar (StrideRewards palette). Rendered only on the dashboard —
 * the onboarding flow uses the design's own dark top bar inside the card.
 * Nav items are visual placeholders; Dashboard gets the active tint while
 * the dashboard is shown.
 */
export default function Navbar({ dashboardActive }: { dashboardActive: boolean }) {
  return (
    <header className="navbar" data-testid="navbar">
      <div className="navbar-inner">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg fill="none" stroke="#ffffff" strokeWidth="2.5" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </span>
          Running &amp; Rewards
        </div>
        <div className="nav-right">
          <nav className="nav-links" aria-label="Main navigation (visual placeholders)">
            <span className={dashboardActive ? 'nav-link is-active' : 'nav-link'} data-testid="nav-dashboard">
              Dashboard
            </span>
            <span className="nav-link">Rewards</span>
            <span className="nav-link">Profile</span>
          </nav>
        </div>
      </div>
    </header>
  );
}
