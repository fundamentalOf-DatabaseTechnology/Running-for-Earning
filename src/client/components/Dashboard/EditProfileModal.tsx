import { useEffect, useId, useState, type FormEvent } from 'react';
import { LIMITS } from '../constants';
import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { Modal } from '../shared/Modal';
import { TextField } from '../shared/TextField';
import { hasErrors, validateEditProfile } from '../shared/validation';
import type { EditProfileValues, FieldErrors, ProfileError } from '../types';

export interface EditProfileModalProps {
  open: boolean;
  /** Controlled values. Initialise with `createEditProfileValues(user)`. */
  values: EditProfileValues;
  onChange: (values: EditProfileValues) => void;
  onClose: () => void;
  /** Called after client validation passes. Convert with `toProfilePatch(values)` → PATCH /api/profile. */
  onSave: (values: EditProfileValues) => void;
  /** True while PATCH is in flight (modal locked). */
  saving?: boolean;
  /**
   * Last PATCH error: VALIDATION_ERROR (`fields` inline), ONBOARDING_INCOMPLETE,
   * UNAUTHENTICATED, NETWORK_ERROR, INTERNAL_ERROR / MALFORMED_JSON.
   */
  error?: ProfileError | null;
}

const ERROR_COPY: Partial<Record<ProfileError['code'], string>> = {
  ONBOARDING_INCOMPLETE: 'Finish onboarding before editing your profile.',
  UNAUTHENTICATED: 'Your session has expired. Please sign in again.',
  NETWORK_ERROR: "We couldn't reach the server. Your changes weren't saved. Try again.",
  INTERNAL_ERROR: "Something went wrong on our side. Your changes weren't saved.",
  MALFORMED_JSON: "Something went wrong on our side. Your changes weren't saved.",
};

/** R3.8 / UX note 4: edit display name, weight, height, weekly goal. Email, gender and DOB are not editable. */
export function EditProfileModal({ open, values, onChange, onClose, onSave, saving = false, error }: EditProfileModalProps) {
  const [localErrors, setLocalErrors] = useState<FieldErrors>({});
  useEffect(() => {
    if (open) setLocalErrors({});
  }, [open]);

  const serverFields = error?.code === 'VALIDATION_ERROR' ? error.fields ?? {} : {};
  const err = (k: keyof EditProfileValues) => localErrors[k] ?? serverFields[k];
  const update = (k: keyof EditProfileValues, v: string) => {
    if (localErrors[k]) setLocalErrors({ ...localErrors, [k]: undefined });
    onChange({ ...values, [k]: v });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const errs = validateEditProfile(values);
    setLocalErrors(errs);
    if (!hasErrors(errs)) onSave(values);
  };

  const formId = useId();
  const bannerText = error ? ERROR_COPY[error.code] ?? (error.code === 'VALIDATION_ERROR' && !error.fields ? error.error ?? 'Please check your details.' : undefined) : undefined;

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!saving}
      title="Edit runner profile"
      footer={
        <div className="grid grid-cols-2 gap-3">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={saving} loadingText="Saving…">
            Save Changes
          </Button>
        </div>
      }
    >
      <form id={formId} noValidate onSubmit={handleSubmit} className="space-y-3">
        {bannerText ? <Alert tone="error" title={bannerText} /> : null}
        <TextField
          label="Display name"
          required
          maxLength={LIMITS.display_name_max}
          value={values.display_name}
          onChange={(e) => update('display_name', e.target.value)}
          error={err('display_name')}
          disabled={saving}
        />
        <div className="grid grid-cols-2 gap-3">
          <TextField
            label="Weight (kg)"
            type="number"
            inputMode="decimal"
            step={0.1}
            min={LIMITS.weight_kg.min}
            max={LIMITS.weight_kg.max}
            required
            value={values.weight_kg}
            onChange={(e) => update('weight_kg', e.target.value)}
            error={err('weight_kg')}
            disabled={saving}
          />
          <TextField
            label="Height (cm)"
            type="number"
            inputMode="decimal"
            step={0.1}
            min={LIMITS.height_cm.min}
            max={LIMITS.height_cm.max}
            required
            value={values.height_cm}
            onChange={(e) => update('height_cm', e.target.value)}
            error={err('height_cm')}
            disabled={saving}
          />
        </div>
        <TextField
          label="Weekly running goal (km)"
          type="number"
          inputMode="decimal"
          step={0.1}
          min={LIMITS.weekly_goal_km.min}
          max={LIMITS.weekly_goal_km.max}
          required
          value={values.weekly_goal_km}
          onChange={(e) => update('weekly_goal_km', e.target.value)}
          error={err('weekly_goal_km')}
          hint={`${LIMITS.weekly_goal_km.min}–${LIMITS.weekly_goal_km.max} km`}
          disabled={saving}
        />
      </form>
    </Modal>
  );
}
