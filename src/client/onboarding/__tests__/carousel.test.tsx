import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import Carousel from '../Carousel';

describe('Carousel (FR-2.2)', () => {
  it('shows exactly 3 value proposition screens', () => {
    render(<Carousel onSkip={vi.fn()} onFinish={vi.fn()} />);
    expect(screen.getByText('Track Runs')).toBeInTheDocument();
    expect(screen.getByText('Earn Points')).toBeInTheDocument();
    expect(screen.getByText('Claim Rewards')).toBeInTheDocument();
    expect(screen.getAllByTestId('carousel-screen')).toHaveLength(3);
  });

  it('Skip is visible and tappable on every screen', async () => {
    const onSkip = vi.fn();
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Carousel onSkip={onSkip} onFinish={onFinish} />);

    // Screen 1
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();

    // Advance to screen 2, Skip still present
    await user.click(screen.getByTestId('carousel-next'));
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();

    // Advance to screen 3, Skip still present
    await user.click(screen.getByTestId('carousel-next'));
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
  });

  it('navigates forward through the screens with Next and Back', async () => {
    const user = userEvent.setup();
    render(<Carousel onSkip={vi.fn()} onFinish={vi.fn()} />);

    const next = screen.getByTestId('carousel-next');
    const dots = screen.getAllByRole('tab');

    // Screen 1: Back disabled
    expect(screen.getByTestId('carousel-back')).toBeDisabled();
    expect(dots[0]).toHaveAttribute('aria-selected', 'true');

    await user.click(next); // -> screen 2
    expect(dots[1]).toHaveAttribute('aria-selected', 'true');
    await user.click(next); // -> screen 3 (last: Next becomes "Get Started")
    expect(screen.getByTestId('carousel-next')).toHaveTextContent('Get Started');
    expect(screen.getByTestId('carousel-back')).toBeEnabled();

    await user.click(screen.getByTestId('carousel-back')); // -> screen 2
    expect(dots[1]).toHaveAttribute('aria-selected', 'true');
  });

  it('shows Get Started on the last screen and calls onFinish', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Carousel onSkip={vi.fn()} onFinish={onFinish} />);

    await user.click(screen.getByTestId('carousel-next')); // screen 2
    await user.click(screen.getByTestId('carousel-next')); // screen 3
    await user.click(screen.getByTestId('carousel-next')); // Get Started
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('Skip never finishes onboarding itself — it goes to the profile form', async () => {
    const onFinish = vi.fn();
    const onSkip = vi.fn();
    const user = userEvent.setup();
    render(<Carousel onSkip={onSkip} onFinish={onFinish} />);
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
  });
});
