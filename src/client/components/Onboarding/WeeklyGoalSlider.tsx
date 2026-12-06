import { useId } from 'react';
import { WEEKLY_GOAL_SLIDER } from '../constants';

export interface WeeklyGoalSliderProps {
  value: number;
  onChange: (km: number) => void;
  error?: string | null;
  disabled?: boolean;
}

/** Weekly running goal slider: 5–60 km, step 5, default 15, with 5 / 30 / 60 km markers (mockup). */
export function WeeklyGoalSlider({ value, onChange, error, disabled }: WeeklyGoalSliderProps) {
  const id = useId();
  const { min, max, step } = WEEKLY_GOAL_SLIDER;
  return (
    <div className="space-y-2.5 rounded-2xl border border-indigo-100 bg-indigo-50/80 p-4">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className="text-xs font-bold uppercase tracking-wider text-indigo-950">
          Weekly running goal <span className="text-rose-500" aria-hidden="true">*</span>
        </label>
        <span className="font-mono text-base font-extrabold text-indigo-600" aria-hidden="true">
          {value} km / week
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={`${value} kilometers per week`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="rr-range w-full"
      />
      <div className="flex justify-between font-mono text-[11px] text-slate-500" aria-hidden="true">
        <span>5 km (Casual)</span>
        <span>30 km (Active)</span>
        <span>60 km (Marathon)</span>
      </div>
      {error ? (
        <p id={`${id}-error`} className="text-xs font-medium text-rose-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}
