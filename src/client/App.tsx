import { useEffect, useState } from 'react';
import HomeDashboard from './dashboard/HomeDashboard';
import Navbar from './components/Navbar';
import OnboardingFlow from './onboarding/OnboardingFlow';
import {
  clearOnboardingStep,
  readIsOnboarded,
  readOnboardingStep,
  readUserId,
  readUserProfile,
  writeIsOnboarded,
  writeUserId,
  writeUserProfile,
  type UserProfile,
} from './onboarding/storage';
import { fetchUser, submitOnboarding } from './onboarding/api';

/**
 * KAN-5 gate (visual design: "StrideRewards" onboarding view).
 *
 * AC-1: a brand-new user (no DB record) enters the onboarding flow.
 * AC-2: an onboarded user lands directly on the dashboard and never sees
 * onboarding again. The DB row is the source of truth; localStorage is a
 * fallback cache for when the API is unreachable.
 * EC-1: an incomplete onboarding resumes where it was left.
 *
 * The site navbar is hidden while onboarding (the flow card has its own
 * dark top bar per the design) and shown on the dashboard.
 */
export default function App() {
  const [phase, setPhase] = useState<'loading' | 'onboarding' | 'dashboard'>('loading');
  const [profile, setProfile] = useState<UserProfile | null>(null);
  // AC-12: real balance from the API (null = unknown, e.g. API unreachable).
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const cachedId = readUserId();
      if (cachedId === null) {
        setPhase('onboarding');
        return;
      }
      try {
        const user = await fetchUser(cachedId);
        if (cancelled) return;
        if (!user) {
          setPhase('onboarding');
          return;
        }
        setProfile(toProfile(user));
        setBalance(typeof user.balance === 'number' ? user.balance : null);
        setPhase(user.is_onboarded ? 'dashboard' : 'onboarding');
      } catch {
        // API unreachable: fall back to the cached flag (never blocks the flow).
        if (!cancelled) {
          setPhase(readIsOnboarded() ? 'dashboard' : 'onboarding');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleComplete = async (completed: UserProfile) => {
    const user = await submitOnboarding({
      displayName: completed.displayName,
      gender: completed.gender,
      dateOfBirth: completed.dateOfBirth,
      weightKg: completed.weight,
      heightCm: completed.height,
      weeklyGoalKm: completed.weeklyRunningGoal,
    });
    // Persist the DB-assigned id so the next launch reads the authoritative
    // row (AC-2; QA rework 1) and the welcome-bonus balance (AC-12).
    if (user && typeof user.id === 'number') {
      writeUserId(user.id);
    }
    writeIsOnboarded(true);
    writeUserProfile(completed);
    clearOnboardingStep();
    setProfile(user ? toProfile(user) : completed);
    setBalance(user && typeof user.balance === 'number' ? user.balance : null);
    setPhase('dashboard');
  };

  if (phase === 'loading') {
    return <p style={{ padding: 24 }}>Loading…</p>;
  }

  if (phase === 'onboarding') {
    // The onboarding card carries its own dark top bar (per design).
    return <OnboardingFlow initialStep={readOnboardingStep()} initialProfile={readUserProfile() ?? profile ?? undefined} onComplete={handleComplete} />;
  }

  return (
    <>
      <Navbar dashboardActive />
      <main className="app-main">
        <HomeDashboard profile={profile ?? emptyProfile()} balance={balance} />
      </main>
    </>
  );
}

function emptyProfile(): UserProfile {
  return {
    displayName: '',
    gender: '',
    dateOfBirth: '',
    weight: '',
    height: '',
    weeklyRunningGoal: '',
  };
}

function toProfile(user: {
  display_name: string;
  gender: string | null;
  date_of_birth: string;
  weight_kg: string | number | null;
  height_cm: string | number | null;
  weekly_goal_km: string | number | null;
}): UserProfile {
  return {
    displayName: user.display_name,
    gender: user.gender ?? '',
    dateOfBirth: user.date_of_birth,
    weight: user.weight_kg === null ? '' : String(user.weight_kg),
    height: user.height_cm === null ? '' : String(user.height_cm),
    weeklyRunningGoal: user.weekly_goal_km === null ? '' : String(user.weekly_goal_km),
  };
}
