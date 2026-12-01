import type { UserProfile } from '../onboarding/storage';

/**
 * AC-10/AC-12: the Home dashboard. Keeps the real profile data and the
 * grid layout; restyled to the StrideRewards palette (white rounded-3xl
 * cards, indigo accents, mono numerals).
 *
 * DATA TRUTHFULNESS (AC-12): `balance` comes from the API (SUM of the
 * user's point_ledger deltas). A user who just completed onboarding sees
 * 250 (welcome bonus); the "1,250" from the design file is an example and
 * must never appear in app code. When the API is unreachable the true
 * balance is unknown, so an em dash is shown instead of a fake number.
 */
export default function HomeDashboard({ profile, balance }: { profile: UserProfile; balance: number | null }) {
  const name = profile.displayName.trim();
  const goal = Number.parseFloat(profile.weeklyRunningGoal);
  const goalHint =
    !Number.isNaN(goal) && goal > 0
      ? `Goal set: ${profile.weeklyRunningGoal.trim()} — progress starts with your first tracked run.`
      : 'No runs tracked yet.';

  const profileRows: Array<[string, string, string]> = [
    ['Display Name', name, 'dashboard-display-name'],
    ['Gender', profile.gender, 'dashboard-gender'],
    ['Date of Birth', profile.dateOfBirth, 'dashboard-date-of-birth'],
    ['Weight', profile.weight, 'dashboard-weight'],
    ['Height', profile.height, 'dashboard-height'],
    ['Weekly Running Goal', profile.weeklyRunningGoal, 'dashboard-weekly-goal'],
  ];

  return (
    <section className="animate-enter" aria-label="Home dashboard">
      <div className="dash-header">
        <div>
          <h2>Home</h2>
          <p className="greeting">
            Welcome back, <strong>{name || 'runner'}</strong>
          </p>
        </div>
        <div className="avatar" aria-hidden="true">
          {(name ? name.charAt(0) : 'R').toUpperCase()}
        </div>
      </div>

      <div className="dash-grid">
        <div className="dash-col">
          {/* AC-12: real ledger balance from the API (250 after the welcome bonus) */}
          <div className="points-card">
            <div>
              <p className="pts-label">Point Balance</p>
              <p>
                <span className="pts-value" data-testid="dashboard-point-balance">
                  {balance === null ? '—' : balance.toLocaleString('en-US')}
                </span>
                <span className="pts-unit">PTS</span>
              </p>
            </div>
            <div className="points-medal" aria-hidden="true">
              <svg fill="none" stroke="#ffffff" strokeWidth="2" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
            </div>
          </div>

          <div className="card profile-card">
            <dl className="profile-list">
              {profileRows.map(([label, value, testId]) => (
                <div className="profile-row" key={testId}>
                  <dt>{label}</dt>
                  <dd className={value ? undefined : 'empty'} data-testid={testId}>
                    {value || '—'}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>

        <div className="dash-col">
          {/* Visual-only placeholder for a future feature (not new functionality). */}
          <div className="card empty-card">
            <div className="empty-icon" aria-hidden="true">
              <svg fill="none" stroke="#4f46e5" strokeWidth="2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            </div>
            <h3>Weekly Goal progress</h3>
            <p>Your progress toward your weekly running goal will appear here once tracking is set up.</p>
            <div className="goal-track" aria-hidden="true">
              <div className="goal-bar">
                <div className="goal-fill" />
              </div>
              <p className="goal-hint">{goalHint}</p>
            </div>
          </div>

          {/* Visual-only placeholder for a future feature (not new functionality). */}
          <div className="card empty-card">
            <div className="empty-icon" aria-hidden="true">
              <svg fill="none" stroke="#4f46e5" strokeWidth="2" viewBox="0 0 24 24">
                <path d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7" />
              </svg>
            </div>
            <h3>Reward Catalog coming soon</h3>
            <p>Browse rewards you can claim with your points — the catalog is on its way.</p>
            <span className="empty-badge">Coming soon</span>
          </div>
        </div>
      </div>
    </section>
  );
}
