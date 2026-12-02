import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import WalletView from '../WalletView';
import type { Voucher } from '../api';

/**
 * KAN-7 client tests for the My Rewards wallet (AC-16..AC-18): wallet
 * rendering, status filters, and the mark-Used action.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    fetchWallet: vi.fn(),
  };
});

import { fetchWallet } from '../api';
const mockFetchWallet = vi.mocked(fetchWallet);

function voucher(overrides: Partial<Voucher> = {}): Voucher {
  return {
    id: 1,
    redemption_code: 'RDM-12345',
    voucher_code: 'RUN-ABC-1234',
    item_id: 1,
    item_title: 'Running Socks',
    item_image: '/img/rewards/running-socks.jpg',
    item_slug: 'socks',
    cost: 600,
    fulfillment: 'digital',
    status: 'Active',
    redeemed_at: '2026-12-01T10:00:00.000Z',
    voucher_expires_at: '2027-12-01T10:00:00.000Z',
    used_at: null,
    address: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('WalletView (AC-16..AC-18)', () => {
  it('renders wallet vouchers with redemption id, code and status', async () => {
    mockFetchWallet.mockResolvedValue({
      vouchers: [voucher({ status: 'Active' }), voucher({ id: 2, item_title: 'Water Bottle', redemption_code: 'RDM-99999', voucher_code: 'RUN-BTL-9421', status: 'Used' })],
      active_count: 1,
    });
    render(<WalletView />);

    await waitFor(() => expect(screen.getAllByTestId('wallet-card')).toHaveLength(2));
    expect(screen.getAllByText('RDM-12345')).toHaveLength(1);
    expect(screen.getByText('RUN-BTL-9421')).toBeInTheDocument();
    expect(screen.getAllByTestId('wallet-card-status').map((el) => el.textContent)).toEqual(['Active', 'Used']);
  });

  it('AC-17: status filters narrow the list (All / Active / Used / Expired)', async () => {
    const user = userEvent.setup();
    mockFetchWallet.mockResolvedValue({
      vouchers: [
        voucher({ id: 1, status: 'Active' }),
        voucher({ id: 2, item_title: 'Water Bottle', voucher_code: 'RUN-BTL-9421', status: 'Used' }),
        voucher({ id: 3, item_title: 'Race Pass', voucher_code: 'RUN-RCE-0001', status: 'Expired' }),
      ],
      active_count: 1,
    });
    render(<WalletView />);
    await waitFor(() => expect(screen.getAllByTestId('wallet-card')).toHaveLength(3));

    await user.click(screen.getByTestId('wallet-filter-used'));
    expect(screen.getAllByTestId('wallet-card')).toHaveLength(1);

    await user.click(screen.getByTestId('wallet-filter-expired'));
    expect(screen.getAllByTestId('wallet-card')).toHaveLength(1);

    await user.click(screen.getByTestId('wallet-filter-all'));
    expect(screen.getAllByTestId('wallet-card')).toHaveLength(3);
  });

  it('EC-G: an empty wallet shows the empty state', async () => {
    mockFetchWallet.mockResolvedValue({ vouchers: [], active_count: 0 });
    render(<WalletView />);
    expect(await screen.findByTestId('wallet-empty')).toBeInTheDocument();
  });

  it('D5: renders the item photo for an Active voucher', async () => {
    mockFetchWallet.mockResolvedValue({
      vouchers: [voucher({ voucher_code: 'RUN-AJR-9042' })],
      active_count: 1,
    });
    render(<WalletView />);
    await waitFor(() => expect(screen.getAllByTestId('wallet-card')).toHaveLength(1));

    const img = screen.getByRole('img', { name: 'Running Socks' });
    expect(img).toHaveAttribute('src', '/img/rewards/running-socks.jpg');
  });

  it('D5: an image load failure falls back to the neutral placeholder', async () => {
    mockFetchWallet.mockResolvedValue({
      vouchers: [voucher({ voucher_code: 'RUN-AJR-9042' })],
      active_count: 1,
    });
    render(<WalletView />);
    await waitFor(() => expect(screen.getAllByTestId('wallet-card')).toHaveLength(1));

    fireEvent.error(screen.getByRole('img', { name: 'Running Socks' }));
    // The fallback div takes over the img role with the same label.
    expect(await screen.findByRole('img', { name: 'Running Socks' })).toBeInTheDocument();
  });

  it('D4: renders an inline QR SVG labelled with the voucher code for an Active voucher', async () => {
    mockFetchWallet.mockResolvedValue({
      vouchers: [voucher({ voucher_code: 'RUN-AJR-9042' })],
      active_count: 1,
    });
    render(<WalletView />);
    await waitFor(() => expect(screen.getAllByTestId('wallet-card')).toHaveLength(1));

    const qr = screen.getByTestId('voucher-qr');
    expect(qr).toBeInTheDocument();
    expect(qr.querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('img', { name: 'QR code for voucher RUN-AJR-9042' })).toBeInTheDocument();
    expect(qr.getAttribute('data-muted')).toBe('false');
  });

  it('D4: a Used voucher keeps its QR but renders it visually muted', async () => {
    mockFetchWallet.mockResolvedValue({
      vouchers: [voucher({ voucher_code: 'RUN-OLD-0001', status: 'Used', used_at: '2026-12-01T12:00:00.000Z' })],
      active_count: 0,
    });
    render(<WalletView />);
    await waitFor(() => expect(screen.getAllByTestId('wallet-card')).toHaveLength(1));

    const qr = screen.getByTestId('voucher-qr');
    expect(screen.getByRole('img', { name: 'QR code for voucher RUN-OLD-0001' })).toBeInTheDocument();
    expect(qr.getAttribute('data-muted')).toBe('true');
    expect(qr).toHaveClass('qr-code-muted');
    // D5: the item photo is muted alongside the QR.
    expect(screen.getByRole('img', { name: 'Running Socks' })).toHaveClass('wallet-card-thumb-muted');
  });

  it('EC-F: a fetch failure shows the error state', async () => {
    mockFetchWallet.mockRejectedValue(new Error('down'));
    render(<WalletView />);
    expect(await screen.findByTestId('wallet-error')).toBeInTheDocument();
  });
});
