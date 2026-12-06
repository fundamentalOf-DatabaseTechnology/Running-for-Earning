import type { ReactNode } from 'react';
import { cx } from './cx';

export type BadgeTone = 'success' | 'danger' | 'warning' | 'neutral' | 'brand' | 'solidDanger' | 'solidWarning';

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}

const TONE: Record<BadgeTone, string> = {
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  danger: 'bg-rose-50 text-rose-700 border-rose-200',
  warning: 'bg-amber-50 text-amber-800 border-amber-200',
  neutral: 'bg-slate-100 text-slate-700 border-slate-300',
  brand: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  solidDanger: 'bg-rose-600 text-white border-rose-600',
  solidWarning: 'bg-amber-500 text-white border-amber-500',
};

export function Badge({ tone = 'neutral', children, className }: BadgeProps) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-bold',
        TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
