import { formatDatePart, formatSignedDelta, type ExpiringSoon, type LedgerEntry } from './api';
import type { UserProfile } from '../onboarding/storage';

/**
 * AC-10/AC-12: the Home dashboard. Keeps the real profile data and the
 * grid layout; restyled to the StrideRewards palette (white rounded-3xl
 * cards, indigo accents, mono numerals).
 *
 * DATA TRUTHFULNESS (AC-12/EC-2): `balance` comes from the API (SUM of the
 * user's point_ledger deltas). A user who just completed onboarding sees
 * 250 (welcome bonus); the "1,250" from the design file is an example and
 * must never appear in app code. When the API is unreachable the true
 * balance is unknown, so an em dash is shown instead of a fake number.
 *
 * KAN-6 (US-03): adds the email row (AC-2, from the API), the Edit Profile
 * button (AC-1/AC-3), the newest-first ledger history (AC-7/AC-8) and the
 * expiring-soon widget (AC-9/AC-10/D7). The weekly-goal progress stays a
 * 0% placeholder (D3); the avatar stays an initial-letter placeholder (D4).
 */
export default function HomeDashboard({
  profile,
  balance,
  email,
  ledger,
  expiringSoon,
  onEditProfile,
}: {
  profile: UserProfile;
  balance: number | null;
  /** AC-2: email from the API (null when unknown — shown as an em dash). */
  email: string | null;
  /**
   * AC-7/AC-8: newest-first ledger history. `null` = could not be loaded
   * (API failure) — renders a truthful error state, never fake rows (EC-2).
   */
  ledger: LedgerEntry[] | null;
  /** AC-9/AC-10/D7: null when nothing expires within 30 days (widget hidden). */
  expiringSoon: ExpiringSoon | null;
  /** AC-1/AC-3: opens the pre-filled Edit Profile form. */
  onEditProfile: () => void;
}) {
  const name = profile.displayName.trim();
  const goal = Number.parseFloat(profile.weeklyRunningGoal);
  const goalHint =
    !Number.isNaN(goal) && goal > 0
      ? `Goal set: ${profile.weeklyRunningGoal.trim()} — progress starts with your first tracked run.`
      : 'No runs tracked yet.';

  const profileRows: Array<[string, string, string]> = [
    ['Display Name', name, 'dashboard-display-name'],
    ['Email', email ?? '', 'dashboard-email'],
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
          {/* AC-5/AC-6: real ledger balance from the API, refetched on load */}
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
            <div className="profile-card-head">
              <h3>Profile</h3>
              {/* AC-1/AC-3: Edit Profile affordance */}
              <button
                type="button"
                className="btn-outline edit-profile-button"
                data-testid="edit-profile-button"
                onClick={onEditProfile}
              >
                Edit Profile
              </button>
            </div>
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
          {/* AC-9/AC-10/D7: shown only when points expire within 30 days */}
          {expiringSoon !== null && (
            <div className="card expiring-card" data-testid="expiring-soon" role="status">
              <div className="expiring-icon" aria-hidden="true">
                <svg fill="none" stroke="#b45309" strokeWidth="2" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              </div>
              <div>
                <p className="expiring-title">Points expiring soon</p>
                <p className="expiring-body">
                  <strong data-testid="expiring-soon-total">
                    {expiringSoon.total.toLocaleString('en-US')} PTS
                  </strong>{' '}
                  expire on{' '}
                  <strong data-testid="expiring-soon-date">
                    {formatDatePart(expiringSoon.earliest_expires_at)}
                  </strong>
                </p>
              </div>
            </div>
          )}

          {/* AC-7/AC-8/EC-1: newest-first ledger history (D6: all rows) */}
          <div className="card ledger-card">
            <h3 className="ledger-title">Point History</h3>
            {ledger === null ? (
              // EC-2: API failure — truthful state, never fake rows.
              <p className="ledger-empty" data-testid="ledger-error">
                Could not load your point history. Check your connection and reload.
              </p>
            ) : ledger.length === 0 ? (
              <p className="ledger-empty" data-testid="ledger-empty">
                No transactions yet — earn your first points by completing onboarding or tracking a
                run.
              </p>
            ) : (
              <ul className="ledger-list" data-testid="ledger-history">
                {ledger.map((entry) => (
                  <li className="ledger-row" key={entry.id} data-testid="ledger-row">
                    <div className="ledger-main">
                      <span className="ledger-reason">{entry.reason}</span>
                      <span className="ledger-date">{formatDatePart(entry.created_at)}</span>
                    </div>
                    <span
                      className={entry.delta >= 0 ? 'ledger-delta credit' : 'ledger-delta debit'}
                      data-testid="ledger-row-delta"
                    >
                      {formatSignedDelta(entry.delta)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* D3: weekly-goal progress is a 0% placeholder until run tracking ships */}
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
        </div>
      </div>
    </section>
  );
}
