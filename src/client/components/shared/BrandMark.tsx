import { cx } from './cx';

/** Default product name. Doc §7 brands the as-built app "Running & Earning" (the mockup says "StrideRewards"). */
export const DEFAULT_APP_NAME = 'Running & Earning';

export interface BrandMarkProps {
  appName?: string;
  /** "dark" = white text for dark panels. */
  theme?: 'light' | 'dark';
  size?: 'sm' | 'md';
  className?: string;
}

export function BrandMark({ appName = DEFAULT_APP_NAME, theme = 'light', size = 'md', className }: BrandMarkProps) {
  return (
    <div className={cx('flex items-center gap-3', className)}>
      <div
        className={cx(
          'flex items-center justify-center rounded-xl bg-gradient-to-tr from-indigo-500 to-violet-500 shadow-lg shadow-indigo-500/30',
          size === 'md' ? 'h-10 w-10' : 'h-8 w-8',
        )}
        aria-hidden="true"
      >
        <svg className={size === 'md' ? 'h-5 w-5 text-white' : 'h-4 w-4 text-white'} fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
      </div>
      <span className={cx('font-extrabold tracking-tight', size === 'md' ? 'text-lg' : 'text-base', theme === 'dark' ? 'text-white' : 'text-slate-900')}>
        {appName}
      </span>
    </div>
  );
}
