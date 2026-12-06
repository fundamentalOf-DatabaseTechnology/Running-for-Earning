import { cx } from '../shared/cx';
import { formatPoints } from '../shared/format';
import { ItemImage } from '../shared/ItemImage';
import type { CatalogItem } from '../types';
import { FULFILLMENT_LABEL, getRedeemEligibility } from './eligibility';
import { StockBadge } from './StockBadge';

export interface CatalogCardProps {
  item: CatalogItem;
  balance: number | null;
  /** Opens the item detail. */
  onSelect: (itemId: number) => void;
}

/** Catalog card: image, title, cost, In Stock / Out of Stock badge, eligibility hint. The whole card is one button. */
export function CatalogCard({ item, balance, onSelect }: CatalogCardProps) {
  const e = getRedeemEligibility(balance, item.cost, item.stock);
  const hint =
    e.state === 'out_of_stock' ? 'Out of Stock' : e.state === 'insufficient' ? `Need ${formatPoints(e.pointsNeeded)} more` : e.state === 'enabled' ? 'View & Redeem' : 'View details';

  return (
    <button
      type="button"
      onClick={() => onSelect(item.id)}
      aria-label={`${item.title}, ${formatPoints(item.cost)} points, ${item.stock > 0 ? 'in stock' : 'out of stock'}. ${hint}.`}
      className="group flex w-full flex-col justify-between overflow-hidden rounded-3xl border border-slate-200/90 bg-white text-left shadow-sm transition hover:border-indigo-300 hover:shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
    >
      <div className="w-full">
        {/* Fixed-height box: real photos of any aspect ratio are cropped (object-cover); load/fail never shifts the grid. */}
        <div className="relative h-40 w-full shrink-0 overflow-hidden bg-slate-100">
          <ItemImage src={item.image} alt={item.title} className={cx('h-full w-full transition-transform duration-200 group-hover:scale-105', item.stock <= 0 && 'grayscale')} />
          <StockBadge stock={item.stock} className="absolute right-3 top-3" />
        </div>
        <div className="space-y-1.5 p-5">
          <span className="text-[11px] font-semibold text-slate-500">{FULFILLMENT_LABEL[item.fulfillment]}</span>
          <h3 className="text-base font-extrabold text-slate-900 group-hover:text-indigo-600">{item.title}</h3>
        </div>
      </div>
      <div className="flex w-full items-center justify-between gap-2 px-5 pb-5 pt-1" aria-hidden="true">
        <div>
          <span className="block text-[10px] font-bold uppercase text-slate-400">Cost</span>
          <span className="font-mono text-base font-extrabold text-indigo-600">{formatPoints(item.cost)} PTS</span>
        </div>
        <span
          className={cx(
            'rounded-xl px-3.5 py-2 text-xs font-bold',
            e.state === 'out_of_stock' && 'bg-slate-100 text-slate-500',
            e.state === 'insufficient' && 'border border-amber-200 bg-amber-50 text-amber-800',
            e.state === 'enabled' && 'bg-indigo-600 text-white shadow-sm group-hover:bg-indigo-700',
            e.state === 'balance_unavailable' && 'bg-slate-100 text-slate-600',
          )}
        >
          {hint}
        </span>
      </div>
    </button>
  );
}
