import { useEffect, useMemo, useState } from 'react';
import { fetchWallet, markVoucherUsed, type Voucher } from './api';
import { ItemImage } from './ItemImage';
import { encodeText, toSvgPath } from './qrcode';

/**
 * KAN-7 (US-04) — My Rewards wallet (FR-4.5). Shows the session owner's
 * vouchers with All/Active/Used/Expired filters (AC-17) and a mark-Used
 * action (AC-18). Status is computed on read by the API (D1).
 */

interface WalletViewProps {
  /** Notifies the shell so the "My Rewards (n)" badge stays current. */
  onActiveCountChange?: (activeCount: number) => void;
}

export default function WalletView({ onActiveCountChange }: WalletViewProps) {
  const [vouchers, setVouchers] = useState<Voucher[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'Active' | 'Used' | 'Expired'>('all');

  const loadWallet = async () => {
    setLoadError(null);
    try {
      const data = await fetchWallet();
      setVouchers(data.vouchers);
      onActiveCountChange?.(data.active_count);
    } catch {
      // EC-F: truthful error state — never fabricated vouchers.
      setVouchers(null);
      setLoadError('Could not load your rewards. Check your connection and try again.');
    }
  };

  useEffect(() => {
    void loadWallet();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  const visible = (vouchers ?? []).filter((voucher) =>
    filter === 'all' ? true : voucher.status === filter,
  );

  return (
    <section className="animate-enter" aria-label="My rewards wallet">
      <div className="card wallet-header">
        <div>
          <h2>My Rewards Wallet</h2>
          <p className="catalog-sub">
            Manage your redeemed vouchers, Redemption IDs, and fulfillment codes (FR-4.5).
          </p>
        </div>
      </div>

      <div className="wallet-filter-row">
        <div className="wallet-tabs" role="group" aria-label="Wallet status filter">
          {(['all', 'Active', 'Used', 'Expired'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              className={filter === tab ? 'wallet-tab is-active' : 'wallet-tab'}
              data-testid={`wallet-filter-${tab.toLowerCase()}`}
              onClick={() => setFilter(tab)}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {loadError !== null ? (
        <div className="card catalog-error" data-testid="wallet-error" role="status">
          <p>{loadError}</p>
          <button type="button" className="btn-outline" data-testid="wallet-retry" onClick={() => void loadWallet()}>
            Retry
          </button>
        </div>
      ) : vouchers === null ? (
        <p className="catalog-loading" data-testid="wallet-loading">
          Loading your rewards…
        </p>
      ) : visible.length === 0 ? (
        <div className="card wallet-empty" data-testid="wallet-empty">
          {filter === 'all' ? (
            <>
              <p>No rewards redeemed yet.</p>
              <p className="wallet-empty-hint">
                Redeem your first reward from the Reward Catalog — your vouchers will appear here.
              </p>
            </>
          ) : (
            <p>No vouchers with this status.</p>
          )}
        </div>
      ) : (
        <div className="wallet-grid">
          {visible.map((voucher) => (
            <WalletCard key={voucher.id} voucher={voucher} onMarked={() => void loadWallet()} />
          ))}
        </div>
      )}
    </section>
  );
}

function WalletCard({ voucher, onMarked }: { voucher: Voucher; onMarked: () => void }) {
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const markUsed = async () => {
    setMarking(true);
    setError(null);
    try {
      await markVoucherUsed(voucher.id);
      onMarked();
    } catch {
      setError('Could not update the voucher. Try again.');
    } finally {
      setMarking(false);
    }
  };

  return (
    <div className="wallet-card" data-testid="wallet-card">
      <div className="wallet-card-body">
        <ItemImage
          item={{ title: voucher.item_title, image: voucher.item_image }}
          className={voucher.status === 'Active' ? 'wallet-card-thumb' : 'wallet-card-thumb wallet-card-thumb-muted'}
        />
        <div className="wallet-card-main">
          <div className="wallet-card-title-row">
          <h3 data-testid="wallet-card-title">{voucher.item_title}</h3>
          <span className={`voucher-status status-${voucher.status.toLowerCase()}`} data-testid="wallet-card-status">
            {voucher.status}
          </span>
        </div>
        <dl className="wallet-card-meta">
          <div>
            <dt>Redemption ID</dt>
            <dd data-testid="wallet-card-redemption-id">{voucher.redemption_code}</dd>
          </div>
          <div>
            <dt>Voucher Code</dt>
            <dd data-testid="wallet-card-voucher-code">{voucher.voucher_code}</dd>
          </div>
          <div>
            <dt>Redeemed</dt>
            <dd data-testid="wallet-card-redeemed-at">{voucher.redeemed_at.slice(0, 10)}</dd>
          </div>
        </dl>
        {voucher.address !== null && (
          <p className="wallet-card-address" data-testid="wallet-card-address">
            Ship to: {voucher.address.name}, {voucher.address.street}, {voucher.address.city},{' '}
            {voucher.address.postal_code}, {voucher.address.country}
          </p>
        )}
        {error !== null && (
          <p className="wallet-card-error" role="alert">
            {error}
          </p>
        )}
        {voucher.status === 'Active' && (
          <button type="button" className="btn-outline wallet-use-button" data-testid="wallet-mark-used" onClick={() => void markUsed()} disabled={marking}>
            {marking ? 'Marking…' : 'Mark Used'}
          </button>
        )}
        </div>
        <VoucherQrCode voucher={voucher} />
      </div>
    </div>
  );
}

/**
 * D4: the voucher's QR code, rendered locally as an inline SVG from the
 * vendored encoder — payload is exactly the voucher_code (the token a
 * fulfillment partner scans). Shown for every status; Used/Expired QRs are
 * visually muted while the status badge still communicates the state.
 */
function VoucherQrCode({ voucher }: { voucher: Voucher }) {
  const { size, path } = useMemo(() => {
    const matrix = encodeText(voucher.voucher_code);
    return { size: matrix.length, path: toSvgPath(matrix) };
  }, [voucher.voucher_code]);

  const label = `QR code for voucher ${voucher.voucher_code}`;
  return (
    <div
      className={voucher.status === 'Active' ? 'qr-code' : 'qr-code qr-code-muted'}
      data-testid="voucher-qr"
      data-muted={voucher.status === 'Active' ? 'false' : 'true'}
    >
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={label}
        shapeRendering="crispEdges"
      >
        <title>{label}</title>
        <rect width={size} height={size} fill="var(--surface)" />
        <path d={path} fill="var(--slate-900)" />
      </svg>
    </div>
  );
}
