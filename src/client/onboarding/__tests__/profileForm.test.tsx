import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ProfileForm from '../ProfileForm';
import { isValidPastDate } from '../storage';

const fillMandatory = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText('Display Name'), 'Alex Runner');
  await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
  await user.type(screen.getByLabelText('Date of Birth'), '1990-05-15');
};

describe('ProfileForm (FR-2.3 / AC-5..AC-7, EC-3)', () => {
  it('renders mandatory and optional fields, optional ones explicitly marked', () => {
    render(<ProfileForm onSubmit={vi.fn()} />);

    expect(screen.getByLabelText('Display Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Gender')).toBeInTheDocument();
    expect(screen.getByLabelText('Date of Birth')).toBeInTheDocument();
    // Optional fields are explicitly marked "(optional)". The mockup splits
    // the marker into a muted <span class="opt"> inside the label, so we
    // assert on the associated label element (AC-5 assertion unchanged).
    for (const id of ['weight', 'height', 'weeklyRunningGoal']) {
      const label = document.querySelector(`label[for="${id}"]`);
      expect(label).not.toBeNull();
      expect(label).toHaveTextContent('(optional)');
    }
  });

  it('submits successfully with valid mandatory fields and empty optional fields (AC-6, EC-3)', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<ProfileForm onSubmit={onSubmit} />);

    await fillMandatory(user);
    await user.click(screen.getByRole('button', { name: 'Continue to Permissions →' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: 'Alex Runner',
        gender: 'Prefer not to say',
        dateOfBirth: '1990-05-15',
        weight: '',
        height: '',
        weeklyRunningGoal: '',
      }),
    );
  });

  it('submits with all optional fields filled (AC-6)', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<ProfileForm onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText('Display Name'), 'Alex Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    await user.type(screen.getByLabelText('Date of Birth'), '1990-05-15');
    await user.type(screen.getByLabelText('Weight (optional)'), '72');
    await user.type(screen.getByLabelText('Height (optional)'), '180');
    await user.type(screen.getByLabelText('Weekly Running Goal (optional)'), '25');

    await user.click(screen.getByRole('button', { name: 'Continue to Permissions →' }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ weight: '72', height: '180', weeklyRunningGoal: '25' }),
    );
  });

  it.each([
    ['missing display name', { displayName: '', dateOfBirth: '1990-05-15' }],
    ['missing date of birth', { displayName: 'Alex', dateOfBirth: '' }],
  ])('blocks submission when %s (AC-7)', async (_name, fields) => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<ProfileForm onSubmit={onSubmit} />);

    if (fields.displayName) {
      await user.type(screen.getByLabelText('Display Name'), fields.displayName);
    }
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    if (fields.dateOfBirth) {
      await user.type(screen.getByLabelText('Date of Birth'), fields.dateOfBirth);
    }
    await user.click(screen.getByRole('button', { name: 'Continue to Permissions →' }));

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('rejects a date of birth in the future (AC-7, EC-3)', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<ProfileForm onSubmit={onSubmit} />);

    const future = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await user.type(screen.getByLabelText('Display Name'), 'Alex Runner');
    await user.type(screen.getByLabelText('Date of Birth'), future);
    await user.click(screen.getByRole('button', { name: 'Continue to Permissions →' }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/valid past date/i);
  });

  it('accepts "Prefer not to say" as a valid gender value (decision 1)', async () => {
    expect(isValidPastDate('1990-05-15')).toBe(true);
    render(<ProfileForm onSubmit={vi.fn()} />);
    expect(screen.getByRole('option', { name: 'Prefer not to say' })).toBeInTheDocument();
  });
});

describe('isValidPastDate (AC-6/AC-7 DOB rule: valid past date only)', () => {
  it('accepts a past date and rejects future/invalid/empty values', () => {
    const past = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const future = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect(isValidPastDate(past)).toBe(true);
    expect(isValidPastDate(future)).toBe(false);
    expect(isValidPastDate('')).toBe(false);
    expect(isValidPastDate('not-a-date')).toBe(false);
  });
});
