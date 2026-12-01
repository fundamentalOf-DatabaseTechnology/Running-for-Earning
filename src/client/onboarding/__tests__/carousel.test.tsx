import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import Carousel from '../Carousel';

/**
 * Updated for the approved UI mockup (project-docs/ui-mockups/kan5-onboarding.html):
 * the carousel now renders all 3 feature panels side-by-side with step badges
 * instead of the old Next/Back pagination stand-in. AC assertions (exactly 3
 * screens, Skip visible, Skip -> profile form) are unchanged.
 */
describe('Carousel (FR-2.2)', () => {
  it('shows exactly 3 value proposition screens', () => {
    render(<Carousel onSkip={vi.fn()} onFinish={vi.fn()} />);
    expect(screen.getByText('Track Runs')).toBeInTheDocument();
    expect(screen.getByText('Earn Points')).toBeInTheDocument();
    expect(screen.getByText('Claim Rewards')).toBeInTheDocument();
    expect(screen.getAllByTestId('carousel-screen')).toHaveLength(3);
  });

  it('renders the welcome header and the 3 panels side-by-side with step badges', () => {
    render(<Carousel onSkip={vi.fn()} onFinish={vi.fn()} />);

    expect(screen.getByRole('heading', { level: 1, name: /Welcome to Running & Rewards/ })).toBeInTheDocument();
    expect(screen.getByTestId('carousel-track')).toHaveClass('carousel-panels'); // 3-up grid on desktop
    const panels = screen.getAllByTestId('carousel-screen');
    expect(panels).toHaveLength(3);
    expect(panels[1]).toHaveClass('is-featured');
    const steps = panels.map((panel) => panel.querySelector('.panel-step')?.textContent);
    expect(steps).toEqual(['1', '2', '3']);
  });

  it('Skip is visible and advances to the profile form, never out of onboarding (AC-3/AC-4)', async () => {
    const onSkip = vi.fn();
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Carousel onSkip={onSkip} onFinish={onFinish} />);

    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it('Get Started is the primary CTA and also advances to the profile form (AC-4)', async () => {
    const onFinish = vi.fn();
    const onSkip = vi.fn();
    const user = userEvent.setup();
    render(<Carousel onSkip={onSkip} onFinish={onFinish} />);

    const cta = screen.getByTestId('carousel-next');
    expect(cta).toHaveTextContent('Get Started');
    await user.click(cta);
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onSkip).not.toHaveBeenCalled();
  });

  it('shows the hint line in the footer', () => {
    render(<Carousel onSkip={vi.fn()} onFinish={vi.fn()} />);
    expect(screen.getByText(/Takes less than a minute/i)).toBeInTheDocument();
  });
});
