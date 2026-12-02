import { useState } from 'react';
import { isValidPastDate, type UserProfile } from '../onboarding/storage';

interface EditProfileFormProps {
  /** AC-3: pre-filled with the user's current stored values. */
  initialProfile: UserProfile;
  email: string;
  /** AC-4: called only when the submission passes the onboarding validation rules. */
  onSave: (profile: UserProfile) => void;
  onCancel: () => void;
  saving: boolean;
  error: string | null;
}

const GENDER_OPTIONS = ['Female', 'Male', 'Non-binary', 'Prefer not to say'] as const;

/**
 * KAN-6 (FR-3.1, AC-3/AC-4): Edit Profile form on the dashboard.
 *
 * - All profile fields are pre-filled with the current stored values;
 *   empty optional fields stay empty.
 * - Same validation rules as onboarding (AC-4): mandatory Display Name /
 *   Gender / DOB valid-past-date; optional fields may be left empty.
 * - The save reuses POST /api/onboarding's once-only upsert semantics
 *   (an already-onboarded user never gets another ledger entry), handled
 *   by the parent via onSave.
 */
export default function EditProfileForm({
  initialProfile,
  email,
  onSave,
  onCancel,
  saving,
  error,
}: EditProfileFormProps) {
  const [profile, setProfile] = useState<UserProfile>(initialProfile);
  const [errors, setErrors] = useState<string[]>([]);
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});

  const update = (field: keyof UserProfile) => (value: string) => {
    setProfile((prev) => ({ ...prev, [field]: value }));
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nameEmpty = profile.displayName.trim() === '';
    const genderEmpty = profile.gender === '';
    const dobEmpty = profile.dateOfBirth.trim() === '';
    const dobInvalid = !dobEmpty && !isValidPastDate(profile.dateOfBirth);

    const nextErrors: string[] = [];
    if (nameEmpty) nextErrors.push('Display Name is required.');
    if (genderEmpty) nextErrors.push('Please select a gender (or "Prefer not to say").');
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
      onSave({ ...profile, displayName: profile.displayName.trim() });
    }
  };

  return (
    <div className="card edit-profile-card" data-testid="edit-profile-form">
      <div className="ob-stage-head">
        <h2>Edit Profile</h2>
        <p className="sub">Update your runner profile. Email is managed by your account.</p>
      </div>

      {(errors.length > 0 || error !== null) && (
        <div className="error-banner" role="alert" data-testid="edit-profile-errors">
          <ul>
            {errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
            {error !== null && errors.length === 0 && <li>{error}</li>}
          </ul>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate>
        <div className="field-grid">
          <div className={invalid.displayName ? 'ob-field span-2 is-invalid' : 'ob-field span-2'}>
            <label htmlFor="editDisplayName" className="required">
              Display Name
            </label>
            <input
              id="editDisplayName"
              type="text"
              autoComplete="nickname"
              value={profile.displayName}
              onChange={(e) => update('displayName')(e.target.value)}
            />
            {invalid.displayName && <p className="field-error">Display Name is required.</p>}
          </div>

          <div className="ob-field">
            <label htmlFor="editEmail">Email</label>
            <input id="editEmail" type="email" value={email} disabled readOnly />
          </div>

          <div className={invalid.gender ? 'ob-field is-invalid' : 'ob-field'}>
            <label htmlFor="editGender">Gender</label>
            <select
              id="editGender"
              value={profile.gender}
              onChange={(e) => update('gender')(e.target.value)}
            >
              <option value="">Select gender</option>
              {GENDER_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
            {invalid.gender && (
              <p className="field-error">Please select a gender (or "Prefer not to say").</p>
            )}
          </div>

          <div className={invalid.dateOfBirth ? 'ob-field is-invalid' : 'ob-field'}>
            <label htmlFor="editDateOfBirth">Date of Birth</label>
            <input
              id="editDateOfBirth"
              type="date"
              value={profile.dateOfBirth}
              onChange={(e) => update('dateOfBirth')(e.target.value)}
            />
            {invalid.dateOfBirth && (
              <p className="field-error">Date of Birth must be a valid past date.</p>
            )}
          </div>

          <div className="ob-field">
            <label htmlFor="editWeight">
              Weight <span className="opt">(optional)</span>
            </label>
            <input
              id="editWeight"
              type="text"
              inputMode="decimal"
              placeholder="e.g. 68"
              value={profile.weight}
              onChange={(e) => update('weight')(e.target.value)}
            />
          </div>

          <div className="ob-field">
            <label htmlFor="editHeight">
              Height <span className="opt">(optional)</span>
            </label>
            <input
              id="editHeight"
              type="text"
              inputMode="decimal"
              placeholder="e.g. 175"
              value={profile.height}
              onChange={(e) => update('height')(e.target.value)}
            />
          </div>

          <div className="ob-field span-2">
            <label htmlFor="editWeeklyRunningGoal">
              Weekly Running Goal <span className="opt">(optional)</span>
            </label>
            <input
              id="editWeeklyRunningGoal"
              type="text"
              placeholder="e.g. 15 km per week"
              value={profile.weeklyRunningGoal}
              onChange={(e) => update('weeklyRunningGoal')(e.target.value)}
            />
          </div>
        </div>

        <div className="ob-footer" style={{ marginTop: 16 }}>
          <button
            type="button"
            className="btn-outline"
            data-testid="edit-profile-cancel"
            onClick={onCancel}
            disabled={saving}
          >
            Cancel
          </button>
          <button type="submit" className="btn-primary" data-testid="edit-profile-save" disabled={saving}>
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
}
