import type { ReactNode } from 'react';
import { cx } from './cx';

export type AlertTone = 'error' | 'warning' | 'info' | 'success';

export interface AlertProps {
  tone?: AlertTone;
  title?: ReactNode;
  children?: ReactNode;
  /** Buttons rendered under the message (e.g. Retry). */
  action?: ReactNode;
  className?: string;
}

const TONE: Record<AlertTone, { box: string; title: string; body: string; icon: string }> = {
  error: { box: 'bg-rose-50 border-rose-200', title: 'text-rose-800', body: 'text-rose-700', icon: 'text-rose-600' },
  warning: { box: 'bg-amber-50 border-amber-200', title: 'text-amber-950', body: 'text-amber-800', icon: 'text-amber-600' },
  info: { box: 'bg-indigo-50 border-indigo-200', title: 'text-indigo-950', body: 'text-indigo-800', icon: 'text-indigo-600' },
  success: { box: 'bg-emerald-50 border-emerald-200', title: 'text-emerald-900', body: 'text-emerald-800', icon: 'text-emerald-600' },
};

const ICON_PATH: Record<AlertTone, string> = {
  error: 'M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z',
  warning: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
  info: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  success: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
};

/** Inline banner. Errors use role="alert" (announced immediately); others use role="status". */
export function Alert({ tone = 'info', title, children, action, className }: AlertProps) {
  const t = TONE[tone];
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cx('rounded-2xl border p-4 text-sm', t.box, className)}>
      <div className="flex items-start gap-3">
        <svg className={cx('mt-0.5 h-5 w-5 shrink-0', t.icon)} fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d={ICON_PATH[tone]} />
        </svg>
        <div className="min-w-0 flex-1 space-y-1">
          {title ? <p className={cx('font-bold', t.title)}>{title}</p> : null}
          {children ? <div className={cx('leading-relaxed', t.body)}>{children}</div> : null}
          {action ? <div className="flex flex-wrap gap-2 pt-2">{action}</div> : null}
        </div>
      </div>
    </div>
  );
}
