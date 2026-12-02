import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProfileDashboard from '../ProfileDashboard';
import { fetchProfile, formatSignedDelta, type ProfileResponse } from '../api';
import { submitOnboarding, type ApiUser } from '../../onboarding/api';

// KAN-6 (US-03): dashboard-level tests for AC-1..AC-10 rendering decisions.
// Server behavior (balance math, expiry adjustments, scoping) is covered in
// server/test/profile.api.test.ts against the real PostgreSQL test DB.
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  fetchProfile: vi.fn(),
}));
vi.mock('../../onboarding/api', () => ({
  submitOnboarding: vi.fn(),
}));

const mockFetchProfile = vi.mocked(fetchProfile);
const mockSubmitOnboarding = vi.mocked(submitOnboarding);

const baseProfile = {
  displayName: 'Demo Runner',
  gender: 'Female',
  dateOfBirth: '1990-05-15',
  weight: '70',
  height: '175',
  weeklyRunningGoal: '25',
};

const profileResponse: ProfileResponse = {
  user: {
    id: 7,
    display_name: 'Demo Runner',
    gender: 'Female',
    date_of_birth: '1990-05-15',
    weight_kg: 70,
    height_cm: 175,
    weekly_goal_km: 25,
    is_onboarded: true,
    email: 'demo@runningrewards.test',
    created_at: '2025-01-01T00:00:00.000Z',
  },
  balance: 1250,
  ledger: [
    { id: 3, delta: -250, reason: 'redemption — Water Bottle', created_at: '2026-06-01T10:00:00.000Z', expires_at: null },
    { id: 2, delta: 500, reason: 'run_credit — 5km run', created_at: '2026-05-01T10:00:00.000Z', expires_at: '2027-05-01T10:00:00.000Z' },
    { id: 1, delta: 1000, reason: 'run_credit — 10km run', created_at: '2026-04-01T10:00:00.000Z', expires_at: '2027-04-01T10:00:00.000Z' },
  ],
  expiring_soon: null,
};

function apiUser(overrides: Partial<ApiUser> = {}): ApiUser {
  return { ...profileResponse.user, ...overrides };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

function renderDashboard() {
  return render(
    <ProfileDashboard initialProfile={baseProfile} initialBalance={null} onLogout={vi.fn()} />,
  );
}

describe('ProfileDashboard (KAN-6 AC-1..AC-10)', () => {
  it('AC-1/AC-2/D4: shows avatar initial, display name, email from the API, weekly goal and Edit Profile button', async () => {
    mockFetchProfile.mockResolvedValue(profileResponse);
    renderDashboard();

    await screen.findByTestId('dashboard-email');
    expect(screen.getByTestId('dashboard-display-name')).toHaveTextContent('Demo Runner');
    expect(screen.getByTestId('dashboard-email')).toHaveTextContent('demo@runningrewards.test');
    expect(screen.getByTestId('dashboard-weekly-goal')).toHaveTextContent('25');
    expect(screen.getByTestId('edit-profile-button')).toBeInTheDocument();
    // D4: initial-letter avatar placeholder (sidebar + dashboard card).
    expect(screen.getAllByText('D').length).toBeGreaterThan(0);
  });

  it('AC-5: displays the API balance formatted with a thousands separator and unit', async () => {
    mockFetchProfile.mockResolvedValue(profileResponse);
    renderDashboard();

    await waitFor(() => expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('1,250'));
    expect(screen.getAllByText('PTS').length).toBeGreaterThan(0); // hero card + shell pill
  });

  it('AC-7/AC-8: renders the newest-first ledger with signed deltas, reasons and dates', async () => {
    mockFetchProfile.mockResolvedValue(profileResponse);
    renderDashboard();

    const rows = await screen.findAllByTestId('ledger-row');
    expect(rows).toHaveLength(3);
    const deltas = rows.map((row) => row.querySelector('[data-testid="ledger-row-delta"]')?.textContent);
    expect(deltas).toEqual(['-250 PTS', '+500 PTS', '+1,000 PTS']); // newest first
    expect(screen.getByText('redemption — Water Bottle')).toBeInTheDocument();
    expect(screen.getByText('2026-06-01')).toBeInTheDocument();
  });

  it('AC-10/D7: hides the expiring-soon widget when nothing expires within 30 days', async () => {
    mockFetchProfile.mockResolvedValue(profileResponse);
    renderDashboard();

    await screen.findByTestId('dashboard-email');
    expect(screen.queryByTestId('expiring-soon')).not.toBeInTheDocument();
  });

  it('AC-9/D7: shows the expiring-soon widget with total and earliest expiry date', async () => {
    mockFetchProfile.mockResolvedValue({
      ...profileResponse,
      expiring_soon: { total: 250, earliest_expires_at: '2027-01-15T00:00:00.000Z' },
    });
    renderDashboard();

    expect(await screen.findByTestId('expiring-soon')).toBeInTheDocument();
    expect(screen.getByTestId('expiring-soon-total')).toHaveTextContent('250 PTS');
    expect(screen.getByTestId('expiring-soon-date')).toHaveTextContent('2027-01-15');
  });

  it('EC-1: empty ledger → balance 0 PTS and an explicit "No transactions yet" empty state', async () => {
    mockFetchProfile.mockResolvedValue({ ...profileResponse, balance: 0, ledger: [] });
    renderDashboard();

    await waitFor(() => expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('0'));
    expect(screen.getByTestId('ledger-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('ledger-row')).not.toBeInTheDocument();
    expect(screen.queryByTestId('expiring-soon')).not.toBeInTheDocument();
  });

  it('EC-2: API failure → em dash balance and a truthful ledger error state (never fake numbers)', async () => {
    mockFetchProfile.mockRejectedValue(new Error('API unreachable'));
    renderDashboard();

    await waitFor(() => expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('—'));
    expect(screen.getByTestId('ledger-error')).toBeInTheDocument();
    expect(screen.queryByTestId('ledger-row')).not.toBeInTheDocument();
  });

  it('D3: weekly goal progress stays a 0% placeholder', async () => {
    mockFetchProfile.mockResolvedValue(profileResponse);
    renderDashboard();

    await screen.findByTestId('dashboard-email');
    expect(screen.getByText('Weekly Goal progress')).toBeInTheDocument();
    expect(screen.getByText(/weekly running goal will appear here once tracking is set up/i)).toBeInTheDocument();
    // D3: the progress bar exists but has no real progress value (CSS keeps it at 0%).
    const goalFill = document.querySelector('.goal-fill');
    expect(goalFill).toBeInTheDocument();
    expect(goalFill).not.toHaveAttribute('style');
  });

  it('AC-6: refetches the profile on mount so returning to the dashboard shows fresh data', async () => {
    mockFetchProfile.mockResolvedValueOnce(profileResponse);
    const { unmount } = renderDashboard();
    await screen.findByTestId('dashboard-email');
    expect(mockFetchProfile).toHaveBeenCalledTimes(1);
    unmount();

    mockFetchProfile.mockResolvedValueOnce({ ...profileResponse, balance: 1500 });
    renderDashboard();
    await waitFor(() => expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('1,500'));
    expect(mockFetchProfile).toHaveBeenCalledTimes(2);
  });
});

describe('Edit Profile flow (AC-3/AC-4)', () => {
  it('AC-3: opens a pre-filled form with current stored values (empty optionals stay empty)', async () => {
    mockFetchProfile.mockResolvedValue(profileResponse);
    const user = userEvent.setup();
    renderDashboard();

    await screen.findByTestId('dashboard-email');
    await user.click(screen.getByTestId('edit-profile-button'));

    const form = await screen.findByTestId('edit-profile-form');
    expect(form).toBeInTheDocument();
    expect((screen.getByLabelText('Display Name') as HTMLInputElement).value).toBe('Demo Runner');
    expect((screen.getByLabelText('Gender') as HTMLSelectElement).value).toBe('Female');
    expect((screen.getByLabelText('Date of Birth') as HTMLInputElement).value).toBe('1990-05-15');
    expect((screen.getByLabelText(/Weight/) as HTMLInputElement).value).toBe('70');
    expect((screen.getByLabelText(/Height/) as HTMLInputElement).value).toBe('175');
    expect((screen.getByLabelText(/Weekly Running Goal/) as HTMLInputElement).value).toBe('25');
  });

  it('AC-3b: empty optional fields stay empty in the pre-filled form', async () => {
    mockFetchProfile.mockResolvedValue({
      ...profileResponse,
      user: { ...profileResponse.user, weight_kg: null, height_cm: null, weekly_goal_km: null },
    });
    const user = userEvent.setup();
    renderDashboard();

    await screen.findByTestId('dashboard-email');
    await user.click(screen.getByTestId('edit-profile-button'));
    await screen.findByTestId('edit-profile-form');
    expect((screen.getByLabelText(/Weight/) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Height/) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Weekly Running Goal/) as HTMLInputElement).value).toBe('');
  });

  it('AC-4: saves via the onboarding upsert (with id) and refetches the profile', async () => {
    mockFetchProfile
      .mockResolvedValueOnce(profileResponse)
      .mockResolvedValueOnce({
        ...profileResponse,
        user: { ...profileResponse.user, display_name: 'Renamed Runner' },
      });
    mockSubmitOnboarding.mockResolvedValue(apiUser({ display_name: 'Renamed Runner' }));
    const user = userEvent.setup();
    window.localStorage.setItem('user_id', '7');
    renderDashboard();

    await screen.findByTestId('dashboard-email');
    await user.click(screen.getByTestId('edit-profile-button'));
    await user.clear(screen.getByLabelText('Display Name'));
    await user.type(screen.getByLabelText('Display Name'), 'Renamed Runner');
    await user.click(screen.getByTestId('edit-profile-save'));

    await waitFor(() =>
      expect(mockSubmitOnboarding).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, displayName: 'Renamed Runner' }),
      ),
    );
    // AC-6: the profile is refetched after the save and shows the new name.
    await waitFor(() => expect(mockFetchProfile).toHaveBeenCalledTimes(2));
    await screen.findByTestId('dashboard-display-name');
    expect(screen.getByTestId('dashboard-display-name')).toHaveTextContent('Renamed Runner');
  });

  it('AC-4: blocks submission with the onboarding validation rules (empty Display Name)', async () => {
    mockFetchProfile.mockResolvedValue(profileResponse);
    const user = userEvent.setup();
    renderDashboard();

    await screen.findByTestId('dashboard-email');
    await user.click(screen.getByTestId('edit-profile-button'));
    await user.clear(screen.getByLabelText('Display Name'));
    await user.click(screen.getByTestId('edit-profile-save'));

    expect(await screen.findByTestId('edit-profile-errors')).toHaveTextContent('Display Name is required.');
    expect(mockSubmitOnboarding).not.toHaveBeenCalled();
  });

  it('AC-4: a failed save shows an error and keeps the form open (no silent data loss)', async () => {
    mockFetchProfile.mockResolvedValue(profileResponse);
    mockSubmitOnboarding.mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    renderDashboard();

    await screen.findByTestId('dashboard-email');
    await user.click(screen.getByTestId('edit-profile-button'));
    await user.clear(screen.getByLabelText('Display Name'));
    await user.type(screen.getByLabelText('Display Name'), 'Renamed Runner');
    await user.click(screen.getByTestId('edit-profile-save'));

    expect(await screen.findByTestId('edit-profile-errors')).toHaveTextContent(/Could not save your profile/i);
    expect(screen.getByTestId('edit-profile-form')).toBeInTheDocument();
  });
});

describe('Ledger/expiry formatting helpers (AC-7/AC-9)', () => {
  it('formatSignedDelta signs both directions and formats thousands', () => {
    expect(formatSignedDelta(250)).toBe('+250 PTS');
    expect(formatSignedDelta(-500)).toBe('-500 PTS');
    expect(formatSignedDelta(1250)).toBe('+1,250 PTS');
  });

  it('formatDatePart keeps the YYYY-MM-DD part of an ISO timestamp', async () => {
    const { formatDatePart } = await import('../api');
    expect(formatDatePart('2026-06-01T10:00:00.000Z')).toBe('2026-06-01');
  });
});
