import { useEffect, useState } from 'react';
import {
  fetchCatalog,
  generateIdempotencyKey,
  redeemReward,
  formatCost,
  type RedeemApiError,
  type RewardItem,
  type ShippingAddress,
  type Voucher,
} from './api';

/**
 * KAN-7 (US-04) — Reward Catalog view (FR-4.1/FR-4.2/FR-4.3) with the
 * item-detail modal and the "Confirm Atomic Redemption" modal (FR-4.4),
 * styled after project-docs/running_rewards_web_application_mvp.html.
 *
 * Data truthfulness (EC-F): items/balance come from the session-guarded
 * catalog API; failures render a truthful error state with a retry —
 * never fabricated items or balances.
 */

type CatalogFilter = 'all' | 'eligible' | 'instock';

interface CatalogViewProps {
  /** AC-2/AC-5/AC-6: the session owner's live balance (from the API). */
  balance: number;
  /** AC-15: called after a successful redemption (parent navigates to the wallet). */
  onRedeemed: (voucher: Voucher) => void;
}

export default function CatalogView({ balance, onRedeemed }: CatalogViewProps) {
  const [items, setItems] = useState<RewardItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CatalogFilter>('all');
  const [detailItem, setDetailItem] = useState<RewardItem | null>(null);
  const [confirmingItem, setConfirmingItem] = useState<RewardItem | null>(null);

  const loadCatalog = async () => {
    setLoadError(null);
    try {
      const data = await fetchCatalog();
      setItems(data.items);
    } catch {
      // EC-F: truthful empty/error state — never fabricated items.
      setItems(null);
      setLoadError('Could not load the reward catalog. Check your connection and try again.');
    }
  };

  useEffect(() => {
    void loadCatalog();
  }, []);

  const visibleItems = (items ?? []).filter((item) => {
    if (filter === 'instock') return item.stock > 0;
    if (filter === 'eligible') return item.stock > 0 && balance >= item.cost;
    return true;
  });

  return (
    <section className="animate-enter" aria-label="Rewards catalog">
      {/* Catalog header banner (mockup: title + Available Balance tile) */}
      <div className="card catalog-header">
        <div>
          <h2>Rewards Catalog</h2>
          <p className="catalog-sub">
            Exchange your running points for apparel, hydration gear, and race passes (FR-4.1).
          </p>
        </div>
        <div className="catalog-balance-tile" data-testid="catalog-balance-tile">
          <span className="catalog-balance-label">Available Balance</span>
          <span className="catalog-balance-value" data-testid="catalog-balance">
            {balance.toLocaleString('en-US')} PTS
          </span>
        </div>
      </div>

      {/* AC-3: All Items / Eligible Now / In Stock Only */}
      <div className="catalog-filter-row">
        <div className="catalog-filters" role="group" aria-label="Catalog filters">
          <button
            type="button"
            data-testid="catalog-filter-all"
            className={filter === 'all' ? 'catalog-filter is-active' : 'catalog-filter'}
            onClick={() => setFilter('all')}
          >
            All Items
          </button>
          <button
            type="button"
            data-testid="catalog-filter-eligible"
            className={filter === 'eligible' ? 'catalog-filter is-active' : 'catalog-filter'}
            onClick={() => setFilter('eligible')}
          >
            Eligible Now
          </button>
          <button
            type="button"
            data-testid="catalog-filter-instock"
            className={filter === 'instock' ? 'catalog-filter is-active' : 'catalog-filter'}
            onClick={() => setFilter('instock')}
          >
            In Stock Only
          </button>
        </div>
        <span className="catalog-hint">Click any reward item to inspect T&amp;Cs and redeem</span>
      </div>

      {loadError !== null ? (
        <div className="card catalog-error" data-testid="catalog-error" role="status">
          <p>{loadError}</p>
          <button type="button" className="btn-outline" data-testid="catalog-retry" onClick={() => void loadCatalog()}>
            Retry
          </button>
        </div>
      ) : items === null ? (
        <p className="catalog-loading" data-testid="catalog-loading">
          Loading the catalog…
        </p>
      ) : (
        <div className="catalog-grid" data-testid="catalog-grid">
          {visibleItems.map((item) => (
            <CatalogCard key={item.id} item={item} onOpen={() => setDetailItem(item)} />
          ))}
          {visibleItems.length === 0 && (
            <p className="catalog-empty" data-testid="catalog-empty">
              No rewards match this filter right now.
            </p>
          )}
        </div>
      )}

      {detailItem !== null && !confirmingItem && (
        <ItemDetailModal
          item={detailItem}
          balance={balance}
          onClose={() => setDetailItem(null)}
          onRedeem={() => {
            // AC-4: opening the confirm modal changes no state by itself.
            setConfirmingItem(detailItem);
          }}
        />
      )}

      {confirmingItem !== null && (
        <ConfirmRedeemModal
          item={confirmingItem}
          balance={balance}
          onClose={() => setConfirmingItem(null)}
          onRedeemed={(voucher) => {
            setConfirmingItem(null);
            setDetailItem(null);
            onRedeemed(voucher);
          }}
        />
      )}
    </section>
  );
}

/** D3: photographic thumbnail with a neutral fallback when it fails to load. */
function ItemImage({ item, className }: { item: { title: string; image: string }; className: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className={`${className} item-image-fallback`} role="img" aria-label={item.title}>
        <svg fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
          />
        </svg>
      </div>
    );
  }
  return (
    <img
      className={className}
      src={item.image}
      alt={item.title}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

function stockBadge(item: RewardItem): { label: string; className: string } {
  if (item.stock <= 0) return { label: 'Out of Stock', className: 'stock-badge out' };
  if (item.stock === 1) return { label: 'In Stock (1 available)', className: 'stock-badge low' };
  return { label: `In Stock (${item.stock} available)`, className: 'stock-badge in' };
}

const FULFILLMENT_LABELS: Record<RewardItem['fulfillment'], string> = {
  digital: 'Digital Voucher / Partner Store',
  physical: 'Physical Shipping ($0 Fee)',
};

function CatalogCard({ item, onOpen }: { item: RewardItem; onOpen: () => void }) {
  const badge = stockBadge(item);
  return (
    <button type="button" className="catalog-card" data-testid="catalog-card" onClick={onOpen}>
      <div className="catalog-card-media">
        <ItemImage item={item} className="catalog-card-image" />
        <span className={badge.className} data-testid="catalog-card-stock">
          {badge.label}
        </span>
      </div>
      <div className="catalog-card-body">
        <h3 className="catalog-card-title" data-testid="catalog-card-title">
          {item.title}
        </h3>
        <div className="catalog-card-meta">
          <span className="catalog-card-cost" data-testid="catalog-card-cost">
            {formatCost(item.cost)}
          </span>
          <span className="catalog-card-fulfillment">{FULFILLMENT_LABELS[item.fulfillment]}</span>
        </div>
      </div>
    </button>
  );
}

/** AC-4: item detail modal — description, T&Cs, instructions, cost, stock. */
function ItemDetailModal({
  item,
  balance,
  onClose,
  onRedeem,
}: {
  item: RewardItem;
  balance: number;
  onClose: () => void;
  onRedeem: () => void;
}) {
  const badge = stockBadge(item);
  const eligible = item.stock > 0 && balance >= item.cost;
  const shortfall = item.cost - balance;

  return (
    <div className="modal-overlay" data-testid="item-detail-modal">
      <div className="modal-card item-detail-card" role="dialog" aria-modal="true" aria-label={`${item.title} details`}>
        <div className="item-detail-media">
          <ItemImage item={item} className="item-detail-image" />
          <button type="button" className="modal-close" data-testid="detail-close-top" onClick={onClose} aria-label="Close modal">
            ✕
          </button>
          <span className="fulfillment-tag">{FULFILLMENT_LABELS[item.fulfillment]}</span>
        </div>
        <div className="item-detail-body">
          <div className="item-detail-head">
            <div>
              <h2 data-testid="detail-title">{item.title}</h2>
              <div className="item-detail-sub">
                <span className={badge.className} data-testid="detail-stock-label">
                  {badge.label}
                </span>
                <span className="item-detail-balance">
                  Your Balance: <strong>{balance.toLocaleString('en-US')} PTS</strong>
                </span>
              </div>
            </div>
            <div className="catalog-balance-tile">
              <span className="catalog-balance-label">Cost</span>
              <span className="catalog-balance-value">{formatCost(item.cost)}</span>
            </div>
          </div>

          <p className="item-detail-description" data-testid="detail-description">
            {item.description}
          </p>

          <div className="item-detail-terms" data-testid="detail-terms">
            <p className="item-detail-terms-title">Redemption Instructions &amp; Terms (FR-4.2)</p>
            <p data-testid="detail-instructions">{item.terms}</p>
            <p className="item-detail-terms-note">
              Points are deducted atomically upon confirmation and cannot be refunded once issued.
            </p>
          </div>

          <div className="item-detail-actions">
            <button type="button" className="btn-outline" data-testid="detail-close" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              className="btn-primary redeem-button"
              data-testid="detail-redeem-action"
              disabled={!eligible}
              onClick={onRedeem}
            >
              {item.stock <= 0
                ? 'Out of Stock'
                : balance < item.cost
                  ? `Need ${shortfall.toLocaleString('en-US')} more points`
                  : 'Redeem Now'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const EMPTY_ADDRESS: ShippingAddress = { name: '', street: '', city: '', postal_code: '', country: '' };

const ADDRESS_FIELDS: Array<{ key: keyof ShippingAddress; label: string; type: string }> = [
  { key: 'name', label: 'Recipient Name', type: 'text' },
  { key: 'street', label: 'Street', type: 'text' },
  { key: 'city', label: 'City', type: 'text' },
  { key: 'postal_code', label: 'Postal Code', type: 'text' },
  { key: 'country', label: 'Country', type: 'text' },
];

/**
 * AC-8/AC-9/AC-10: "Confirm Atomic Redemption" modal. Shows the atomic
 * summary (idempotency key, current balance, −cost, new balance) and —
 * for physical items only (D2) — the five mandatory shipping-address
 * fields. Cancel/close changes nothing.
 */
function ConfirmRedeemModal({
  item,
  balance,
  onClose,
  onRedeemed,
}: {
  item: RewardItem;
  balance: number;
  onClose: () => void;
  onRedeemed: (voucher: Voucher) => void;
}) {
  // AC-10: a fresh idempotency key per attempt (regenerated on reopen).
  const [idempotencyKey] = useState(() => generateIdempotencyKey());
  const [address, setAddress] = useState<ShippingAddress>(EMPTY_ADDRESS);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof ShippingAddress, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isPhysical = item.fulfillment === 'physical';

  const handleSubmit = async () => {
    setSubmitError(null);
    if (isPhysical) {
      // AC-9: client-side gate — no request is sent with an empty field.
      const errors: Partial<Record<keyof ShippingAddress, string>> = {};
      for (const { key, label } of ADDRESS_FIELDS) {
        if (!address[key].trim()) {
          errors[key] = `${label} is required.`;
        }
      }
      setFieldErrors(errors);
      if (Object.keys(errors).length > 0) return;
    }
    setSubmitting(true);
    try {
      const result = await redeemReward({
        itemId: item.id,
        idempotencyKey,
        address: isPhysical ? address : undefined,
      });
      onRedeemed(result.voucher);
    } catch (error) {
      // AC-12/AC-13/AC-20: explicit, truthful failure state.
      const apiError = error as RedeemApiError;
      if (apiError.fieldErrors) {
        setFieldErrors(apiError.fieldErrors as Partial<Record<keyof ShippingAddress, string>>);
      }
      setSubmitError(apiError.message || 'Transaction rolled back — no points lost.');
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-overlay" data-testid="confirm-redeem-modal">
      <div className="modal-card confirm-card" role="dialog" aria-modal="true" aria-label="Confirm atomic redemption">
        <div className="confirm-head">
          <div className="confirm-icon" aria-hidden="true">
            <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <h3 data-testid="confirm-title">Confirm Atomic Redemption</h3>
          <p className="confirm-sub">
            Executes an atomic database transaction with idempotency protection (FR-4.4).
          </p>
        </div>

        <div className="confirm-summary" data-testid="confirm-summary">
          <div className="confirm-summary-row">
            <span>Selected Reward</span>
            <strong data-testid="confirm-item-title">{item.title}</strong>
          </div>
          <div className="confirm-summary-row">
            <span>Idempotency Key</span>
            <span className="confirm-idem" data-testid="confirm-idempotency-key">
              {idempotencyKey}
            </span>
          </div>
          <div className="confirm-summary-row">
            <span>Current Balance</span>
            <span data-testid="confirm-current-pts">{formatCost(balance)}</span>
          </div>
          <div className="confirm-summary-row confirm-deduction">
            <span>Redemption Deduction</span>
            <span data-testid="confirm-cost-pts">-{formatCost(item.cost)}</span>
          </div>
          <div className="confirm-summary-row confirm-total">
            <span>New Point Balance</span>
            <span data-testid="confirm-remaining-pts">{formatCost(balance - item.cost)}</span>
          </div>
        </div>

        {isPhysical && (
          <div className="address-form" data-testid="address-form">
            <p className="address-form-title">Shipping Address (mandatory)</p>
            {ADDRESS_FIELDS.map(({ key, label, type }) => (
              <label className="address-field" key={key}>
                <span>{label}</span>
                <input
                  type={type}
                  data-testid={`address-${key}`}
                  value={address[key]}
                  onChange={(event) => {
                    setAddress((current) => ({ ...current, [key]: event.target.value }));
                    setFieldErrors((current) => ({ ...current, [key]: undefined }));
                  }}
                />
                {fieldErrors[key] && (
                  <span className="address-field-error" data-testid={`address-${key}-error`}>
                    {fieldErrors[key]}
                  </span>
                )}
              </label>
            ))}
          </div>
        )}

        {submitError !== null && (
          <p className="confirm-error" data-testid="confirm-error" role="alert">
            {submitError}
          </p>
        )}

        <div className="confirm-actions">
          <button type="button" className="btn-outline" data-testid="confirm-cancel" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            data-testid="confirm-submit"
            onClick={() => void handleSubmit()}
            disabled={submitting}
          >
            {submitting ? 'Processing…' : 'Confirm & Issue Voucher'}
          </button>
        </div>
      </div>
    </div>
  );
}
