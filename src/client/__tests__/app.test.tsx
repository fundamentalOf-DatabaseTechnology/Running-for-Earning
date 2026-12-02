import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { readIsOnboarded } from '../onboarding/storage';

// The App gate talks to the backend API through these modules; mock them so
// the gate logic itself is under test here (server integration is covered in
// server/test/onboarding.api.test.ts and server/test/auth.api.test.ts).
vi.mock('../onboarding/api', () => ({
  fetchUser: vi.fn(),
  submitOnboarding: vi.fn(),
}));
vi.mock('../auth/api', () => ({
  fetchCurrentUser: vi.fn(),
  logoutRequest: vi.fn(),
  loginRequest: vi.fn(),
  registerRequest: vi.fn(),
}));

import { fetchUser, submitOnboarding } from '../onboarding/api';
import { fetchCurrentUser, registerRequest } from '../auth/api';
const mockFetchUser = vi.mocked(fetchUser);
const mockSubmitOnboarding = vi.mocked(submitOnboarding);
const mockFetchCurrentUser = vi.mocked(fetchCurrentUser);
const mockRegisterRequest = vi.mocked(registerRequest);

const onboardedUser = {
  id: 7,
  display_name: 'Existing Runner',
  gender: 'Prefer not to say',
  date_of_birth: '1990-05-15',
  weight_kg: null,
  height_cm: null,
  weekly_goal_km: null,
  is_onboarded: true,
  balance: 300,
  created_at: '2024-01-01T00:00:00.000Z',
};

const freshUser = {
  id: 8,
  display_name: 'New Runner',
  gender: 'Male',
  date_of_birth: '1995-03-03',
  weight_kg: null,
  height_cm: null,
  weekly_goal_km: null,
  is_onboarded: false,
  balance: 0,
  created_at: '2024-01-01T00:00:00.000Z',
};

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  // KAN-4: the auth gate resolves the server-side session; the KAN-5 tests
  // below exercise the authenticated branch.
  mockFetchCurrentUser.mockResolvedValue({
    id: 7,
    display_name: 'Existing Runner',
    email: 'existing@runningrewards.test',
    is_onboarded: true,
  });
});

describe('App onboarding gate (AC-1, AC-2, AC-10, EC-1, EC-2)', () => {
  it('AC-1: a new user (is_onboarded=false) sees the onboarding flow immediately', async () => {
    window.localStorage.setItem('is_onboarded', 'false');
    window.localStorage.setItem('user_id', '8');
    mockFetchUser.mockResolvedValue(freshUser);

    render(<App />);

    expect(await screen.findByText('Track Runs')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-display-name')).not.toBeInTheDocument();
  });

  it('AC-2: an existing onboarded user bypasses onboarding and lands on the dashboard', async () => {
    window.localStorage.setItem('is_onboarded', 'true');
    window.localStorage.setItem('user_id', '7');
    mockFetchUser.mockResolvedValue(onboardedUser);

    render(<App />);

    expect(await screen.findByTestId('dashboard-display-name')).toHaveTextContent('Existing Runner');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
  });

  it('AC-10: completing onboarding posts to the API, sets the flag, and routes to the dashboard', async () => {
    window.localStorage.setItem('is_onboarded', 'false');
    window.localStorage.setItem('user_id', '8');
    mockFetchUser.mockResolvedValue(freshUser);
    mockSubmitOnboarding.mockResolvedValue({ ...freshUser, is_onboarded: true });

    const user = userEvent.setup();
    render(<App />);

    await screen.findByText('Track Runs');
    await user.click(screen.getByTestId('carousel-skip'));
    // The form is prefilled from the DB record; edit it like a real user.
    await user.clear(screen.getByLabelText('Display Name'));
    await user.type(screen.getByLabelText('Display Name'), 'Runner Two');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    fireEvent.change(screen.getByLabelText('Date of Birth'), {
      target: { value: '1995-03-03' },
    });
    await user.click(screen.getByTestId('profile-submit'));
    await user.click(screen.getByTestId('permissions-finish'));

    await screen.findByTestId('dashboard-display-name');
    expect(mockSubmitOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'Runner Two',
        gender: 'Prefer not to say',
        dateOfBirth: '1995-03-03',
      }),
    );
    expect(readIsOnboarded()).toBe(true);
    expect(window.localStorage.getItem('onboarding_step')).toBeNull();
  });

  it('AC-12: the dashboard renders the API-computed balance (a fresh completed user sees 250 PTS)', async () => {
    window.localStorage.setItem('is_onboarded', 'false');
    window.localStorage.setItem('user_id', '8');
    mockFetchUser.mockResolvedValue(freshUser); // balance 0 pre-completion
    mockSubmitOnboarding.mockResolvedValue({ ...freshUser, is_onboarded: true, balance: 250 });

    const user = userEvent.setup();
    render(<App />);

    await screen.findByText('Track Runs');
    await user.click(screen.getByTestId('carousel-skip'));
    await user.clear(screen.getByLabelText('Display Name'));
    await user.type(screen.getByLabelText('Display Name'), 'Fresh Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    fireEvent.change(screen.getByLabelText('Date of Birth'), {
      target: { value: '1995-03-03' },
    });
    await user.click(screen.getByTestId('profile-submit'));
    await user.click(screen.getByTestId('permissions-finish'));

    // Balance comes from the API response (ledger sum), never hardcoded.
    await screen.findByTestId('dashboard-point-balance');
    expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('250');
  });

  it('EC-1: an abandoned onboarding resumes at the step where it was left', async () => {
    window.localStorage.setItem('is_onboarded', 'false');
    window.localStorage.setItem('user_id', '8');
    window.localStorage.setItem('onboarding_step', 'profile');
    mockFetchUser.mockResolvedValue(freshUser);

    render(<App />);

    // Resumes at the profile form, not the carousel, and prefills the profile.
    expect(await screen.findByLabelText('Display Name')).toHaveValue('New Runner');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
  });

  it('AC-2 (regression, D1): completing onboarding persists the user id; a relaunch shows the dashboard, not onboarding, and never POSTs twice', async () => {
    // Registered user (live session), NO user_id pre-seeded in localStorage —
    // exercises the real completion-to-relaunch transition end to end.
    mockFetchCurrentUser.mockResolvedValue({
      id: 8,
      display_name: '',
      email: 'new@runningrewards.test',
      is_onboarded: false,
    });
    mockFetchUser.mockResolvedValue(freshUser); // DB row: is_onboarded=false pre-completion
    mockSubmitOnboarding.mockResolvedValue({ ...freshUser, is_onboarded: true, balance: 250 });

    const user = userEvent.setup();
    const firstLaunch = render(<App />);

    // Complete onboarding.
    await screen.findByText('Track Runs');
    await user.click(screen.getByTestId('carousel-skip'));
    await user.clear(screen.getByLabelText('Display Name'));
    await user.type(screen.getByLabelText('Display Name'), 'Runner Two');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    fireEvent.change(screen.getByLabelText('Date of Birth'), {
      target: { value: '1995-03-03' },
    });
    await user.click(screen.getByTestId('profile-submit'));
    await user.click(screen.getByTestId('permissions-finish'));
    await screen.findByTestId('dashboard-display-name');

    // The returned DB id is now cached for the next launch; the POST carried it.
    expect(mockSubmitOnboarding).toHaveBeenCalledTimes(1);
    expect(mockSubmitOnboarding).toHaveBeenCalledWith(expect.objectContaining({ id: 8 }));
    expect(window.localStorage.getItem('user_id')).toBe('8');
    expect(readIsOnboarded()).toBe(true);

    // Relaunch: onboarded users bypass onboarding entirely; no duplicate POST.
    firstLaunch.unmount();
    mockFetchCurrentUser.mockResolvedValue({
      id: 8,
      display_name: 'Runner Two',
      email: 'new@runningrewards.test',
      is_onboarded: true,
    });
    mockFetchUser.mockResolvedValue({ ...freshUser, is_onboarded: true, display_name: 'Runner Two' });
    render(<App />);
    await screen.findByTestId('dashboard-display-name');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
    expect(mockFetchUser).toHaveBeenCalledWith(8);
    expect(mockSubmitOnboarding).toHaveBeenCalledTimes(1);
  });

  it('EC-1: a typed profile draft survives a relaunch mid-form (draft persistence)', async () => {
    // Registered user (live session, is_onboarded=false): gate shows onboarding.
    mockFetchCurrentUser.mockResolvedValue({
      id: 8,
      display_name: '',
      email: 'new@runningrewards.test',
      is_onboarded: false,
    });
    mockFetchUser.mockResolvedValue(freshUser);
    const user = userEvent.setup();
    const firstLaunch = render(<App />);

    await screen.findByText('Track Runs');
    await user.click(screen.getByTestId('carousel-skip'));
    await user.clear(screen.getByLabelText('Display Name'));
    await user.type(screen.getByLabelText('Display Name'), 'Draft Runner');
    await user.type(screen.getByLabelText('Weekly Running Goal (optional)'), '30');
    firstLaunch.unmount(); // abandon mid-form

    // Relaunch: resumes at the profile step with the typed draft restored.
    render(<App />);
    expect(await screen.findByLabelText('Display Name')).toHaveValue('Draft Runner');
    expect(screen.getByLabelText('Weekly Running Goal (optional)')).toHaveValue('30');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
  });

  it('EC-2: abandoning before submitting the profile form leaves is_onboarded false', async () => {
    window.localStorage.setItem('is_onboarded', 'false');
    window.localStorage.setItem('user_id', '8');
    mockFetchUser.mockResolvedValue(freshUser);

    const { unmount } = render(<App />);
    await screen.findByText('Track Runs');
    await userEvent.setup().click(screen.getByTestId('carousel-skip'));
    unmount(); // user abandons mid-form

    expect(readIsOnboarded()).toBe(false);
    expect(window.localStorage.getItem('is_onboarded')).not.toBe('true');
    expect(mockSubmitOnboarding).not.toHaveBeenCalled();

    // Relaunch resumes onboarding (EC-1), not the dashboard.
    render(<App />);
    await waitFor(() => expect(screen.getByLabelText('Display Name')).toBeInTheDocument());
    expect(screen.queryByTestId('dashboard-display-name')).not.toBeInTheDocument();
  });

  it('hides the site navbar during onboarding; the flow card shows its own dark top bar (design)', async () => {
    window.localStorage.setItem('is_onboarded', 'false');
    window.localStorage.setItem('user_id', '8');
    mockFetchUser.mockResolvedValue(freshUser);

    render(<App />);
    await screen.findByText('Track Runs');
    // StrideRewards onboarding (main integration): the site navbar is
    // REPLACED by the in-card dark top bar, which carries the KAN-4 brand
    // and the nav placeholders appear only on authenticated dashboard screens.
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument();
    expect(screen.getByTestId('ob-stage-label')).toHaveTextContent('Step 1 of 3');
    expect(screen.getByText('First-Time Runner Setup')).toBeInTheDocument();
    expect(screen.getByText('is_onboarded = false')).toBeInTheDocument();
    // Progress bar starts at ~33% for stage 1.
    expect(screen.getByTestId('ob-progress-fill').style.width).toMatch(/^33(\.\d+)?%$/);
  });

  it('marks the Dashboard sidebar nav item active while the dashboard is shown (AC-2)', async () => {
    window.localStorage.setItem('is_onboarded', 'true');
    window.localStorage.setItem('user_id', '7');
    mockFetchUser.mockResolvedValue(onboardedUser);

    render(<App />);
    await screen.findByTestId('dashboard-display-name');
    // Mockup VIEW 3 shell: the desktop sidebar "Dashboard & Ledger" item
    // carries the active state (indigo-600 bg via .is-active).
    expect(screen.getByTestId('nav-dashboard')).toHaveClass('is-active');
    expect(screen.getByTestId('sidebar-balance-value')).toHaveTextContent('300');
  });
});

describe('App auth gate (KAN-4 / US-01, AC-6)', () => {
  it('shows the login form when there is no valid session', async () => {
    mockFetchCurrentUser.mockResolvedValue(null);
    render(<App />);
    expect(await screen.findByTestId('login-form')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-display-name')).not.toBeInTheDocument();
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
  });

  it('blocks authenticated views when the session check fails (fail closed)', async () => {
    mockFetchCurrentUser.mockRejectedValue(new Error('network down'));
    render(<App />);
    expect(await screen.findByTestId('login-form')).toBeInTheDocument();
  });

  it('returns to the login form after logging out (AC-6)', async () => {
    window.localStorage.setItem('is_onboarded', 'true');
    window.localStorage.setItem('user_id', '7');
    mockFetchUser.mockResolvedValue(onboardedUser);

    const user = userEvent.setup();
    render(<App />);
    await screen.findByTestId('dashboard-display-name');

    await user.click(screen.getByTestId('logout-button'));
    expect(await screen.findByTestId('login-form')).toBeInTheDocument();
  });

  it('AC-9: registering routes a first-time runner straight into onboarding', async () => {
    mockFetchCurrentUser.mockResolvedValue(null); // anonymous
    mockRegisterRequest.mockResolvedValue({
      ok: true,
      status: 201,
      error: null,
      fieldErrors: null,
      user: { id: 42, display_name: '', email: 'new.runner@test.dev', is_onboarded: false },
    });
    mockFetchUser.mockResolvedValue(freshUser); // is_onboarded = false

    const user = userEvent.setup();
    render(<App />);
    await screen.findByTestId('login-form');

    await user.click(screen.getByTestId('auth-tab-register'));
    await user.type(screen.getByLabelText('Email Address'), 'new.runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'Str0ngPass');
    await user.click(screen.getByTestId('login-submit'));

    // Lands in the KAN-5 onboarding flow (never the dashboard) and the
    // registered row id is cached so onboarding upserts the same row.
    expect(await screen.findByText('Track Runs')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-display-name')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('user_id')).toBe('42');
    expect(readIsOnboarded()).toBe(false);
    expect(mockRegisterRequest).toHaveBeenCalledWith('new.runner@test.dev', 'Str0ngPass');
  });

  it('AC-11: the navbar brand reads "Running & Earning" on authenticated screens', async () => {
    window.localStorage.setItem('is_onboarded', 'true');
    window.localStorage.setItem('user_id', '7');
    mockFetchUser.mockResolvedValue(onboardedUser);

    render(<App />);
    await screen.findByTestId('dashboard-display-name');
    // Brand appears in both the desktop sidebar and the mobile header.
    expect(screen.getAllByText('Running & Earning').length).toBeGreaterThan(0);
  });
});

describe('KAN-4+KAN-5 integration regression (duplicate-user bug)', () => {
  it('T1: completing onboarding after auth submits the registered id; re-auth lands on the dashboard (no duplicate)', async () => {
    // Registration/auth success cached user id 7 (registered row, not yet onboarded).
    mockFetchCurrentUser.mockResolvedValue({
      id: 7,
      display_name: '',
      email: 'registered@test.dev',
      is_onboarded: false,
    });
    mockFetchUser.mockResolvedValue(freshUser); // gate: is_onboarded=false -> onboarding
    mockSubmitOnboarding.mockResolvedValue({ ...freshUser, id: 7, is_onboarded: true, balance: 250 });

    const user = userEvent.setup();
    const firstLaunch = render(<App />);
    await screen.findByText('Track Runs');
    await user.click(screen.getByTestId('carousel-skip'));
    await user.clear(screen.getByLabelText('Display Name'));
    await user.type(screen.getByLabelText('Display Name'), 'Registered Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1995-03-03' } });
    await user.click(screen.getByTestId('profile-submit'));
    await user.click(screen.getByTestId('permissions-finish'));
    await screen.findByTestId('dashboard-display-name');

    // The POST must carry the registered row's id (upsert, not duplicate INSERT).
    expect(mockSubmitOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7, displayName: 'Registered Runner' }),
    );

    // Re-auth with the same account: dashboard, never onboarding again.
    firstLaunch.unmount();
    mockFetchCurrentUser.mockResolvedValue({
      id: 7,
      display_name: 'Registered Runner',
      email: 'registered@test.dev',
      is_onboarded: true,
    });
    mockFetchUser.mockResolvedValue({ ...freshUser, id: 7, is_onboarded: true, display_name: 'Registered Runner' });
    render(<App />);
    await screen.findByTestId('dashboard-display-name');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
    expect(mockSubmitOnboarding).toHaveBeenCalledTimes(1); // no duplicate POST/INSERT
  });

  it('T2: a live session with EMPTY localStorage lands on the dashboard directly (session is the identity fallback)', async () => {
    // Fresh browser / cleared localStorage, but the session cookie is alive.
    mockFetchCurrentUser.mockResolvedValue({
      id: 7,
      display_name: 'Existing Runner',
      email: 'existing@runningrewards.test',
      is_onboarded: true,
    });
    mockFetchUser.mockResolvedValue(onboardedUser);
    // window.localStorage is already cleared by beforeEach — no user_id, no flags.

    render(<App />);
    await screen.findByTestId('dashboard-display-name');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
  });
});
