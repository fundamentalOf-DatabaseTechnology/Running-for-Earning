import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import OnboardingFlow from '../OnboardingFlow';

describe('OnboardingFlow (FR-2.2..FR-2.5 orchestration)', () => {
  it('starts on the carousel, then Skip goes to the profile form (AC-3/AC-4)', async () => {
    const user = userEvent.setup();
    render(<OnboardingFlow initialStep="carousel" initialProfile={undefined} onComplete={vi.fn()} />);

    expect(screen.getByText('Track Runs')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Skip' }));

    expect(screen.getByLabelText('Display Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Gender')).toBeInTheDocument();
    expect(screen.getByLabelText('Date of Birth')).toBeInTheDocument();
  });

  it('walks carousel -> profile -> permissions and completes with the captured profile (AC-10)', async () => {
    const onComplete = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<OnboardingFlow initialStep="carousel" initialProfile={undefined} onComplete={onComplete} />);

    // Skip carousel
    await user.click(screen.getByRole('button', { name: 'Skip' }));

    // Fill profile form (optional fields left empty) and continue
    await user.type(screen.getByLabelText('Display Name'), 'Alex Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    await user.type(screen.getByLabelText('Date of Birth'), '1990-05-15');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Permissions step: both prompts offer "Not now"; finish without granting
    expect(screen.getByText('Stay in the loop')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable Fitness Tracking' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable Notifications' })).toBeInTheDocument();
    await user.click(screen.getByTestId('permissions-finish'));

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: 'Alex Runner', gender: 'Prefer not to say' }),
    );
  });

  it('blocks completion while a mandatory field is empty (AC-7)', async () => {
    const onComplete = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<OnboardingFlow initialStep="carousel" initialProfile={undefined} onComplete={onComplete} />);

    await user.click(screen.getByRole('button', { name: 'Skip' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/required/i);
  });

  it('stays in the flow with an error message when completion submission fails (EC-2)', async () => {
    const onComplete = vi.fn().mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    render(<OnboardingFlow initialStep="carousel" initialProfile={undefined} onComplete={onComplete} />);

    await user.click(screen.getByRole('button', { name: 'Skip' }));
    await user.type(screen.getByLabelText('Display Name'), 'Alex Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    await user.type(screen.getByLabelText('Date of Birth'), '1990-05-15');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByTestId('permissions-finish'));

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not save/i);
  });
});
