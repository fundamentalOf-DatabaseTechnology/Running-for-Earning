import { useState } from 'react';
import { createEmptyProfile, isValidPastDate, type UserProfile } from './storage';

interface ProfileFormProps {
  initialProfile?: UserProfile;
  /**
   * Called on every field change so the caller can persist the draft
   * (EC-1: a typed draft survives a relaunch mid-form).
   */
  onDraftChange?: (profile: UserProfile) => void;
  /** Back to the carousel (per the StrideRewards design); optional for reuse. */
  onBack?: () => void;
  /** AC-6: called only when the submission passes AC-7 validation. */
  onSubmit: (profile: UserProfile) => void;
}

const GENDER_OPTIONS = ['Female', 'Male', 'Non-binary', 'Prefer not to say'] as const;

/**
 * FR-2.3 (AC-5): mandatory fields — Display Name, Gender (with a
 * "Prefer not to say" option) and Date of Birth; optional fields —
 * Weight, Height, Weekly Running Goal, explicitly marked "(optional)".
 *
 * AC-6/AC-7/EC-3: the only validation in the MVP is that mandatory fields
 * are non-empty and DOB is a valid past date. No min-age, range or unit
 * rules apply. (The design's number min/max and slider are NOT applied —
 * the spec mandates no range validation in the MVP.)
 */
export default function ProfileForm({ initialProfile, onDraftChange, onBack, onSubmit }: ProfileFormProps) {
  const [profile, setProfile] = useState<UserProfile>(initialProfile ?? createEmptyProfile());
  const [errors, setErrors] = useState<string[]>([]);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});

  const update = (field: keyof UserProfile) => (value: string) => {
    const next = { ...profile, [field]: value };
    setProfile(next);
    onDraftChange?.(next);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nameEmpty = profile.displayName.trim() === '';
    const genderEmpty = profile.gender === '';
    const dobEmpty = profile.dateOfBirth.trim() === '';
    const dobInvalid = !dobEmpty && !isValidPastDate(profile.dateOfBirth);

    const nextErrors: string[] = [];
    if (nameEmpty) {
      nextErrors.push('Display Name is required.');
    }
    if (genderEmpty) {
      nextErrors.push('Please select a gender (or "Prefer not to say").');
    }
    if (dobEmpty) {
      nextErrors.push('Date of Birth is required.');
    } else if (dobInvalid) {
      nextErrors.push('Date of Birth must be a valid past date.');
    }

    setErrors(nextErrors);
    setInvalid({
      displayName: nameEmpty,
      gender: genderEmpty,
      dateOfBirth: dobEmpty || dobInvalid,
    });

    if (nextErrors.length === 0) {
      // AC-6: valid submission, optional fields may be empty (stored as "").
      onSubmit({ ...profile, displayName: profile.displayName.trim() });
    }
    // AC-7: otherwise stay on the form; is_onboarded remains false.
  };

  return (
    <div className="ob-stage ob-profile-stage">
      <div className="ob-stage-head">
        <h2>Configure Your Running Profile</h2>
        <p className="sub">Personalize your profile so every run and reward is truly yours.</p>
      </div>

      {errors.length > 0 && (
        <div className="error-banner" role="alert" data-testid="profile-form-errors">
          <ul>
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate>
        <div className="field-grid">
          <div className={invalid.displayName ? 'ob-field span-2 is-invalid' : 'ob-field span-2'}>
            <label htmlFor="displayName" className="required">
              Display Name
            </label>
            <input
              id="displayName"
              type="text"
              placeholder="Enter your runner name"
              autoComplete="nickname"
              value={profile.displayName}
              onChange={(e) => update('displayName')(e.target.value)}
            />
            {invalid.displayName && <p className="field-error">Display Name is required.</p>}
          </div>

          <div className={invalid.gender ? 'ob-field is-invalid' : 'ob-field'}>
            <label htmlFor="gender">Gender</label>
            <select id="gender" value={profile.gender} onChange={(e) => update('gender')(e.target.value)}>
              <option value="">Select gender</option>
              {GENDER_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
            {invalid.gender && <p className="field-error">Please select a gender (or "Prefer not to say").</p>}
          </div>

          <div className={invalid.dateOfBirth ? 'ob-field is-invalid' : 'ob-field'}>
            <label htmlFor="dateOfBirth">Date of Birth</label>
            <input
              id="dateOfBirth"
              type="date"
              value={profile.dateOfBirth}
              onChange={(e) => update('dateOfBirth')(e.target.value)}
            />
            {invalid.dateOfBirth && <p className="field-error">Date of Birth must be a valid past date.</p>}
          </div>

          <div className="ob-field">
            <label htmlFor="weight">
              Weight <span className="opt">(optional)</span>
            </label>
            <input
              id="weight"
              type="text"
              inputMode="decimal"
              placeholder="e.g. 68"
              value={profile.weight}
              onChange={(e) => update('weight')(e.target.value)}
            />
          </div>

          <div className="ob-field">
            <label htmlFor="height">
              Height <span className="opt">(optional)</span>
            </label>
            <input
              id="height"
              type="text"
              inputMode="decimal"
              placeholder="e.g. 175"
              value={profile.height}
              onChange={(e) => update('height')(e.target.value)}
            />
          </div>

          <div className="ob-field span-2">
            <label htmlFor="weeklyRunningGoal">
              Weekly Running Goal <span className="opt">(optional)</span>
            </label>
            <input
              id="weeklyRunningGoal"
              type="text"
              placeholder="e.g. 15 km per week"
              value={profile.weeklyRunningGoal}
              onChange={(e) => update('weeklyRunningGoal')(e.target.value)}
            />
          </div>
        </div>

        <div className="ob-footer" style={{ marginTop: 16 }}>
          <button type="button" className="btn-outline" data-testid="profile-back" onClick={onBack}>            ← Back
          </button>
          <button type="submit" className="btn-primary" data-testid="profile-submit">
            Continue to Permissions →
          </button>
        </div>
      </form>
    </div>
  );
}
