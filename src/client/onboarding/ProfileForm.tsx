import { useState } from 'react';
import { createEmptyProfile, isValidPastDate, type UserProfile } from './storage';

interface ProfileFormProps {
  initialProfile?: UserProfile;
  /**
   * Called on every field change so the caller can persist the draft
   * (EC-1: a typed draft survives a relaunch mid-form).
   */
  onDraftChange?: (profile: UserProfile) => void;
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
 * rules apply.
 */
export default function ProfileForm({ initialProfile, onDraftChange, onSubmit }: ProfileFormProps) {
  const [profile, setProfile] = useState<UserProfile>(initialProfile ?? createEmptyProfile());
  const [errors, setErrors] = useState<string[]>([]);

  const update = (field: keyof UserProfile) => (value: string) => {
    const next = { ...profile, [field]: value };
    setProfile(next);
    onDraftChange?.(next);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const nextErrors: string[] = [];
    if (profile.displayName.trim() === '') {
      nextErrors.push('Display Name is required.');
    }
    if (profile.gender === '') {
      nextErrors.push('Please select a gender (or "Prefer not to say").');
    }
    if (profile.dateOfBirth.trim() === '') {
      nextErrors.push('Date of Birth is required.');
    } else if (!isValidPastDate(profile.dateOfBirth)) {
      nextErrors.push('Date of Birth must be a valid past date.');
    }

    setErrors(nextErrors);
    if (nextErrors.length === 0) {
      // AC-6: valid submission, optional fields may be empty (stored as "").
      onSubmit({ ...profile, displayName: profile.displayName.trim() });
    }
    // AC-7: otherwise stay on the profile form; is_onboarded remains false.
  };

  return (
    <section aria-label="Profile setup">
      <h2>Set up your profile</h2>

      {errors.length > 0 && (
        <ul role="alert" data-testid="profile-form-errors">
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}

      <form onSubmit={handleSubmit} noValidate>
        <label htmlFor="displayName">Display Name</label>
        <input
          id="displayName"
          type="text"
          value={profile.displayName}
          onChange={(e) => update('displayName')(e.target.value)}
        />

        <label htmlFor="gender">Gender</label>
        <select
          id="gender"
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

        <label htmlFor="dateOfBirth">Date of Birth</label>
        <input
          id="dateOfBirth"
          type="date"
          value={profile.dateOfBirth}
          onChange={(e) => update('dateOfBirth')(e.target.value)}
        />

        <label htmlFor="weight">Weight (optional)</label>
        <input
          id="weight"
          type="text"
          value={profile.weight}
          onChange={(e) => update('weight')(e.target.value)}
        />

        <label htmlFor="height">Height (optional)</label>
        <input
          id="height"
          type="text"
          value={profile.height}
          onChange={(e) => update('height')(e.target.value)}
        />

        <label htmlFor="weeklyRunningGoal">Weekly Running Goal (optional)</label>
        <input
          id="weeklyRunningGoal"
          type="text"
          value={profile.weeklyRunningGoal}
          onChange={(e) => update('weeklyRunningGoal')(e.target.value)}
        />

        <button type="submit" data-testid="profile-submit">
          Continue
        </button>
      </form>
    </section>
  );
}
