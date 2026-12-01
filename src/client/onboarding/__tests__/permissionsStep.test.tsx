import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PermissionsStep from '../PermissionsStep';

/**
 * Updated for the revised AC-8 (product decision 6): permissions are
 * toggle switches defaulting to ON; toggling OFF shows a "skipped —
 * can enable later in Settings" pill; finishing is never blocked
 * (AC-9/EC-4). The Enable/Not-now button pattern was removed by the
 * approved spec change — assertions here target the switches and the
 * non-blocking completion semantics.
 */
describe('Permissions (FR-2.4, revised AC-8 with toggles)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders both permission toggles defaulting to ON, plus the welcome-bonus callout', () => {
    render(<PermissionsStep onBack={vi.fn()} onFinish={vi.fn()} />);

    expect(screen.getByRole('heading', { name: /Sync & Notification Permissions/i })).toBeInTheDocument();
    expect(screen.getByTestId('fitness-toggle')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('notifications-toggle')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('First-Time Runner Welcome Bonus')).toBeInTheDocument();
    expect(screen.getByText('+250 PTS')).toBeInTheDocument();
    // No skipped pill while both are ON.
    expect(screen.queryByTestId('fitness-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('notifications-status')).not.toBeInTheDocument();
  });

  it('toggling OFF shows the skipped pill ("Skipped — you can enable later in Settings")', async () => {
    const user = userEvent.setup();
    render(<PermissionsStep onBack={vi.fn()} onFinish={vi.fn()} />);

    await user.click(screen.getByTestId('fitness-toggle'));
    expect(screen.getByTestId('fitness-toggle')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('fitness-status')).toHaveTextContent(/Skipped/i);
    expect(screen.getByTestId('fitness-status')).toHaveTextContent(/enable.*later in Settings/i);

    await user.click(screen.getByTestId('notifications-toggle'));
    expect(screen.getByTestId('notifications-status')).toHaveTextContent(/Skipped/i);

    // Toggling back ON clears the pill.
    await user.click(screen.getByTestId('fitness-toggle'));
    expect(screen.queryByTestId('fitness-status')).not.toBeInTheDocument();
  });

  it('finishing is never blocked — works with both toggles OFF (AC-9, EC-4)', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<PermissionsStep onBack={vi.fn()} onFinish={onFinish} />);

    await user.click(screen.getByTestId('fitness-toggle'));
    await user.click(screen.getByTestId('notifications-toggle'));
    expect(screen.getByTestId('permissions-finish')).toBeEnabled();
    await user.click(screen.getByTestId('permissions-finish'));

    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('finishing works with no interaction (both ON) and attempts browser notification permission per the web mapping', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted');
    vi.stubGlobal(
      'Notification',
      Object.assign(function Notification() {}, { requestPermission }),
    );
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<PermissionsStep onBack={vi.fn()} onFinish={onFinish} />);

    await user.click(screen.getByTestId('permissions-finish'));

    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it('Back returns to the previous stage without completing', async () => {
    const onBack = vi.fn();
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<PermissionsStep onBack={onBack} onFinish={onFinish} />);
    await user.click(screen.getByTestId('perm-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
  });
});
