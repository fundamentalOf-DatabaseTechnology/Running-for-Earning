import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import OnboardingFlow from '../OnboardingFlow';

/**
 * Updated for the StrideRewards design: the flow renders as a single card
 * with a dark top bar ("First-Time Runner Setup", "Step N of 3" badge) and
 * an animated progress bar; button labels follow the design copy
 * ("Continue to Permissions →", "Complete Setup & Claim +250 PTS").
 */
describe('OnboardingFlow (FR-2.2..FR-2.5 orchestration, StrideRewards card)', () => {
  it('starts at Step 1 of 3 on the carousel; Skip Carousel goes to the profile form (AC-3/AC-4)', async () => {
    const user = userEvent.setup();
    render(<OnboardingFlow initialStep="carousel" initialProfile={undefined} onComplete={vi.fn()} />);

    expect(screen.getByTestId('ob-stage-label')).toHaveTextContent('Step 1 of 3');
    expect(screen.getByText('Track Runs')).toBeInTheDocument();
    await user.click(screen.getByTestId('carousel-skip'));

    expect(screen.getByTestId('ob-stage-label')).toHaveTextContent('Step 2 of 3');
    expect(screen.getByLabelText('Display Name')).toBeInTheDocument();
    expect(screen.getByLabelText('Gender')).toBeInTheDocument();
    expect(screen.getByLabelText('Date of Birth')).toBeInTheDocument();
  });

  it('walks carousel -> profile -> permissions and completes with the captured profile (AC-10)', async () => {
    const onComplete = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<OnboardingFlow initialStep="carousel" initialProfile={undefined} onComplete={onComplete} />);

    // Skip carousel
    await user.click(screen.getByTestId('carousel-skip'));

    // Fill profile form (optional fields left empty) and continue
    await user.type(screen.getByLabelText('Display Name'), 'Alex Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    await user.type(screen.getByLabelText('Date of Birth'), '1990-05-15');
    await user.click(screen.getByTestId('profile-submit'));

    // Permissions step: toggles default ON; finish without touching them
    expect(screen.getByTestId('ob-stage-label')).toHaveTextContent('Step 3 of 3');
    expect(screen.getByTestId('fitness-toggle')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('permissions-finish')).toHaveTextContent('Complete Setup & Claim +250 PTS');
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

    await user.click(screen.getByTestId('carousel-skip'));
    await user.click(screen.getByTestId('profile-submit'));

    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/required/i);
  });

  it('stays in the flow with an error message when completion submission fails (EC-2)', async () => {
    const onComplete = vi.fn().mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    render(<OnboardingFlow initialStep="carousel" initialProfile={undefined} onComplete={onComplete} />);

    await user.click(screen.getByTestId('carousel-skip'));
    await user.type(screen.getByLabelText('Display Name'), 'Alex Runner');
    await user.selectOptions(screen.getByLabelText('Gender'), 'Prefer not to say');
    await user.type(screen.getByLabelText('Date of Birth'), '1990-05-15');
    await user.click(screen.getByTestId('profile-submit'));
    await user.click(screen.getByTestId('permissions-finish'));

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not save/i);
  });
});
