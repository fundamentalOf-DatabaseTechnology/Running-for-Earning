import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import App from '../App';
import {
  E2eEnvironment,
  createOnboardedUser,
  daysFromNow,
  loginBrowser,
  insertLedgerRow,
  insertRewardItem,
  ledgerRowsOf,
  redeemViaApi,
  uniqueEmail,
} from '../test/e2e-harness';

/**
 * KAN-19 — US-03 profile/balance/ledger/expiry E2E cases (TC-8..TC-12,
 * TC-14) against the REAL stack: real <App /> component tree + real Express
 * API + real PostgreSQL test DB (see ../test/e2e-harness.ts). Ledger rows
 * and the redemption of TC-10 are exercised through the real API/DB; the
 * only induced fault (TC-14b) is a genuine network failure on the profile
 * read, which is the EC-2 scenario the truthful-empty-state design covers.
 */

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

function newBrowser() {
  const installed = e2e.installBrowser();
  restoreFetch?.();
  restoreFetch = installed.restore;
  return installed.browser;
}

describe('TC-8 — profile view (KAN-6 AC-1/AC-2, D3/D4)', () => {
  it('shows avatar initial, display name, API email, stored fields, Edit Profile and the 0% goal placeholder', async () => {
    const email = uniqueEmail('tc8');
    await createOnboardedUser(e2e.baseUrl, email, {
      displayName: 'Vera Runner',
      gender: 'Female',
      weightKg: 68.5,
      heightCm: 175,
      weeklyGoalKm: 20,
    });
    newBrowser();
    await loginBrowser(e2e.baseUrl, email);
    const { container } = render(<App />);

    expect(await screen.findByTestId('dashboard-display-name')).toHaveTextContent('Vera Runner');
    // D4: initial-letter avatar.
    expect(container.querySelector('.avatar')).toHaveTextContent('V');
    // AC-2: the email row comes from the API (arrives with the profile refetch).
    await waitFor(() => expect(screen.getByTestId('dashboard-email')).toHaveTextContent(email));
    expect(screen.getByTestId('dashboard-gender')).toHaveTextContent('Female');
    expect(screen.getByTestId('dashboard-date-of-birth')).toHaveTextContent('1992-03-03');
    expect(screen.getByTestId('dashboard-weight')).toHaveTextContent('68.5');
    expect(screen.getByTestId('dashboard-height')).toHaveTextContent('175');
    expect(screen.getByTestId('dashboard-weekly-goal')).toHaveTextContent('20');
    // AC-1/AC-3: the Edit Profile affordance.
    expect(screen.getByTestId('edit-profile-button')).toBeInTheDocument();
    // D3: weekly-goal progress is a 0% placeholder — the fill bar carries no
    // inline progress width (rendered at 0% by CSS) and the hint reflects it.
    const goalFill = container.querySelector<HTMLElement>('.goal-fill');
    expect(goalFill).not.toBeNull();
    expect(goalFill!.style.width).toBe('');
    expect(container.querySelector('.goal-hint')).toHaveTextContent(
      'Goal set: 20 — progress starts with your first tracked run.',
    );
  });
});

describe('TC-9 — Edit Profile round-trip without a second bonus (KAN-6 AC-3/AC-4)', () => {
  it('pre-fills all fields, persists changes, and keeps ledger/balance unchanged', async () => {
    const browser = newBrowser();
    const email = uniqueEmail('tc9');
    const id = await createOnboardedUser(e2e.baseUrl, email, { displayName: 'Edit Runner' });
    render(<App />);
    // Sign in through the real UI (as a real user would) so the app caches
    // the DB user id exactly like the production login flow does — the Edit
    // Profile save sends that cached id to the onboarding upsert.
    const login = userEvent.setup();
    await login.type(await screen.findByLabelText('Email Address'), email);
    await login.type(screen.getByLabelText('Password'), 'CorrectHorse1!');
    await login.click(screen.getByTestId('login-submit'));
    await screen.findByTestId('dashboard-display-name');

    await login.click(screen.getByTestId('edit-profile-button'));
    const form = screen.getByTestId('edit-profile-form');
    // AC-3: all fields pre-filled; empty optionals stay empty.
    expect(within(form).getByLabelText('Display Name')).toHaveValue('Edit Runner');
    expect(within(form).getByLabelText('Gender')).toHaveValue('Female');
    expect(within(form).getByLabelText('Date of Birth')).toHaveValue('1992-03-03');
    expect(within(form).getByLabelText(/^Weight/)).toHaveValue('');
    expect(within(form).getByLabelText(/^Height/)).toHaveValue('');
    expect(within(form).getByLabelText(/^Weekly Running Goal/)).toHaveValue('');
    await waitFor(() => expect(within(form).getByLabelText('Email')).toHaveValue(email));
    expect(browser.requests.filter((r) => r === 'POST /api/onboarding')).toHaveLength(0);

    // Modify a field and save.
    await login.clear(within(form).getByLabelText('Display Name'));
    await login.type(within(form).getByLabelText('Display Name'), 'Renamed Runner');
    await login.type(within(form).getByLabelText(/^Weight/), '70.5');
    await login.click(screen.getByTestId('edit-profile-save'));

    // The dashboard refetched and reflects the saved values (the Home view
    // first re-renders with the pre-save state, then the refetch applies).
    await screen.findByTestId('dashboard-display-name');
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-display-name')).toHaveTextContent('Renamed Runner');
      expect(screen.getByTestId('dashboard-weight')).toHaveTextContent('70.5');
    });

    // AC-4 + KAN-5 AC-11 non-regression: is_onboarded stays true, exactly one
    // welcome-bonus row, balance and ledger row count unchanged.
    expect(browser.requests.filter((r) => r === 'POST /api/onboarding')).toHaveLength(1);
    const rows = await ledgerRowsOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ delta: 250, reason: 'welcome_bonus' });
    expect(screen.getByTestId('dashboard-point-balance')).toHaveTextContent('250');
  });
});

describe('TC-10 — balance display and real-time refresh (KAN-6 AC-5/AC-6, EC-3)', () => {
  it('renders the signed SUM as "1,250 PTS" and refreshes after a real redemption', async () => {
    const email = uniqueEmail('tc10');
    const id = await createOnboardedUser(e2e.baseUrl, email);
    // Replace the ledger with mixed-sign rows: 1000 + 500 - 250 = 1,250.
    await e2e.pool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);
    await insertLedgerRow(id, 1000, 'run_credit morning');
    await insertLedgerRow(id, 500, 'run_credit evening');
    await insertLedgerRow(id, -250, 'redemption');

    newBrowser();
    await loginBrowser(e2e.baseUrl, email);
    render(<App />);
    expect(await screen.findByTestId('dashboard-point-balance')).toHaveTextContent('1,250');
    expect(screen.getByTestId('sidebar-balance-value')).toHaveTextContent('1,250');

    // Ledger-changing action through the real redemption API (−200 row).
    const itemId = await insertRewardItem('e2e-tc10', 200);
    await redeemViaApi(e2e.baseUrl, itemId, `e2e-tc10-${Date.now()}`);

    // Re-enter the dashboard: the refetch shows the new SUM, never a stale value.
    cleanup();
    render(<App />);
    expect(await screen.findByTestId('dashboard-point-balance')).toHaveTextContent('1,050');
    expect(screen.getByTestId('sidebar-balance-value')).toHaveTextContent('1,050');
    expect(screen.getByTestId('dashboard-point-balance')).not.toHaveTextContent('1,250');
  });
});

describe('TC-11 — ledger history (KAN-6 AC-7/AC-8)', () => {
  it('renders newest-first signed rows for the session owner only', async () => {
    const emailA = uniqueEmail('tc11a');
    const userA = await createOnboardedUser(e2e.baseUrl, emailA, { displayName: 'Owner Runner' });
    const userB = await createOnboardedUser(e2e.baseUrl, uniqueEmail('tc11b'), {
      displayName: 'Foreign Runner',
    });
    await e2e.pool().query('DELETE FROM point_ledger WHERE user_id = ANY($1)', [[userA, userB]]);
    const now = Date.now();
    await insertLedgerRow(userA, 250, 'run_credit oldest', { createdAt: new Date(now - 3 * 86400000) });
    await insertLedgerRow(userA, -500, 'redemption middle', { createdAt: new Date(now - 2 * 86400000) });
    await insertLedgerRow(userA, 250, 'run_credit newest', { createdAt: new Date(now - 1 * 86400000) });
    await insertLedgerRow(userB, 999, 'foreign_user_row');

    newBrowser();
    // Sign the fresh browser in through the real API (cookie-jar round-trip).
    await loginBrowser(e2e.baseUrl, emailA);
    render(<App />);
    await screen.findByTestId('dashboard-display-name');
    await screen.findByTestId('ledger-history', {}, { timeout: 5000 });

    // Newest first, each with signed delta, reason and date.
    const reasons = screen
      .getAllByTestId('ledger-row')
      .map((row) => within(row).getByText(/run_credit|redemption/).textContent);
    expect(reasons).toEqual(['run_credit newest', 'redemption middle', 'run_credit oldest']);
    const deltas = screen.getAllByTestId('ledger-row-delta').map((el) => el.textContent);
    expect(deltas).toEqual(['+250 PTS', '-500 PTS', '+250 PTS']);
    // Foreign-user rows never appear (EC-6).
    expect(screen.queryByText('foreign_user_row')).not.toBeInTheDocument();
    expect(screen.queryByText('+999 PTS')).not.toBeInTheDocument();
  });
});

describe('TC-12 — expiring-soon widget incl. day-30 boundary (KAN-6 AC-9/AC-10, EC-4/EC-5, D5/D7)', () => {
  it('shows total + earliest expiry when the welcome bonus expires within 30 days (D5: same rule)', async () => {
    const email12a = uniqueEmail('tc12a');
    const id = await createOnboardedUser(e2e.baseUrl, email12a);
    await e2e
      .pool()
      .query(
        "UPDATE point_ledger SET expires_at = $2 WHERE user_id = $1 AND reason = 'welcome_bonus'",
        [id, daysFromNow(5)],
      );

    newBrowser();
    await loginBrowser(e2e.baseUrl, email12a);
    render(<App />);
    await screen.findByTestId('dashboard-point-balance');
    await screen.findByTestId('expiring-soon', {}, { timeout: 5000 });
    expect(screen.getByTestId('expiring-soon-total')).toHaveTextContent('250 PTS');
    expect(screen.getByTestId('expiring-soon-date')).toHaveTextContent(
      daysFromNow(5).toISOString().slice(0, 10),
    );
  });

  it('includes an entry expiring exactly on day 30 (inclusive boundary)', async () => {
    const email12b = uniqueEmail('tc12b');
    const id = await createOnboardedUser(e2e.baseUrl, email12b);
    // 30 days minus a one-minute margin: strictly inside the inclusive window.
    const edge = new Date(Date.now() + 30 * 86400000 - 60000);
    await insertLedgerRow(id, 125, 'run_credit edge', { expiresAt: edge });

    newBrowser();
    await loginBrowser(e2e.baseUrl, email12b);
    render(<App />);
    await screen.findByTestId('dashboard-point-balance');
    await screen.findByTestId('expiring-soon', {}, { timeout: 5000 });
    expect(screen.getByTestId('expiring-soon-total')).toHaveTextContent('125 PTS');
    expect(screen.getByTestId('expiring-soon-date')).toHaveTextContent(edge.toISOString().slice(0, 10));
  });

  it('is hidden when nothing expires within 30 days (AC-10)', async () => {
    const email12c = uniqueEmail('tc12c');
    await createOnboardedUser(e2e.baseUrl, email12c); // bonus expires in 12 months

    newBrowser();
    await loginBrowser(e2e.baseUrl, email12c);
    render(<App />);
    await screen.findByTestId('dashboard-point-balance');
    expect(screen.queryByTestId('expiring-soon')).not.toBeInTheDocument();
  });
});

describe('TC-14 — empty and failure states (KAN-6 EC-1/EC-2)', () => {
  it('zero ledger rows: "0 PTS", ledger-empty message, no expiring widget', async () => {
    const email14a = uniqueEmail('tc14a');
    const id = await createOnboardedUser(e2e.baseUrl, email14a);
    await e2e.pool().query('DELETE FROM point_ledger WHERE user_id = $1', [id]);

    newBrowser();
    await loginBrowser(e2e.baseUrl, email14a);
    render(<App />);
    expect(await screen.findByTestId('dashboard-point-balance')).toHaveTextContent('0');
    expect(await screen.findByTestId('ledger-empty', {}, { timeout: 5000 })).toHaveTextContent(
      'No transactions yet',
    );
    expect(screen.queryByTestId('ledger-history')).not.toBeInTheDocument();
    expect(screen.queryByTestId('expiring-soon')).not.toBeInTheDocument();
  });

  it('GET /api/profile failure: em-dash balance and ledger-error — never a fabricated number', async () => {
    const email = uniqueEmail('tc14b');
    await createOnboardedUser(e2e.baseUrl, email, { displayName: 'Offline Runner' });
    const browser = newBrowser();
    render(<App />);
    // Real login through the UI so the jar holds a live session cookie.
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email Address'), email);
    await user.type(screen.getByLabelText('Password'), 'CorrectHorse1!');
    await user.click(screen.getByTestId('login-submit'));
    await screen.findByTestId('dashboard-display-name');

    // From now on the API is "unreachable" for the profile/user reads
    // (genuine network failure) while /api/auth/me still resolves — the app
    // falls back to its cached onboarding state and must render truthful
    // empty states, never fabricated numbers.
    const browserFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/api/profile') || url.includes('/api/users/')) {
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return browserFetch(input, init);
    }) as typeof fetch;

    cleanup();
    render(<App />);
    expect(await screen.findByTestId('dashboard-point-balance')).toHaveTextContent('—');
    expect(screen.getByTestId('ledger-error')).toBeInTheDocument();
    expect(screen.queryByTestId('ledger-history')).not.toBeInTheDocument();
    expect(screen.queryByText('250')).not.toBeInTheDocument();
    expect(screen.queryByTestId('expiring-soon')).not.toBeInTheDocument();
    // The login round-trip went through the real API before the failure.
    expect(browser.requests).toContain('POST /api/auth/login');
  });
});
