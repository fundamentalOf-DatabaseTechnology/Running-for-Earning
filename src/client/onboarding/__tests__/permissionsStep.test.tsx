import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import PermissionsStep from '../PermissionsStep';

describe('PermissionsStep (FR-2.4 / AC-8, AC-9, EC-4)', () => {
  it('shows HealthKit/Google Fit and Push Notification prompts, each with "Not now" always available (AC-8)', () => {
    render(<PermissionsStep onFinish={vi.fn()} />);

    expect(screen.getByText('Stay in the loop')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable Fitness Tracking' })).toBeInTheDocument();
    expect(screen.getByTestId('fitness-not-now')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable Notifications' })).toBeInTheDocument();
    expect(screen.getByTestId('notifications-not-now')).toBeInTheDocument();
    expect(screen.getByTestId('permissions-finish')).toBeEnabled();
  });

  it('completes with "Not now" for both permissions — denial never blocks (AC-9, EC-4)', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<PermissionsStep onFinish={onFinish} />);

    await user.click(screen.getByTestId('fitness-not-now'));
    await user.click(screen.getByTestId('notifications-not-now'));
    await user.click(screen.getByTestId('permissions-finish'));

    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('completes even with no permission choice made at all (AC-9)', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<PermissionsStep onFinish={onFinish} />);

    await user.click(screen.getByTestId('permissions-finish'));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('reflects a granted Notification permission without blocking', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted');
    vi.stubGlobal(
      'Notification',
      Object.assign(function Notification() {}, { requestPermission }),
    );
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<PermissionsStep onFinish={onFinish} />);

    await user.click(screen.getByRole('button', { name: 'Enable Notifications' }));
    await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));

    await user.click(screen.getByTestId('permissions-finish'));
    expect(onFinish).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
