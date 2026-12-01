import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginForm, {
  validateLoginInput,
  validateRegistrationInput,
} from '../LoginForm';
import { loginRequest, registerRequest } from '../../auth/api';

// US-01 (KAN-4) client-side behavior: AC-3 inline validation before any
// authentication request, distinct malformed-email error, server error
// rendering, and the double-submit guard.

vi.mock('../../auth/api', () => ({
  loginRequest: vi.fn(),
  registerRequest: vi.fn(),
}));
const mockLoginRequest = vi.mocked(loginRequest);
const mockRegisterRequest = vi.mocked(registerRequest);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('validateLoginInput (AC-3 + malformed email edge case)', () => {
  it('rejects an empty email before any request', () => {
    expect(validateLoginInput('', 'secret1')).toBe('Email is required.');
    expect(validateLoginInput('   ', 'secret1')).toBe('Email is required.');
  });

  it('rejects an empty password before any request', () => {
    expect(validateLoginInput('runner@test.dev', '')).toBe('Password is required.');
  });

  it('rejects a malformed email with a distinct error (no "@")', () => {
    expect(validateLoginInput('not-an-email', 'secret1')).toBe('Enter a valid email address.');
    expect(validateLoginInput('missing-at.sign', 'secret1')).toBe('Enter a valid email address.');
  });

  it('accepts a well-formed email and password', () => {
    expect(validateLoginInput('runner@test.dev', 'secret1')).toBeNull();
  });
});

describe('LoginForm layout per running_rewards_web_application_mvp.html (VIEW 1)', () => {
  it('renders the split-screen hero with the doc headline', () => {
    render(<LoginForm onSuccess={vi.fn()} />);
    expect(screen.getByTestId('auth-view')).toBeInTheDocument();
    expect(screen.getByTestId('auth-hero')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Turn your daily miles into tangible rewards.' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Every Kilometer Earns Real Gear')).toBeInTheDocument();
    expect(screen.getByText('BRD v1.0 Compliant Web Application')).toBeInTheDocument();
  });

  it('shows the card heading, the auth switcher, and the "Running & Earning" brand (AC-11)', () => {
    render(<LoginForm onSuccess={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Welcome back, runner' })).toBeInTheDocument();
    expect(screen.getByTestId('auth-tab-signin')).toHaveClass('is-active');
    // AC-11: branding is "Running & Earning" on auth surfaces.
    expect(screen.getByTestId('auth-hero')).toHaveTextContent('Running & Earning');
    expect(screen.queryByText('StrideRewards')).not.toBeInTheDocument();
    // Registration is now functional (scope expansion): the tab is enabled.
    const registerTab = screen.getByTestId('auth-tab-register');
    expect(registerTab).toBeEnabled();
    expect(screen.getByText('Password Security Rules (FR-1.2)')).toBeInTheDocument();
    const submit = screen.getByTestId('login-submit');
    expect(submit).toHaveClass('auth-submit');
    expect(submit).toHaveTextContent('Sign In & Open Dashboard');
  });

  it('labels use the doc copy and the submit uses the indigo auth-submit class', () => {
    render(<LoginForm onSuccess={vi.fn()} />);
    expect(screen.getByLabelText('Email Address')).toBeInTheDocument();
    expect(screen.getByText('Password Security Rules (FR-1.2)')).toBeInTheDocument();
    const submit = screen.getByTestId('login-submit');
    expect(submit).toHaveClass('auth-submit');
    expect(submit).toHaveTextContent('Sign In & Open Dashboard');
  });

  it('renders the FR-1.2 password rules checklist with live met state', async () => {
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);

    const rules = screen.getByTestId('password-rules');
    expect(rules).toHaveTextContent('8+ chars');
    expect(rules).toHaveTextContent('1 uppercase');
    expect(rules).toHaveTextContent('1 number');
    // Nothing typed: no rule met yet.
    expect(rules.querySelectorAll('.auth-rule.is-met')).toHaveLength(0);

    await user.type(screen.getByLabelText('Password'), 'abcdefgh');
    expect(screen.getByText('8+ chars').closest('.auth-rule')).toHaveClass('is-met');
    expect(screen.getByText('1 uppercase').closest('.auth-rule')).not.toHaveClass('is-met');
    expect(screen.getByText('1 number').closest('.auth-rule')).not.toHaveClass('is-met');

    await user.type(screen.getByLabelText('Password'), 'D1');
    expect(screen.getByText('1 uppercase').closest('.auth-rule')).toHaveClass('is-met');
    expect(screen.getByText('1 number').closest('.auth-rule')).toHaveClass('is-met');
  });

  it('eye toggle switches the password input between masked and visible', async () => {
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);
    const passwordInput = screen.getByLabelText('Password');
    expect(passwordInput).toHaveAttribute('type', 'password'); // masked default (AC edge case)

    await user.click(screen.getByTestId('toggle-password-visibility'));
    expect(passwordInput).toHaveAttribute('type', 'text');
    expect(screen.getByTestId('toggle-password-visibility')).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByTestId('toggle-password-visibility'));
    expect(passwordInput).toHaveAttribute('type', 'password');
  });
});

describe('LoginForm submit behavior', () => {
  it('AC-3: empty fields show inline errors and never call the auth API', async () => {
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<LoginForm onSuccess={onSuccess} />);

    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-validation-error')).toHaveTextContent(
      'Email is required.',
    );
    expect(mockLoginRequest).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('AC-3: empty password shows the inline error and never calls the auth API', async () => {
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<LoginForm onSuccess={onSuccess} />);

    await user.type(screen.getByLabelText('Email Address'), 'runner@test.dev');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-validation-error')).toHaveTextContent(
      'Password is required.',
    );
    expect(mockLoginRequest).not.toHaveBeenCalled();
  });

  it('edge: malformed email shows the distinct validation error, not a credentials error', async () => {
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);

    await user.type(screen.getByLabelText('Email Address'), 'no-at-sign');
    await user.type(screen.getByLabelText('Password'), 'secret1');
    await user.click(screen.getByTestId('login-submit'));

    const error = await screen.findByTestId('login-validation-error');
    expect(error).toHaveTextContent('Enter a valid email address.');
    expect(error).not.toHaveTextContent('Invalid email or password');
    expect(mockLoginRequest).not.toHaveBeenCalled();
  });

  it('AC-2: a server 401 renders the generic error and no success callback', async () => {
    mockLoginRequest.mockResolvedValue({
      ok: false,
      status: 401,
      error: 'Invalid email or password',
      fieldErrors: null,
      user: null,
    });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<LoginForm onSuccess={onSuccess} />);

    await user.type(screen.getByLabelText('Email Address'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'wrong-pass');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-server-error')).toHaveTextContent(
      'Invalid email or password',
    );
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('AC-5: a server 423 renders the FR-1.2 lockout banner with a 15:00 countdown', async () => {
    mockLoginRequest.mockResolvedValue({
      ok: false,
      status: 423,
      error: 'Too many failed login attempts. Account temporarily locked. Try again in 15 minutes.',
      fieldErrors: null,
      user: null,
    });
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);

    await user.type(screen.getByLabelText('Email Address'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'secret1');
    await user.click(screen.getByTestId('login-submit'));

    const banner = await screen.findByTestId('lockout-banner');
    expect(banner).toHaveTextContent('Account Temporarily Locked (FR-1.2)');
    expect(banner).toHaveTextContent('5 consecutive failed login attempts detected.');
    expect(screen.getByTestId('lockout-countdown')).toHaveTextContent('15:00');
    // Locked: submit is disabled and the generic error banner is not shown.
    expect(screen.getByTestId('login-submit')).toBeDisabled();
    expect(screen.queryByTestId('login-server-error')).not.toBeInTheDocument();
  });

  it('shows the amber failed-attempts pill after a failed login (N/5)', async () => {
    mockLoginRequest.mockResolvedValue({
      ok: false,
      status: 401,
      error: 'Invalid email or password',
      fieldErrors: null,
      user: null,
    });
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);

    expect(screen.queryByTestId('failed-attempts-pill')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Email Address'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'wrong-pass');
    await user.click(screen.getByTestId('login-submit'));

    const pill = await screen.findByTestId('failed-attempts-pill');
    expect(pill).toHaveTextContent('Failed Attempts: 1/5');
  });

  it('AC-1: a successful login calls onSuccess with the user', async () => {
    mockLoginRequest.mockResolvedValue({
      ok: true,
      status: 200,
      error: null,
      fieldErrors: null,
      user: { id: 3, display_name: 'QA Runner', email: 'runner@test.dev', is_onboarded: true },
    });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<LoginForm onSuccess={onSuccess} />);

    await user.type(screen.getByLabelText('Email Address'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'secret1');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 3, is_onboarded: true }),
    );
    expect(screen.queryByTestId('login-server-error')).not.toBeInTheDocument();
  });

  it('edge: password input is masked (type=password)', () => {
    render(<LoginForm onSuccess={vi.fn()} />);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  });

  it('edge: the submit button is disabled while a request is pending (double-click guard)', async () => {
    let resolveLogin: (value: Awaited<ReturnType<typeof loginRequest>>) => void = () => {};
    mockLoginRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLogin = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);

    await user.type(screen.getByLabelText('Email Address'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'secret1');
    await user.click(screen.getByTestId('login-submit'));

    expect(screen.getByTestId('login-submit')).toBeDisabled();
    expect(mockLoginRequest).toHaveBeenCalledTimes(1);

    resolveLogin({ ok: true, status: 200, error: null, fieldErrors: null, user: null });
    await waitFor(() => expect(screen.getByTestId('login-submit')).toBeEnabled());
  });
});

describe('Registration mode (KAN-4 scope expansion, AC-7..AC-10, AC-12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function switchToRegister(user: ReturnType<typeof userEvent.setup>) {
    return user.click(screen.getByTestId('auth-tab-register'));
  }

  it('AC-7: the Create Account tab switches heading, sub, and button text (and back)', async () => {
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);

    await switchToRegister(user);
    expect(screen.getByTestId('auth-tab-register')).toHaveClass('is-active');
    expect(screen.getByRole('heading', { name: 'Create your runner account' })).toBeInTheDocument();
    expect(
      screen.getByText('Register now to start earning points and complete your guided setup.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('login-submit')).toHaveTextContent('Create Account & Start Onboarding');

    await user.click(screen.getByTestId('auth-tab-signin'));
    expect(screen.getByRole('heading', { name: 'Welcome back, runner' })).toBeInTheDocument();
    expect(screen.getByTestId('login-submit')).toHaveTextContent('Sign In & Open Dashboard');
  });

  it('AC-8: registration rejects empty fields client-side without any request', async () => {
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);
    await switchToRegister(user);

    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-validation-error')).toHaveTextContent(
      'Email is required.',
    );
    expect(mockRegisterRequest).not.toHaveBeenCalled();
    expect(mockLoginRequest).not.toHaveBeenCalled();
  });

  it('AC-8: registration blocks submit while the FR-1.2 policy is unmet', async () => {
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);
    await switchToRegister(user);

    await user.type(screen.getByLabelText('Email Address'), 'new.runner@test.dev');
    // Missing uppercase and digit, and short.
    await user.type(screen.getByLabelText('Password'), 'weakpass');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-validation-error')).toHaveTextContent(
      'Password must have 8+ characters, 1 uppercase letter, and 1 number.',
    );
    expect(mockRegisterRequest).not.toHaveBeenCalled();

    // Satisfy every FR-1.2 rule: the checklist chips flip and submit goes through.
    await user.type(screen.getByLabelText('Password'), 'Str0ng');
    expect(screen.getByText('8+ chars').closest('.auth-rule')).toHaveClass('is-met');
    expect(screen.getByText('1 uppercase').closest('.auth-rule')).toHaveClass('is-met');
    expect(screen.getByText('1 number').closest('.auth-rule')).toHaveClass('is-met');
  });

  it('AC-8 (unit): validateRegistrationInput reports each failing FR-1.2 rule', () => {
    expect(validateRegistrationInput('', '')).toEqual({
      email: 'Email is required.',
      password: 'Password is required.',
    });
    expect(validateRegistrationInput('no-at-sign', 'Valid1Pass')).toEqual({
      email: 'Enter a valid email address.',
    });
    expect(validateRegistrationInput('a@b.test', 'alllowercase1')).toEqual({
      password: 'Password must have 8+ characters, 1 uppercase letter, and 1 number.',
    });
    expect(validateRegistrationInput('a@b.test', 'NoDigitsHere')).toEqual({
      password: 'Password must have 8+ characters, 1 uppercase letter, and 1 number.',
    });
    expect(validateRegistrationInput('a@b.test', 'Short1A')).toEqual({
      password: 'Password must have 8+ characters, 1 uppercase letter, and 1 number.',
    });
    expect(validateRegistrationInput('a@b.test', 'Valid1Pass')).toBeNull();
  });

  it('AC-9: a successful registration calls onSuccess with the new user', async () => {
    mockRegisterRequest.mockResolvedValue({
      ok: true,
      status: 201,
      error: null,
      fieldErrors: null,
      user: { id: 12, display_name: '', email: 'new.runner@test.dev', is_onboarded: false },
    });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<LoginForm onSuccess={onSuccess} />);
    await switchToRegister(user);

    await user.type(screen.getByLabelText('Email Address'), 'new.runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'Str0ngPass');
    await user.click(screen.getByTestId('login-submit'));

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ id: 12, is_onboarded: false }),
    );
    expect(mockRegisterRequest).toHaveBeenCalledWith('new.runner@test.dev', 'Str0ngPass');
  });

  it('AC-10: a duplicate email renders the inline error, not the generic banner', async () => {
    mockRegisterRequest.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'An account with this email already exists',
      fieldErrors: null,
      user: null,
    });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<LoginForm onSuccess={onSuccess} />);
    await switchToRegister(user);

    await user.type(screen.getByLabelText('Email Address'), 'taken@test.dev');
    await user.type(screen.getByLabelText('Password'), 'Str0ngPass');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('register-error')).toHaveTextContent(
      'An account with this email already exists',
    );
    const emailField = screen.getByLabelText('Email Address').closest('.auth-field');
    expect(emailField).toHaveClass('is-invalid');
    expect(screen.queryByTestId('login-server-error')).not.toBeInTheDocument();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('AC-12: registration has the same double-submit guard', async () => {
    let resolveRegister: (value: Awaited<ReturnType<typeof registerRequest>>) => void = () => {};
    mockRegisterRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRegister = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);
    await switchToRegister(user);

    await user.type(screen.getByLabelText('Email Address'), 'new.runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'Str0ngPass');
    await user.click(screen.getByTestId('login-submit'));

    expect(screen.getByTestId('login-submit')).toBeDisabled();
    expect(screen.getByTestId('login-submit')).toHaveTextContent('Creating account…');
    expect(mockRegisterRequest).toHaveBeenCalledTimes(1);

    resolveRegister({
      ok: true,
      status: 201,
      error: null,
      fieldErrors: null,
      user: { id: 12, display_name: '', email: 'new.runner@test.dev', is_onboarded: false },
    });
    await waitFor(() => expect(screen.getByTestId('login-submit')).toBeEnabled());
  });

  it('AC-12: server-side 400 field errors render inline per field', async () => {
    mockRegisterRequest.mockResolvedValue({
      ok: false,
      status: 400,
      error: 'Validation failed.',
      fieldErrors: { password: 'Password must have 8+ characters, 1 uppercase letter, and 1 number.' },
      user: null,
    });
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);
    await switchToRegister(user);

    await user.type(screen.getByLabelText('Email Address'), 'new.runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'Str0ngPass');
    await user.click(screen.getByTestId('login-submit'));

    const passwordField = screen.getByLabelText('Password').closest('.auth-field');
    expect(passwordField).toHaveClass('is-invalid');
    expect(await screen.findByTestId('register-error')).toHaveTextContent(/Password must have/);
  });
});
