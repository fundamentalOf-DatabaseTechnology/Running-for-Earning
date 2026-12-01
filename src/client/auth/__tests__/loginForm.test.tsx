import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LoginForm, { validateLoginInput } from '../LoginForm';
import { loginRequest } from '../../auth/api';

// US-01 (KAN-4) client-side behavior: AC-3 inline validation before any
// authentication request, distinct malformed-email error, server error
// rendering, and the double-submit guard.

vi.mock('../../auth/api', () => ({
  loginRequest: vi.fn(),
}));
const mockLoginRequest = vi.mocked(loginRequest);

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

describe('LoginForm styling per kan4-login.html mockup', () => {
  it('renders the mockup screen: eyebrow, "Welcome back" headline, and card', () => {
    render(<LoginForm onSuccess={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.getByText('Runner sign-in')).toBeInTheDocument();
    expect(screen.getByTestId('login-form').closest('.form-card')).not.toBeNull();
    expect(screen.getByTestId('login-form').closest('.card')).not.toBeNull();
  });

  it('uses the shared primary-button classes and full-width submit', () => {
    render(<LoginForm onSuccess={vi.fn()} />);
    const submit = screen.getByTestId('login-submit');
    expect(submit).toHaveClass('btn');
    expect(submit).toHaveClass('btn-primary');
    expect(submit).toHaveClass('login-submit');
  });

  it('inline validation errors use the KAN-5 field-error pattern with is-invalid tint', async () => {
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);
    await user.click(screen.getByTestId('login-submit'));

    const error = await screen.findByTestId('login-validation-error');
    expect(error).toHaveClass('field-error');
    const emailField = screen.getByLabelText('Email').closest('.field');
    expect(emailField).toHaveClass('is-invalid');
  });

  it('server errors render in the shared error-banner (mockup banner styling)', async () => {
    mockLoginRequest.mockResolvedValue({
      ok: false,
      status: 401,
      error: 'Invalid email or password',
      user: null,
    });
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);
    await user.type(screen.getByLabelText('Email'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'wrong-pass');
    await user.click(screen.getByTestId('login-submit'));

    const banner = await screen.findByTestId('login-server-error');
    expect(banner).toHaveClass('error-banner');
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

    await user.type(screen.getByLabelText('Email'), 'runner@test.dev');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-validation-error')).toHaveTextContent(
      'Password is required.',
    );
    expect(mockLoginRequest).not.toHaveBeenCalled();
  });

  it('edge: malformed email shows the distinct validation error, not a credentials error', async () => {
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);

    await user.type(screen.getByLabelText('Email'), 'no-at-sign');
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
      user: null,
    });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<LoginForm onSuccess={onSuccess} />);

    await user.type(screen.getByLabelText('Email'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'wrong-pass');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-server-error')).toHaveTextContent(
      'Invalid email or password',
    );
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('AC-5: a server lockout response renders the lockout message', async () => {
    mockLoginRequest.mockResolvedValue({
      ok: false,
      status: 423,
      error: 'Too many failed login attempts. Account temporarily locked. Try again in 15 minutes.',
      user: null,
    });
    const user = userEvent.setup();
    render(<LoginForm onSuccess={vi.fn()} />);

    await user.type(screen.getByLabelText('Email'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'secret1');
    await user.click(screen.getByTestId('login-submit'));

    expect(await screen.findByTestId('login-server-error')).toHaveTextContent(/locked/i);
  });

  it('AC-1: a successful login calls onSuccess with the user', async () => {
    mockLoginRequest.mockResolvedValue({
      ok: true,
      status: 200,
      error: null,
      user: { id: 3, display_name: 'QA Runner', email: 'runner@test.dev', is_onboarded: true },
    });
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    render(<LoginForm onSuccess={onSuccess} />);

    await user.type(screen.getByLabelText('Email'), 'runner@test.dev');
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

    await user.type(screen.getByLabelText('Email'), 'runner@test.dev');
    await user.type(screen.getByLabelText('Password'), 'secret1');
    await user.click(screen.getByTestId('login-submit'));

    expect(screen.getByTestId('login-submit')).toBeDisabled();
    expect(mockLoginRequest).toHaveBeenCalledTimes(1);

    resolveLogin({ ok: true, status: 200, error: null, user: null });
    await waitFor(() => expect(screen.getByTestId('login-submit')).toBeEnabled());
  });
});
