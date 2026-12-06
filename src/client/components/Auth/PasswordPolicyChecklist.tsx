import { checkPasswordPolicy } from '../shared/validation';
import { cx } from '../shared/cx';

export interface PasswordPolicyChecklistProps {
  password: string;
  /** Id so the password input can reference it via aria-describedby. */
  id?: string;
}

/** Live R1.1 checklist: 8+ characters, 1 uppercase letter, 1 number. Updates on every keystroke. */
export function PasswordPolicyChecklist({ password, id }: PasswordPolicyChecklistProps) {
  const p = checkPasswordPolicy(password);
  const rules = [
    { met: p.minLength, label: '8+ characters' },
    { met: p.uppercase, label: '1 uppercase letter' },
    { met: p.digit, label: '1 number' },
  ];
  return (
    <div id={id} className="mt-2.5 space-y-1.5 rounded-xl border border-slate-200/80 bg-slate-50 p-3">
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Password must have</p>
      <ul className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-3">
        {rules.map((r) => (
          <li key={r.label} className={cx('flex items-center gap-1.5 font-medium', r.met ? 'text-emerald-700' : 'text-slate-500')}>
            <span
              aria-hidden="true"
              className={cx(
                'flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold',
                r.met ? 'bg-emerald-100 text-emerald-700' : 'border border-slate-300 bg-white text-transparent',
              )}
            >
              ✓
            </span>
            <span>{r.label}</span>
            <span className="sr-only">{r.met ? '(met)' : '(not met)'}</span>
          </li>
        ))}
      </ul>
      {!p.maxLength ? <p className="text-xs font-medium text-rose-600">Maximum 128 characters.</p> : null}
    </div>
  );
}
