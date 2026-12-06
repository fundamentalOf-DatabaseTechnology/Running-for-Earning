import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { Modal } from '../shared/Modal';
import { Spinner } from '../shared/Spinner';
import { formatPoints } from '../shared/format';
import { ItemImage } from '../shared/ItemImage';
import type { CatalogError, LoadStatus, RewardItemDetail } from '../types';
import { FULFILLMENT_LABEL } from './eligibility';
import { RedeemButton } from './RedeemButton';

export interface ItemDetailModalProps {
  open: boolean;
  /** `item` from GET /api/rewards/items/:id (null while loading). */
  item: RewardItemDetail | null;
  /** `balance` from the same response. */
  balance: number | null;
  status: LoadStatus;
  /** UNKNOWN_ITEM (404) → "no longer available"; anything else → retryable error. */
  error?: CatalogError | null;
  onClose: () => void;
  /** Opens the Confirm Redemption modal (only reachable when eligible). */
  onRedeem: () => void;
  onRetry?: () => void;
}

/** FR-4.2 item detail: image, fulfillment type, stock, cost, balance, description, terms, Redeem button (3 states). */
export function ItemDetailModal({ open, item, balance, status, error, onClose, onRedeem, onRetry }: ItemDetailModalProps) {
  const ready = status === 'ready' && item;
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={ready ? item.title : status === 'loading' ? 'Loading reward' : 'Reward details'}
      hideTitle={!!ready}
      banner={
        ready ? (
          <div className="relative h-44 w-full sm:h-52">
            <ItemImage src={item.image} alt={item.title} className="h-full w-full" />
            <span className="absolute bottom-3 left-4 rounded-full bg-white/90 px-3 py-1 text-xs font-bold text-slate-800 shadow-sm">
              {FULFILLMENT_LABEL[item.fulfillment]}
            </span>
          </div>
        ) : undefined
      }
      footer={
        ready ? (
          <div className="flex items-center gap-3">
            <Button variant="secondary" size="lg" onClick={onClose}>
              Close
            </Button>
            <RedeemButton balance={balance} cost={item.cost} stock={item.stock} onRedeem={onRedeem} />
          </div>
        ) : undefined
      }
    >
      {status === 'loading' ? (
        <div className="flex justify-center py-10 text-indigo-600">
          <Spinner size="lg" label="Loading reward details" />
        </div>
      ) : null}

      {status === 'error' ? (
        error?.code === 'UNKNOWN_ITEM' ? (
          <Alert tone="warning" title="This reward is no longer available." action={<Button variant="secondary" size="sm" onClick={onClose}>Back to catalog</Button>} />
        ) : (
          <Alert
            tone="error"
            title="We couldn't load this reward."
            action={
              onRetry ? (
                <Button variant="secondary" size="sm" onClick={onRetry}>
                  Try again
                </Button>
              ) : undefined
            }
          />
        )
      ) : null}

      {ready ? (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xl font-extrabold text-slate-900" aria-hidden="true">
                {item.title}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                {item.stock > 0 ? (
                  <span className="font-bold text-emerald-600">In Stock ({item.stock} available)</span>
                ) : (
                  <span className="font-bold text-rose-600">Out of Stock</span>
                )}
                <span className="text-slate-300" aria-hidden="true">
                  •
                </span>
                <span className="text-slate-500">
                  Your balance: <strong className="font-mono text-slate-800">{balance == null ? '—' : `${formatPoints(balance)} PTS`}</strong>
                </span>
              </div>
            </div>
            <div className="shrink-0 rounded-2xl border border-indigo-100 bg-indigo-50 px-3.5 py-2 text-right">
              <span className="block text-[10px] font-bold uppercase text-indigo-500">Cost</span>
              <span className="font-mono text-base font-extrabold text-indigo-700">{formatPoints(item.cost)} PTS</span>
            </div>
          </div>

          <p className="text-sm leading-relaxed text-slate-600">{item.description}</p>

          <div className="space-y-1.5 rounded-2xl border border-slate-200/80 bg-slate-50 p-4 text-xs text-slate-600">
            <p className="font-bold text-slate-900">Redemption terms</p>
            <p className="whitespace-pre-line">{item.terms}</p>
            <p>Your voucher is valid for {item.voucher_valid_days} days after redemption.</p>
            {item.fulfillment === 'physical' ? <p>You'll enter a shipping address on the next step.</p> : null}
            <p className="text-slate-500">Points are deducted when you confirm and can't be refunded once a voucher is issued.</p>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
