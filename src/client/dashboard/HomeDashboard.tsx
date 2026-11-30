import type { UserProfile } from '../onboarding/storage';

/**
 * AC-10: Home/Profile dashboard the user lands on after completing
 * onboarding. FR-3.1 shows the captured profile, including empty
 * optional fields (rendered as an em dash), without altering the
 * Point Balance display.
 */
export default function HomeDashboard({ profile }: { profile: UserProfile }) {
  return (
    <main aria-label="Home dashboard">
      <h1>Home</h1>
      <dl>
        <dt>Display Name</dt>
        <dd data-testid="dashboard-display-name">{profile.displayName || '—'}</dd>

        <dt>Gender</dt>
        <dd data-testid="dashboard-gender">{profile.gender || '—'}</dd>

        <dt>Date of Birth</dt>
        <dd data-testid="dashboard-date-of-birth">{profile.dateOfBirth || '—'}</dd>

        <dt>Weight</dt>
        <dd data-testid="dashboard-weight">{profile.weight || '—'}</dd>

        <dt>Height</dt>
        <dd data-testid="dashboard-height">{profile.height || '—'}</dd>

        <dt>Weekly Running Goal</dt>
        <dd data-testid="dashboard-weekly-goal">{profile.weeklyRunningGoal || '—'}</dd>

        <dt>Point Balance</dt>
        <dd data-testid="dashboard-point-balance">0</dd>
      </dl>
    </main>
  );
}
