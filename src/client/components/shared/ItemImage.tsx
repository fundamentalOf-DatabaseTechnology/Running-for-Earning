import { useState } from 'react';
import { cx } from './cx';

export interface ItemImageProps {
  /** The API's `image` field (= COALESCE(image_url, image) on the server). `null`, "" or whitespace shows the fallback. */
  src: string | null;
  /** Use the item title. Pass "" only when the image is purely decorative next to visible text. */
  alt: string;
  /** Size the box here (e.g. `h-full w-full` inside a fixed-height parent) so loading or failing never shifts layout. */
  className?: string;
}

/**
 * Reward photo (BRD D3/D5) with a neutral gift-icon fallback.
 * States: has image -> `<img>` (object-cover, lazy, async decode); no image (`null`/empty) -> fallback;
 * load error (`onError`) -> fallback. The error is remembered per URL, so a new `src` retries immediately.
 */
export function ItemImage({ src, alt, className }: ItemImageProps) {
  const url = src?.trim() || null;
  // Store the URL that failed rather than a boolean: a changed `src` is never treated as failed (no stale fallback frame).
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // Forget the error whenever `src` changes, so A (failed) -> B -> A retries A.
  const [prevUrl, setPrevUrl] = useState(url);
  if (prevUrl !== url) {
    setPrevUrl(url);
    setFailedUrl(null);
  }

  if (!url || failedUrl === url) {
    return (
      <div
        role={alt ? 'img' : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
        data-testid="item-image-fallback"
        className={cx('flex items-center justify-center bg-gradient-to-br from-indigo-100 to-violet-100 text-indigo-400', className)}
      >
        <svg className="h-1/3 max-h-16 w-1/3 max-w-16" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7" />
        </svg>
      </div>
    );
  }
  return (
    <img
      key={url}
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailedUrl(url)}
      className={cx('block bg-slate-100 object-cover', className)}
    />
  );
}
