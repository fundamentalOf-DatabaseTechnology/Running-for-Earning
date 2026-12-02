import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import AppShell from '../AppShell';

/**
 * KAN-6 UI alignment follow-up — authenticated app shell (mockup VIEW 3):
 * dark left sidebar on lg+ with brand block, live "Available Points" pill,
 * primary nav (Dashboard active; Catalog/My Rewards disabled placeholders)
 * and a bottom user card; sticky mobile header + nav pills below lg.
 */

function renderShell(overrides: Partial<Parameters<typeof AppShell>[0]> = {}) {
  return render(
    <AppShell balance={1250} displayName="Demo Runner" onLogout={vi.fn()} {...overrides}>
      <p>dashboard content</p>
    </AppShell>,
  );
}

describe('AppShell (mockup VIEW 3)', () => {
  it('renders brand, live balance pill, nav and user card in the sidebar', () => {
    renderShell();

    expect(screen.getByTestId('app-shell')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    // Brand: name + mono subline (keep our brand name per the request).
    expect(screen.getAllByText('Running & Earning').length).toBe(2); // sidebar + mobile header
    expect(screen.getByText('MVP Web App v1.0')).toBeInTheDocument();
    // Live balance pill: formatted balance + PTS + pulsing dot.
    expect(screen.getByTestId('sidebar-balance-value')).toHaveTextContent('1,250');
    expect(screen.getByText('PTS')).toBeInTheDocument();
    expect(screen.getByText('Available Points')).toBeInTheDocument();
    expect(document.querySelector('.pulse-dot')).toBeInTheDocument();
    // User card: initial avatar + display name + logout icon button.
    expect(screen.getByTestId('sidebar-username')).toHaveTextContent('Demo Runner');
    expect(screen.getByTestId('logout-button')).toBeInTheDocument();
    // Content renders in the right column.
    expect(screen.getByText('dashboard content')).toBeInTheDocument();
  });

  it('KAN-7 (US-04): the catalog/wallet nav items are enabled and clickable', async () => {
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    renderShell({ onNavigate, walletActiveCount: 2 });

    for (const testId of ['nav-catalog', 'nav-wallet', 'mobile-nav-catalog', 'mobile-nav-wallet']) {
      const button = screen.getByTestId(testId) as HTMLButtonElement;
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute('aria-disabled', 'true');
    }
    // The "Soon" placeholder badges are gone.
    expect(screen.queryByText('Soon')).toBeNull();
    // AC-16: the "My Rewards (n)" Active-count badge on both nav variants.
    expect(screen.getByTestId('nav-wallet-count')).toHaveTextContent('2');
    expect(screen.getByTestId('mobile-nav-wallet')).toHaveTextContent('My Rewards (2)');

    // Clicking a nav item navigates (desktop + mobile).
    await user.click(screen.getByTestId('nav-catalog'));
    expect(onNavigate).toHaveBeenCalledWith('catalog');
    await user.click(screen.getByTestId('mobile-nav-wallet'));
    expect(onNavigate).toHaveBeenCalledWith('wallet');
  });

  it('KAN-7: the active nav item follows activeView on both nav variants', () => {
    renderShell({ activeView: 'catalog' });
    expect(screen.getByTestId('nav-catalog')).toHaveClass('is-active');
    expect(screen.getByTestId('nav-dashboard')).not.toHaveClass('is-active');
    expect(screen.getByTestId('mobile-nav-catalog')).toHaveClass('is-active');
  });

  it('EC-2: unknown balance renders an em dash in the pill (never a fake number)', () => {
    renderShell({ balance: null });
    expect(screen.getByTestId('sidebar-balance-value')).toHaveTextContent('—');
    expect(screen.getByTestId('mobile-balance')).toHaveTextContent('— PTS');
  });

  it('AC-6: the pill reflects an updated balance (e.g. after an Edit Profile refetch)', () => {
    const { rerender } = renderShell({ balance: 1250 });
    expect(screen.getByTestId('sidebar-balance-value')).toHaveTextContent('1,250');
    rerender(
      <AppShell balance={2050} displayName="Demo Runner" onLogout={vi.fn()}>
        <p>x</p>
      </AppShell>,
    );
    expect(screen.getByTestId('sidebar-balance-value')).toHaveTextContent('2,050');
    expect(screen.getByTestId('mobile-balance')).toHaveTextContent('2,050 PTS');
  });

  it('keeps the logout contract: clicking the sidebar icon-button calls onLogout', async () => {
    const onLogout = vi.fn();
    const user = userEvent.setup();
    renderShell({ onLogout });

    await user.click(screen.getByTestId('logout-button'));
    expect(onLogout).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('mobile-logout-button'));
    expect(onLogout).toHaveBeenCalledTimes(2);
  });

  it('renders the initial-letter avatar from the display name (D4)', () => {
    renderShell({ displayName: 'Zed Runner' });
    const avatar = screen.getByText('Z');
    expect(avatar).toHaveClass('sidebar-avatar');
  });
});
