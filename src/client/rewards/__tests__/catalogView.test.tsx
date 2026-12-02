import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CatalogView from '../CatalogView';
import type { RewardItem } from '../api';

/**
 * KAN-7 client tests for the Reward Catalog view (AC-1..AC-10, AC-12) and
 * the D2 conditional shipping-address capture. The API module is mocked —
 * the server-side behavior is covered by server/test/rewards.api.test.ts.
 */

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    fetchCatalog: vi.fn(),
    redeemReward: vi.fn(),
  };
});

import { fetchCatalog, redeemReward } from '../api';
const mockFetchCatalog = vi.mocked(fetchCatalog);
const mockRedeem = vi.mocked(redeemReward);

const DIGITAL: RewardItem = {
  id: 1,
  slug: 'socks',
  title: 'Running Socks',
  description: 'Compression running socks.',
  terms: 'Voucher valid at partner stores. Non-refundable.',
  cost: 600,
  stock: 8,
  fulfillment: 'digital',
  image: '/img/rewards/running-socks.jpg',
  voucher_valid_days: 365,
};

const PHYSICAL: RewardItem = { ...DIGITAL, id: 2, slug: 'bottle', title: 'Insulated Water Bottle', cost: 500, stock: 15, fulfillment: 'physical' };

const OUT_OF_STOCK: RewardItem = { ...DIGITAL, id: 3, slug: 'jacket', title: 'Windbreaker Jacket', cost: 1500, stock: 0 };

function items(...list: RewardItem[]): { items: RewardItem[]; balance: number } {
  return { items: list, balance: 1000 };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFetchCatalog.mockResolvedValue(items(DIGITAL, PHYSICAL, OUT_OF_STOCK));
});

describe('CatalogView (AC-1/AC-2/AC-3)', () => {
  it('renders the catalog grid from the API with cost, stock badge and balance', async () => {
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);

    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    expect(screen.getAllByTestId('catalog-card-title')[0]).toHaveTextContent('Running Socks');
    expect(screen.getAllByTestId('catalog-card-stock').some((el) => el.textContent === 'Out of Stock')).toBe(true);
    expect(screen.getByTestId('catalog-balance')).toHaveTextContent('1,000 PTS');
  });

  it('AC-3: Eligible Now / In Stock Only filters narrow the grid', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={300} onRedeemed={vi.fn()} />); // balance 300: only nothing eligible (min cost 500/600)
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));

    await user.click(screen.getByTestId('catalog-filter-eligible'));
    expect(screen.getByTestId('catalog-empty')).toBeInTheDocument();

    await user.click(screen.getByTestId('catalog-filter-instock'));
    expect(screen.getAllByTestId('catalog-card')).toHaveLength(2); // jacket excluded (stock 0)

    await user.click(screen.getByTestId('catalog-filter-all'));
    expect(screen.getAllByTestId('catalog-card')).toHaveLength(3);
  });

  it('EC-F: an API failure renders a truthful error state with retry', async () => {
    mockFetchCatalog.mockRejectedValueOnce(new Error('down'));
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    expect(await screen.findByTestId('catalog-error')).toBeInTheDocument();
  });
});

describe('Item detail modal (AC-4..AC-7)', () => {
  it('AC-4: shows description, T&Cs, cost, stock and closes without changes', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));

    await user.click(screen.getAllByTestId('catalog-card')[0]);
    expect(screen.getByTestId('item-detail-modal')).toBeInTheDocument();
    expect(screen.getByTestId('detail-title')).toHaveTextContent('Running Socks');
    expect(screen.getByTestId('detail-description')).toHaveTextContent('Compression running socks.');
    expect(screen.getByTestId('detail-terms')).toHaveTextContent('Non-refundable.');

    await user.click(screen.getByTestId('detail-close'));
    expect(screen.queryByTestId('item-detail-modal')).toBeNull();
  });

  it('AC-5: an eligible item enables "Redeem Now"', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[0]);
    expect(screen.getByTestId('detail-redeem-action')).toBeEnabled();
  });

  it('AC-6: an insufficient balance disables the action with the computed shortfall', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={300} onRedeemed={vi.fn()} />); // 300 vs 600 → "Need 300 more points"
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[0]);
    const action = screen.getByTestId('detail-redeem-action');
    expect(action).toBeDisabled();
    expect(action).toHaveTextContent('Need 300 more points');
  });

  it('AC-7: an out-of-stock item shows a disabled "Out of Stock" action', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={5000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[2]); // jacket
    const action = screen.getByTestId('detail-redeem-action');
    expect(action).toBeDisabled();
    expect(action).toHaveTextContent('Out of Stock');
  });
});

describe('Confirm Atomic Redemption modal (AC-8..AC-10, AC-12, D2)', () => {
  it('AC-8/AC-10: digital item shows the atomic summary without an address form', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[0]);
    await user.click(screen.getByTestId('detail-redeem-action'));

    expect(screen.getByTestId('confirm-redeem-modal')).toBeInTheDocument();
    expect(screen.getByTestId('confirm-idempotency-key').textContent).toMatch(/^idem_[0-9a-f]{8}$/);
    expect(screen.getByTestId('confirm-current-pts')).toHaveTextContent('1,000 PTS');
    expect(screen.getByTestId('confirm-cost-pts')).toHaveTextContent('-600 PTS');
    expect(screen.getByTestId('confirm-remaining-pts')).toHaveTextContent('400 PTS');
    expect(screen.queryByTestId('address-form')).toBeNull();
  });

  it('AC-8/D2: a physical item shows the mandatory shipping-address form', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[1]); // bottle (physical)
    await user.click(screen.getByTestId('detail-redeem-action'));
    expect(screen.getByTestId('address-form')).toBeInTheDocument();
  });

  it('AC-9: an empty address field blocks submission without a request', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[1]);
    await user.click(screen.getByTestId('detail-redeem-action'));
    await user.click(screen.getByTestId('confirm-submit'));

    expect(await screen.findByTestId('address-name-error')).toBeInTheDocument();
    expect(mockRedeem).not.toHaveBeenCalled();
  });

  it('AC-11: a valid confirmation sends the idempotency key and reports success', async () => {
    const user = userEvent.setup();
    const onRedeemed = vi.fn();
    mockRedeem.mockResolvedValueOnce({
      outcome: 'created',
      voucher: {
        id: 9,
        redemption_code: 'RDM-12345',
        voucher_code: 'RUN-ABC-1234',
        item_id: 2,
        item_title: 'Insulated Water Bottle',
        item_image: '/img/rewards/water-bottle.jpg',
        item_slug: 'bottle',
        cost: 500,
        fulfillment: 'physical',
        status: 'Active',
        redeemed_at: new Date().toISOString(),
        voucher_expires_at: new Date().toISOString(),
        used_at: null,
        address: null,
      },
    });
    render(<CatalogView balance={1000} onRedeemed={onRedeemed} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[1]);
    await user.click(screen.getByTestId('detail-redeem-action'));

    await user.type(screen.getByTestId('address-name'), 'Ada Runner');
    await user.type(screen.getByTestId('address-street'), '1 Main St');
    await user.type(screen.getByTestId('address-city'), 'Springfield');
    await user.type(screen.getByTestId('address-postal_code'), '12345');
    await user.type(screen.getByTestId('address-country'), 'Norway');
    await user.click(screen.getByTestId('confirm-submit'));

    await waitFor(() => expect(onRedeemed).toHaveBeenCalledTimes(1));
    expect(mockRedeem).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 2, idempotencyKey: expect.stringMatching(/^idem_/) }),
    );
  });

  it('AC-12: a server rollback surfaces the explicit failure message', async () => {
    const user = userEvent.setup();
    mockRedeem.mockRejectedValueOnce(Object.assign(new Error('Transaction rolled back — no points lost.'), { code: 'ROLLED_BACK' }));
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[0]);
    await user.click(screen.getByTestId('detail-redeem-action'));
    await user.click(screen.getByTestId('confirm-submit'));

    expect(await screen.findByTestId('confirm-error')).toHaveTextContent('Transaction rolled back — no points lost.');
  });

  it('AC-8: cancelling changes nothing (no redeem request)', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[0]);
    await user.click(screen.getByTestId('detail-redeem-action'));
    await user.click(screen.getByTestId('confirm-cancel'));
    expect(screen.queryByTestId('confirm-redeem-modal')).toBeNull();
    expect(mockRedeem).not.toHaveBeenCalled();
  });

  it('Rework 1: the confirm modal keeps its styled class contract', async () => {
    const user = userEvent.setup();
    render(<CatalogView balance={1000} onRedeemed={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('catalog-card')).toHaveLength(3));
    await user.click(screen.getAllByTestId('catalog-card')[0]);
    await user.click(screen.getByTestId('detail-redeem-action'));

    // Structural classes the stylesheet (.confirm-*) depends on — guards
    // against class-name typos that would leave the modal unstyled.
    expect(screen.getByTestId('confirm-redeem-modal').querySelector('.confirm-card')).not.toBeNull();
    expect(screen.getByTestId('confirm-summary')).toHaveClass('confirm-summary');
    expect(screen.getByTestId('confirm-idempotency-key')).toHaveClass('confirm-idem');
  });
});
