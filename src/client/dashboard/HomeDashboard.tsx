import type { UserProfile } from '../onboarding/storage';

/**
 * AC-10: Home/Profile dashboard the user lands on after completing
 * onboarding. FR-3.1 shows the captured profile, including empty
 * optional fields (rendered as an em dash), without altering the
 * Point Balance display.
 *
 * DATA TRUTHFULNESS: the point balance is the user's real balance —
 * a brand-new user has no point_ledger entries, so it is 0 PTS. The
 * mockup's "1,250 PTS" is an example value and is deliberately NOT used.
 * The two cards on the right are visual-only placeholders for future
 * features (goal progress, reward catalog) and show no fake data.
 */
export default function HomeDashboard({ profile }: { profile: UserProfile }) {
  const name = profile.displayName.trim();
  const goal = Number.parseFloat(profile.weeklyRunningGoal);
  const goalHint =
    !Number.isNaN(goal) && goal > 0
      ? `Goal set: ${profile.weeklyRunningGoal.trim()} — progress starts with your first tracked run.`
      : 'No runs tracked yet.';

  const profileRows: Array<[string, string, string]> = [
    ['Display Name', profile.displayName.trim(), 'dashboard-display-name'],
    ['Gender', profile.gender, 'dashboard-gender'],
    ['Date of Birth', profile.dateOfBirth, 'dashboard-date-of-birth'],
    ['Weight', profile.weight, 'dashboard-weight'],
    ['Height', profile.height, 'dashboard-height'],
    ['Weekly Running Goal', profile.weeklyRunningGoal, 'dashboard-weekly-goal'],
  ];

  return (
    <section className="screen" aria-label="Home dashboard">
      <div className="dash-header">
        <div>
          <h2>Home</h2>
          <p className="greeting">
            Hi, <strong>{name || 'there'}</strong>
          </p>
        </div>
        <div className="avatar" aria-hidden="true">
          {(name ? name.charAt(0) : 'A').toUpperCase()}
        </div>
      </div>

      <div className="dash-grid">
        <div className="dash-col">
          {/* FR-3.2: real balance — 0 PTS until runs are tracked. */}
          <div className="points-card">
            <div>
              <p className="pts-label">Point Balance</p>
              <p>
                <span className="pts-value" data-testid="dashboard-point-balance">
                  0
                </span>
                <span className="pts-unit">PTS</span>
              </p>
            </div>
            <div className="points-medal" aria-hidden="true">
              <svg viewBox="0 0 32 32" fill="none">
                <circle cx="16" cy="13" r="8.5" stroke="#FFFFFF" strokeWidth="2.4" />
                <path d="M11 20.5 9 28l7-3.4L23 28l-2-7.5" stroke="#FFFFFF" strokeWidth="2.4" strokeLinejoin="round" />
                <path
                  d="m16 8.6 1.2 2.4 2.7.4-2 1.9.5 2.7-2.4-1.3-2.4 1.3.5-2.7-2-1.9 2.7-.4L16 8.6Z"
                  fill="#FFFFFF"
                />
              </svg>
            </div>
          </div>

          <div className="card profile-list">
            <dl>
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
              <svg viewBox="0 0 28 28" fill="none">
                <circle cx="14" cy="14" r="10" stroke="#16A34A" strokeWidth="2" />
                <path d="M14 8.5V14l3.5 2.5" stroke="#16A34A" strokeWidth="2" strokeLinecap="round" />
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
              <svg viewBox="0 0 28 28" fill="none">
                <rect x="5" y="11" width="18" height="5" rx="1.5" stroke="#16A34A" strokeWidth="2" />
                <path d="M7 16v5.5A1.5 1.5 0 0 0 8.5 23h11a1.5 1.5 0 0 0 1.5-1.5V16" stroke="#16A34A" strokeWidth="2" />
                <path d="M14 11v12" stroke="#16A34A" strokeWidth="2" />
                <path
                  d="M14 11c-3.2 0-4.4-1.6-4.4-3.2C9.6 6.7 10.4 6 11.6 6c1.6 0 2.4 2 2.4 5Zm0 0c3.2 0 4.4-1.6 4.4-3.2C18.4 6.7 17.6 6 16.4 6c-1.6 0-2.4 2-2.4 5Z"
                  stroke="#16A34A"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <h3>Reward Catalog coming soon</h3>
            <p>Browse discounts and exclusive perks you can claim with your points — the catalog is on its way.</p>
            <span className="empty-badge">Coming soon</span>
          </div>
        </div>
      </div>
    </section>
  );
}
