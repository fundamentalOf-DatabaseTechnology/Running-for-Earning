// @vitest-environment jsdom
/**
 * Sprint 3 component tests: shared/ItemImage (reward photo with gift-icon fallback) and the CatalogCard
 * accessible name, per the "S3 UX pass -> For QA" checklist in .agents/work/handoff.md.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CatalogCard } from '../../src/client/components/Catalog/CatalogCard';
import { ItemImage } from '../../src/client/components/shared/ItemImage';
import type { CatalogItem } from '../../src/client/components/types';

afterEach(cleanup);

const A = 'https://cdn.example.test/rewards/3/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png';
const B = 'https://cdn.example.test/rewards/3/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp';

describe('ItemImage', () => {
  it('a URL renders an <img> with src, alt, loading="lazy", decoding="async" and object-cover', () => {
    render(<ItemImage src={A} alt="Running Socks" className="h-full w-full" />);
    const img = screen.getByRole('img', { name: 'Running Socks' });
    expect(img.tagName).toBe('IMG');
    expect(img).toHaveAttribute('src', A);
    expect(img).toHaveAttribute('alt', 'Running Socks');
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(img).toHaveAttribute('decoding', 'async');
    expect(img).toHaveClass('object-cover', 'h-full', 'w-full');
    expect(screen.queryByTestId('item-image-fallback')).not.toBeInTheDocument();
  });

  it('a URL with surrounding whitespace is trimmed', () => {
    render(<ItemImage src={`  ${A}  `} alt="Socks" />);
    expect(screen.getByRole('img', { name: 'Socks' })).toHaveAttribute('src', A);
  });

  it.each([
    ['null', null],
    ['empty string', ''],
    ['whitespace', '  '],
  ])('%s renders the fallback (no <img>), labelled with the alt text', (_label, src) => {
    const { container } = render(<ItemImage src={src} alt="Running Socks" />);
    const fb = screen.getByTestId('item-image-fallback');
    expect(fb).toHaveAttribute('role', 'img');
    expect(fb).toHaveAttribute('aria-label', 'Running Socks');
    expect(container.querySelector('img')).toBeNull();
  });

  it('fallback with alt="" is hidden from assistive tech (decorative)', () => {
    render(<ItemImage src={null} alt="" />);
    const fb = screen.getByTestId('item-image-fallback');
    expect(fb).toHaveAttribute('aria-hidden', 'true');
    expect(fb).not.toHaveAttribute('role');
  });

  it('onError switches to the fallback', () => {
    const { container } = render(<ItemImage src={A} alt="Socks" />);
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByTestId('item-image-fallback')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('a src change after an error retries with <img>; switching back to the previously failed URL retries it too', () => {
    const { container, rerender } = render(<ItemImage src={A} alt="Socks" />);
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByTestId('item-image-fallback')).toBeInTheDocument();

    rerender(<ItemImage src={B} alt="Socks" />);
    expect(container.querySelector('img')).toHaveAttribute('src', B);
    expect(screen.queryByTestId('item-image-fallback')).not.toBeInTheDocument();

    rerender(<ItemImage src={A} alt="Socks" />);
    expect(container.querySelector('img')).toHaveAttribute('src', A);

    // And it can fail again.
    fireEvent.error(container.querySelector('img')!);
    expect(screen.getByTestId('item-image-fallback')).toBeInTheDocument();
  });

  it('going from a URL to null shows the fallback; back to the URL shows the <img>', () => {
    const { container, rerender } = render(<ItemImage src={A} alt="Socks" />);
    rerender(<ItemImage src={null} alt="Socks" />);
    expect(screen.getByTestId('item-image-fallback')).toBeInTheDocument();
    rerender(<ItemImage src={A} alt="Socks" />);
    expect(container.querySelector('img')).toHaveAttribute('src', A);
  });
});

describe('CatalogCard with a real image', () => {
  const item = (image: string | null): CatalogItem => ({
    id: 3,
    slug: 'running-socks',
    title: 'Running Socks',
    cost: 1000,
    stock: 4,
    in_stock: true,
    fulfillment: 'physical',
    image,
  });

  it('the accessible name of the card button is unchanged whether or not an image is set (alt does not leak in)', () => {
    const { unmount } = render(<CatalogCard item={item(null)} balance={5000} onSelect={vi.fn()} />);
    const nameWithout = screen.getByRole('button').getAttribute('aria-label');
    const accNameWithout = screen.getByRole('button', { name: /^Running Socks, .* points/ });
    expect(accNameWithout).toBeInTheDocument();
    unmount();

    render(<CatalogCard item={item(A)} balance={5000} onSelect={vi.fn()} />);
    const btn = screen.getByRole('button', { name: /^Running Socks, .* points, in stock\. View & Redeem\.$/ });
    expect(btn.getAttribute('aria-label')).toBe(nameWithout);
    // The image itself is the item photo with alt = title, inside a fixed-height box.
    const img = btn.querySelector('img')!;
    expect(img).toHaveAttribute('src', A);
    expect(img).toHaveAttribute('alt', 'Running Socks');
    expect(img).toHaveClass('object-cover', 'h-full', 'w-full');
    expect(img.parentElement).toHaveClass('h-40', 'w-full');
  });

  it('a failing card image falls back inside the same fixed box; out-of-stock stays grayscale', () => {
    render(<CatalogCard item={{ ...item(A), stock: 0, in_stock: false }} balance={5000} onSelect={vi.fn()} />);
    const btn = screen.getByRole('button', { name: /out of stock/ });
    const img = btn.querySelector('img')!;
    expect(img).toHaveClass('grayscale');
    fireEvent.error(img);
    const fb = screen.getByTestId('item-image-fallback');
    expect(fb.parentElement).toHaveClass('h-40', 'w-full');
    expect(btn.querySelector('img')).toBeNull();
  });
});
