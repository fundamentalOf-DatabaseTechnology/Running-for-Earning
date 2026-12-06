import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';
import { Spinner } from './Spinner';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'success'
  | 'danger'
  | 'warning'
  | 'volt'
  | 'inverse'
  | 'caution'
  | 'muted';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, disables the button and sets aria-busy. Use for submitting states. */
  loading?: boolean;
  /** Text shown while loading (e.g. "Signing in…"). Defaults to the children. */
  loadingText?: ReactNode;
  fullWidth?: boolean;
  leftIcon?: ReactNode;
}

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-indigo-600 text-white shadow-md shadow-indigo-200 enabled:hover:bg-indigo-700',
  secondary: 'border border-slate-300 bg-white text-slate-700 enabled:hover:bg-slate-50',
  ghost: 'text-slate-600 enabled:hover:bg-indigo-50 enabled:hover:text-indigo-700',
  success: 'bg-emerald-600 text-white shadow-lg shadow-emerald-200 enabled:hover:bg-emerald-700',
  danger: 'bg-rose-600 text-white enabled:hover:bg-rose-700',
  warning: 'bg-amber-600 text-white enabled:hover:bg-amber-700',
  volt: 'bg-volt-400 text-slate-950 shadow-md enabled:hover:bg-volt-500',
  inverse: 'bg-white/10 text-white enabled:hover:bg-white/20',
  /** Disabled "Need N more points" look (amber). */
  caution: 'border border-amber-300 bg-amber-100 text-amber-900',
  /** Disabled "Out of Stock" look (grey). */
  muted: 'bg-slate-200 text-slate-600',
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'min-h-9 px-3 py-2 text-xs',
  md: 'min-h-11 px-5 py-2.5 text-sm',
  lg: 'min-h-12 px-5 py-3.5 text-sm',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'md',
    loading = false,
    loadingText,
    fullWidth = false,
    leftIcon,
    className,
    disabled,
    children,
    type = 'button',
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-xl font-bold transition',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2',
        'disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none',
        VARIANT[variant],
        SIZE[size],
        fullWidth && 'w-full',
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner size="sm" label="" /> : leftIcon}
      <span>{loading && loadingText ? loadingText : children}</span>
    </button>
  );
});
