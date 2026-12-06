import { useState, type FormEvent } from 'react';
import { GENDER_OPTIONS, LIMITS } from '../constants';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { SelectField } from '../shared/SelectField';
import { TextField } from '../shared/TextField';
import { hasErrors, todayISO, validateProfile } from '../shared/validation';
import type { FieldErrors, Gender, ProfileFormValues } from '../types';
import { WeeklyGoalSlider } from './WeeklyGoalSlider';

export interface ProfileFormProps {
  /** Controlled values (persist them as the localStorage draft, R2.8). */
  values: ProfileFormValues;
  onChange: (values: ProfileFormValues) => void;
  /** "Continue to Permissions": called only after client validation passes (no API call here). */
  onContinue: (values: ProfileFormValues) => void;
  onBack: () => void;
  /** Server `fields` from a 400 VALIDATION_ERROR on POST /onboarding (keys: display_name, gender, date_of_birth, weight_kg, height_cm, weekly_goal_km). */
  fieldErrors?: FieldErrors | null;
  /** Override "today" (YYYY-MM-DD) for tests; defaults to the local date. */
  today?: string;
}

/** Step 2 (R2.3, R2.4): running profile form with inline validation. */
export function ProfileForm({ values, onChange, onContinue, onBack, fieldErrors, today }: ProfileFormProps) {
  const [localErrors, setLocalErrors] = useState<FieldErrors>({});
  const maxDob = (() => {
    const t = new Date(`${today ?? todayISO()}T00:00:00`);
    t.setDate(t.getDate() - 1);
    return todayISO(t);
  })();

  const err = (k: keyof ProfileFormValues) => localErrors[k] ?? fieldErrors?.[k];
  const update = <K extends keyof ProfileFormValues>(k: K, v: ProfileFormValues[K]) => {
    if (localErrors[k]) setLocalErrors({ ...localErrors, [k]: undefined });
    onChange({ ...values, [k]: v });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const errs = validateProfile(values, today);
    setLocalErrors(errs);
    if (!hasErrors(errs)) onContinue(values);
  };

  const anyError = hasErrors(localErrors) || hasErrors(fieldErrors);

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-6 p-6 sm:p-10" aria-labelledby="ob-profile-heading">
      <div>
        <h2 id="ob-profile-heading" className="text-2xl font-extrabold text-slate-900">
          Set up your running profile
        </h2>
        <p className="mt-1 text-sm text-slate-500">This personalizes your weekly distance target. Fields marked * are required.</p>
      </div>

      {anyError ? <Alert tone="error" title="Please fix the highlighted fields." /> : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          containerClassName="sm:col-span-2"
          label="Display name"
          required
          autoComplete="nickname"
          maxLength={LIMITS.display_name_max}
          placeholder="Enter your runner name"
          value={values.display_name}
          onChange={(e) => update('display_name', e.target.value)}
          error={err('display_name')}
        />
        <SelectField
          label="Gender (optional)"
          options={GENDER_OPTIONS}
          value={values.gender}
          onChange={(e) => update('gender', e.target.value as Gender)}
          error={err('gender')}
        />
        <TextField
          label="Date of birth"
          type="date"
          required
          autoComplete="bday"
          min={LIMITS.dob_min}
          max={maxDob}
          value={values.date_of_birth}
          onChange={(e) => update('date_of_birth', e.target.value)}
          error={err('date_of_birth')}
        />
        <TextField
          label="Weight (kg)"
          type="number"
          inputMode="decimal"
          required
          step={0.1}
          min={LIMITS.weight_kg.min}
          max={LIMITS.weight_kg.max}
          placeholder="e.g. 68"
          value={values.weight_kg}
          onChange={(e) => update('weight_kg', e.target.value)}
          error={err('weight_kg')}
          hint={`${LIMITS.weight_kg.min}–${LIMITS.weight_kg.max} kg, one decimal max`}
        />
        <TextField
          label="Height (cm)"
          type="number"
          inputMode="decimal"
          required
          step={0.1}
          min={LIMITS.height_cm.min}
          max={LIMITS.height_cm.max}
          placeholder="e.g. 175"
          value={values.height_cm}
          onChange={(e) => update('height_cm', e.target.value)}
          error={err('height_cm')}
          hint={`${LIMITS.height_cm.min}–${LIMITS.height_cm.max} cm`}
        />
        <div className="sm:col-span-2">
          <WeeklyGoalSlider value={values.weekly_goal_km} onChange={(km) => update('weekly_goal_km', km)} error={err('weekly_goal_km')} />
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
        <Button variant="secondary" onClick={onBack}>
          ← Back
        </Button>
        <Button type="submit">Continue to Permissions →</Button>
      </div>
    </form>
  );
}
