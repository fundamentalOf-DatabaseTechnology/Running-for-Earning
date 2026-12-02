import { useState } from 'react';

/**
 * Shared reward-item image with the neutral fallback (KAN-7 D3/D5):
 * renders the photographic thumbnail and, when the image fails to
 * load, a neutral bag-icon placeholder — the app never fabricates
 * imagery and no emoji stand-ins are used. Used by BOTH the catalog
 * cards/detail modal (D3) and the wallet voucher cards (D5) so the
 * fallback behavior stays identical everywhere.
 */
export interface ItemImageSource {
  title: string;
  image: string;
}

export function ItemImage({ item, className }: { item: ItemImageSource; className: string }) {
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
