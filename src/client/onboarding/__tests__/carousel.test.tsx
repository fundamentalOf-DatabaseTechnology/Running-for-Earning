import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import Carousel from '../Carousel';

/**
 * Updated for the StrideRewards design (project-docs/running_rewards_web_application_mvp.html):
 * the carousel is now a single-panel stage with dots + Back/Next navigation and a
 * top-right "Skip Carousel →" control. AC-3 (exactly 3 highlights, Skip available)
 * and AC-4 (Skip advances to the profile form) assertions are preserved.
 */
describe('Carousel (FR-2.2, StrideRewards single-panel stage)', () => {
  it('shows the 3 highlights across slides: Track Runs, Earn Points, Claim Rewards', async () => {
    const user = userEvent.setup();
    render(<Carousel onSkip={vi.fn()} onFinish={vi.fn()} />);

    expect(screen.getByText('Track Runs')).toBeInTheDocument();
    expect(screen.getByText('Highlight 1 of 3')).toBeInTheDocument();

    await user.click(screen.getByTestId('carousel-next'));
    expect(screen.getByText('Earn Points')).toBeInTheDocument();
    expect(screen.getByText('Highlight 2 of 3')).toBeInTheDocument();

    await user.click(screen.getByTestId('carousel-next'));
    expect(screen.getByText('Claim Rewards')).toBeInTheDocument();
    expect(screen.getByText('Highlight 3 of 3')).toBeInTheDocument();

    // Exactly 3 highlights total (3 dots).
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });

  it('Back is disabled on the first slide and enabled afterwards', async () => {
    const user = userEvent.setup();
    render(<Carousel onSkip={vi.fn()} onFinish={vi.fn()} />);

    expect(screen.getByTestId('carousel-back')).toBeDisabled();
    await user.click(screen.getByTestId('carousel-next'));
    expect(screen.getByTestId('carousel-back')).toBeEnabled();
    await user.click(screen.getByTestId('carousel-back'));
    expect(screen.getByText('Track Runs')).toBeInTheDocument();
  });

  it('dots navigate directly to a highlight', async () => {
    const user = userEvent.setup();
    render(<Carousel onSkip={vi.fn()} onFinish={vi.fn()} />);
    await user.click(screen.getByTestId('carousel-dot-2'));
    expect(screen.getByText('Claim Rewards')).toBeInTheDocument();
  });

  it('Skip Carousel advances to the profile form and never finishes onboarding itself (AC-4)', async () => {
    const onSkip = vi.fn();
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Carousel onSkip={onSkip} onFinish={onFinish} />);

    expect(screen.getByTestId('carousel-skip')).toHaveTextContent(/Skip Carousel/);
    await user.click(screen.getByTestId('carousel-skip'));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it('Next on the last slide reads "Set Up Profile" and advances to the profile form', async () => {
    const onFinish = vi.fn();
    const onSkip = vi.fn();
    const user = userEvent.setup();
    render(<Carousel onSkip={onSkip} onFinish={onFinish} />);

    await user.click(screen.getByTestId('carousel-dot-2'));
    expect(screen.getByTestId('carousel-next')).toHaveTextContent('Set Up Profile');
    await user.click(screen.getByTestId('carousel-next'));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onSkip).not.toHaveBeenCalled();
  });
});
