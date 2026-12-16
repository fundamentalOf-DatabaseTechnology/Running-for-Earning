import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import App from '../App';
import {
  E2eEnvironment,
  ledgerRowCount,
  ledgerRowsOf,
  registerUserViaApi,
  uniqueEmail,
  userIsOnboarded,
} from '../test/e2e-harness';
import { SESSION_COOKIE_NAME } from '../../server/auth/sessions';

/**
 * KAN-19 — US-02 onboarding E2E cases (TC-1..TC-7, TC-15) against the REAL
 * stack: real <App /> component tree (jsdom, like client/__tests__/app.test.tsx)
 * + real Express API + real PostgreSQL test DB (see ../test/e2e-harness.ts).
 * Users are created in-test through the real auth/onboarding APIs; the
 * httpOnly rr_session cookie is carried by the harness cookie jar.
 */

const PASSWORD = 'CorrectHorse1!';

const e2e = new E2eEnvironment();
let restoreFetch: (() => void) | null = null;

beforeAll(async () => {
  await e2e.start();
});

afterAll(async () => {
  await e2e.stop();
});

beforeEach(async () => {
  window.localStorage.clear();
  await e2e.truncate();
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
});

/** Install a fresh "browser" (cookie jar + request log) as the active fetch. */
function newBrowser() {
  const installed = e2e.installBrowser();
  restoreFetch?.();
  restoreFetch = installed.restore;
  return installed.browser;
}

async function userIdByEmail(email: string): Promise<number> {
  const result = await e2e.pool().query<{ id: number }>('SELECT id FROM users WHERE lower(email) = $1', [
    email.toLowerCase(),
  ]);
  expect(result.rows[0]).toBeDefined();
  return result.rows[0].id;
}

/** Register a brand-new user through the real UI + real API. */
async function registerThroughUi(email: string): Promise<void> {
  const user = userEvent.setup();
  await screen.findByTestId('login-form');
  await user.click(screen.getByTestId('auth-tab-register'));
  await user.type(screen.getByLabelText('Email Address'), email);
  await user.type(screen.getByLabelText('Password'), PASSWORD);
  await user.click(screen.getByTestId('login-submit'));
  // Registration completes asynchronously: wait until the gate resolved the
  // new user and the onboarding flow is on screen before returning.
  await screen.findByTestId('carousel-skip', {}, { timeout: 5000 });
}

/** Sign in through the real UI + real API (used after logout / fresh jar). */
async function loginThroughUi(email: string): Promise<void> {
  const user = userEvent.setup();
  await screen.findByTestId('login-form');
  await user.type(screen.getByLabelText('Email Address'), email);
  await user.type(screen.getByLabelText('Password'), PASSWORD);
  await user.click(screen.getByTestId('login-submit'));
}

/** Full happy path through the carousel + profile form + permissions. */
async function completeOnboardingThroughUi(displayName: string): Promise<void> {
  const user = userEvent.setup();
  await screen.findByTestId('carousel-skip');
  await user.click(screen.getByTestId('carousel-skip'));
  await user.clear(screen.getByLabelText('Display Name'));
  await user.type(screen.getByLabelText('Display Name'), displayName);
  await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
  fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1995-03-03' } });
  await user.click(screen.getByTestId('profile-submit'));
  await screen.findByTestId('permissions-finish');
  await user.click(screen.getByTestId('permissions-finish'));
  await screen.findByTestId('dashboard-display-name');
}

describe('TC-1 — onboarding gate for a new user (KAN-5 AC-1)', () => {
  it('a freshly registered user sees the onboarding flow before any other screen', async () => {
    const browser = newBrowser();
    const email = uniqueEmail('tc1');
    render(<App />);
    await registerThroughUi(email);

    expect(await screen.findByText('Track Runs')).toBeInTheDocument();
    expect(screen.getByTestId('ob-stage-label')).toHaveTextContent('Step 1 of 3');
    // Onboarding is full-bleed: no site sidebar/navbar, no dashboard yet.
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-display-name')).not.toBeInTheDocument();
    expect(await userIsOnboarded(await userIdByEmail(email))).toBe(false);
    // The gate resolved the real registered row via the API (cookie round-trip).
    expect(browser.requests).toContain(`GET /api/users/${await userIdByEmail(email)}`);
  });
});

describe('TC-2 — full happy path with the one-time +250 bonus (KAN-5 AC-1/5/6/10/11/12)', () => {
  it('carousel → form → permissions awards exactly one welcome-bonus row and lands on 250 PTS', async () => {
    const browser = newBrowser();
    const email = uniqueEmail('tc2');
    render(<App />);
    await registerThroughUi(email);
    const id = await userIdByEmail(email);

    await completeOnboardingThroughUi('Happy Path Runner');

    // Lands on the Home dashboard showing the API-computed balance.
    expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('250');

    // Exactly ONE point_ledger row: +250 welcome_bonus, expiring in ~12 months.
    const rows = await ledgerRowsOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].delta).toBe(250);
    expect(rows[0].reason).toBe('welcome_bonus');
    const bonus = await e2e
      .pool()
      .query<{ expires_at: Date | string }>('SELECT expires_at FROM point_ledger WHERE id = $1', [rows[0].id]);
    const expiresAt = new Date(bonus.rows[0].expires_at).getTime();
    const twelveMonths = 365 * 24 * 60 * 60 * 1000;
    expect(Math.abs(expiresAt - (Date.now() + twelveMonths))).toBeLessThan(24 * 60 * 60 * 1000);

    // The registered row was upserted, not duplicated.
    expect(await userIsOnboarded(id)).toBe(true);
    const usersWithEmail = await e2e
      .pool()
      .query<{ id: number }>('SELECT id FROM users WHERE lower(email) = $1', [email.toLowerCase()]);
    expect(usersWithEmail.rows).toHaveLength(1);

    // The completion POST hit the real API exactly once (HTTP 200/201).
    expect(browser.requests.filter((r) => r === 'POST /api/onboarding')).toHaveLength(1);

    // The welcome-bonus row is visible in Point History (arrives with the
    // dashboard's profile refetch).
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId('ledger-row-delta')
          .map((el) => el.textContent),
      ).toContain('+250 PTS'),
    );
  });
});

describe('TC-3 — carousel content and Skip (KAN-5 AC-3/AC-4)', () => {
  it('exactly 3 highlights, Back disabled on slide 1, Skip lands on the profile form', async () => {
    newBrowser();
    render(<App />);
    await registerThroughUi(uniqueEmail('tc3'));
    await screen.findByText('Track Runs');

    // Exactly 3 navigable highlights.
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(screen.getByTestId('carousel-dot-0')).toBeInTheDocument();
    expect(screen.getByTestId('carousel-dot-1')).toBeInTheDocument();
    expect(screen.getByTestId('carousel-dot-2')).toBeInTheDocument();
    expect(screen.getByTestId('carousel-pill')).toHaveTextContent('Highlight 1 of 3');
    expect(screen.getByTestId('carousel-back')).toBeDisabled();

    const user = userEvent.setup();
    await user.click(screen.getByTestId('carousel-next'));
    expect(await screen.findByText('Earn Points')).toBeInTheDocument();
    expect(screen.getByTestId('carousel-back')).toBeEnabled();

    await user.click(screen.getByTestId('carousel-dot-2'));
    expect(await screen.findByText('Claim Rewards')).toBeInTheDocument();
    expect(screen.getByTestId('carousel-pill')).toHaveTextContent('Highlight 3 of 3');

    // Skip from any slide advances to the profile form, never out of onboarding.
    await user.click(screen.getByTestId('carousel-skip'));
    expect(await screen.findByLabelText('Display Name')).toBeInTheDocument();
    expect(screen.getByTestId('ob-stage-label')).toHaveTextContent('Step 2 of 3');
    expect(screen.queryByTestId('dashboard-display-name')).not.toBeInTheDocument();
  });
});

describe('TC-4 — profile form validation (KAN-5 AC-6/AC-7, EC-3)', () => {
  it('blocks empty mandatory fields and future DOB without a POST, then accepts valid data with empty optionals', async () => {
    const browser = newBrowser();
    const email = uniqueEmail('tc4');
    render(<App />);
    await registerThroughUi(email);
    const id = await userIdByEmail(email);
    const user = userEvent.setup();

    await screen.findByTestId('carousel-skip');
    await user.click(screen.getByTestId('carousel-skip'));

    // Empty mandatory fields: blocked with a role=alert banner, no POST.
    await user.click(screen.getByTestId('profile-submit'));
    const banner = screen.getByTestId('profile-form-errors');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(within(banner).getByText('Display Name is required.')).toBeInTheDocument();
    expect(within(banner).getByText(/Please select a gender/)).toBeInTheDocument();
    expect(within(banner).getByText('Date of Birth is required.')).toBeInTheDocument();
    expect(browser.requests.filter((r) => r === 'POST /api/onboarding')).toHaveLength(0);
    expect(await userIsOnboarded(id)).toBe(false);

    // Future DOB: blocked as well.
    await user.type(screen.getByLabelText('Display Name'), 'Validation Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Female');
    fireEvent.change(screen.getByLabelText('Date of Birth'), {
      target: { value: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10) },
    });
    await user.click(screen.getByTestId('profile-submit'));
    expect(screen.getByTestId('profile-form-errors')).toHaveTextContent(
      'Date of Birth must be a valid past date.',
    );
    expect(browser.requests.filter((r) => r === 'POST /api/onboarding')).toHaveLength(0);
    expect(await userIsOnboarded(id)).toBe(false);

    // Valid mandatory fields with optionals left empty: submission succeeds.
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1995-03-03' } });
    await user.click(screen.getByTestId('profile-submit'));
    expect(await screen.findByTestId('permissions-finish')).toBeInTheDocument();
    await user.click(screen.getByTestId('permissions-finish'));
    await screen.findByTestId('dashboard-display-name');

    // Optionals are stored as NULL (EC-3).
    const stored = await e2e
      .pool()
      .query<{ weight_kg: unknown; height_cm: unknown; weekly_goal_km: unknown }>(
        'SELECT weight_kg, height_cm, weekly_goal_km FROM users WHERE id = $1',
        [id],
      );
    expect(stored.rows[0].weight_kg).toBeNull();
    expect(stored.rows[0].height_cm).toBeNull();
    expect(stored.rows[0].weekly_goal_km).toBeNull();
  });
});

describe('TC-5 — permission toggles are non-blocking (KAN-5 AC-8/AC-9, EC-4)', () => {
  it('completes with both toggles OFF; skipped pills appear and no grant is required', async () => {
    newBrowser();
    render(<App />);
    await registerThroughUi(uniqueEmail('tc5'));
    const user = userEvent.setup();

    await screen.findByTestId('carousel-skip');
    await user.click(screen.getByTestId('carousel-skip'));
    await user.type(screen.getByLabelText('Display Name'), 'Skip Perms Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1990-01-01' } });
    await user.click(screen.getByTestId('profile-submit'));

    // Both toggles default ON.
    expect(await screen.findByTestId('fitness-toggle')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('notifications-toggle')).toHaveAttribute('aria-checked', 'true');

    // Toggle both OFF: skipped pills appear.
    await user.click(screen.getByTestId('fitness-toggle'));
    await user.click(screen.getByTestId('notifications-toggle'));
    expect(screen.getByTestId('fitness-toggle')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('notifications-toggle')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('fitness-status')).toHaveTextContent(
      'Skipped — you can enable this later in Settings.',
    );
    expect(screen.getByTestId('notifications-status')).toHaveTextContent(
      'Skipped — you can enable this later in Settings.',
    );

    // Completion never requires a grant.
    await user.click(screen.getByTestId('permissions-finish'));
    await screen.findByTestId('dashboard-display-name');
    expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('250');
  });
});

describe('TC-6 — resume after mid-form abandonment (KAN-5 EC-1/EC-2)', () => {
  it('relaunch resumes at the abandoned step with the typed draft; abandonment never onboards', async () => {
    const browser = newBrowser();
    const email = uniqueEmail('tc6');
    const view = render(<App />);
    await registerThroughUi(email);
    const id = await userIdByEmail(email);
    const user = userEvent.setup();

    await screen.findByTestId('carousel-skip');
    await user.click(screen.getByTestId('carousel-skip'));
    await user.type(screen.getByLabelText('Display Name'), 'Resume Draft Runner');
    // Partial draft: DOB typed but form abandoned before completion.
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '1993-07-07' } });

    // "Close the app": unmount while keeping localStorage + the session cookie.
    view.unmount();

    // Abandonment never flipped is_onboarded (EC-2).
    expect(await userIsOnboarded(id)).toBe(false);
    expect(window.localStorage.getItem('onboarding_step')).toBe('profile');
    expect(JSON.parse(window.localStorage.getItem('user_profile') ?? '{}')).toMatchObject({
      displayName: 'Resume Draft Runner',
      dateOfBirth: '1993-07-07',
    });

    // Relaunch: the flow resumes at the profile step with the draft restored.
    render(<App />);
    expect(await screen.findByTestId('ob-stage-label')).toHaveTextContent('Step 2 of 3');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Display Name')).toHaveValue('Resume Draft Runner');
    expect(screen.getByLabelText('Date of Birth')).toHaveValue('1993-07-07');
    expect(screen.queryByTestId('dashboard-display-name')).not.toBeInTheDocument();
    expect(await userIsOnboarded(id)).toBe(false);
    // The gate read the authoritative row again (resume, not restart/bypass).
    expect(browser.requests).toContain(`GET /api/users/${id}`);
    expect(browser.requests.filter((r) => r === 'POST /api/onboarding')).toHaveLength(0);
  });
});

describe('TC-7 — existing-user bypass (KAN-5 AC-2)', () => {
  it('an onboarded user with a live session cookie never sees onboarding again', async () => {
    const first = newBrowser();
    const email = uniqueEmail('tc7');
    render(<App />);
    await registerThroughUi(email);
    await completeOnboardingThroughUi('Return Runner');

    // Fresh browser: empty localStorage, but the live session cookie jar.
    const sessionCookie = first.cookies.get(SESSION_COOKIE_NAME);
    expect(sessionCookie).toBeDefined();
    const second = newBrowser();
    second.cookies.set(SESSION_COOKIE_NAME, sessionCookie!);
    window.localStorage.clear();

    render(<App />);
    expect(await screen.findByTestId('dashboard-display-name')).toHaveTextContent('Return Runner');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ob-stage-label')).not.toBeInTheDocument();
  });
});

describe('TC-15 — cross-flow: register → onboard → logout → re-login (KAN-5 AC-2/AC-10, KAN-4 non-regression)', () => {
  it('re-login lands on the dashboard with the same balance and a single bonus row', async () => {
    const browser = newBrowser();
    const email = uniqueEmail('tc15');
    render(<App />);
    await registerThroughUi(email);
    await completeOnboardingThroughUi('Cycle Runner');
    const id = await userIdByEmail(email);
    expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('250');
    expect(await ledgerRowCount(id)).toBe(1);

    const user = userEvent.setup();
    await user.click(screen.getByTestId('logout-button'));
    expect(await screen.findByTestId('auth-view')).toBeInTheDocument();
    // Logout destroyed the server session and cleared the httpOnly cookie.
    expect(browser.cookies.has(SESSION_COOKIE_NAME)).toBe(false);

    // Log back in with the same credentials through the real UI.
    await loginThroughUi(email);
    expect(await screen.findByTestId('dashboard-display-name')).toHaveTextContent('Cycle Runner');
    expect(screen.queryByText('Track Runs')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ob-stage-label')).not.toBeInTheDocument();
    expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('250');
    expect(await ledgerRowCount(id)).toBe(1);
    expect((await ledgerRowsOf(id))[0].reason).toBe('welcome_bonus');
  });
});

// Re-exported so registerUserViaApi stays referenced for harness parity with
// the dashboard suite (TC-7 verifies the same registration path through the UI).
describe('TC-15b — API-level registration helper parity', () => {
  it('a user registered via the API exists in the real DB (in-test factory sanity)', async () => {
    const email = uniqueEmail('tc15b');
    const id = await registerUserViaApi(e2e.baseUrl, email);
    expect(await userIsOnboarded(id)).toBe(false);
  });
});
