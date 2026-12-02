import { useEffect, useState } from 'react';
import ProfileDashboard from './dashboard/ProfileDashboard';
import OnboardingFlow from './onboarding/OnboardingFlow';
import LoginForm from './auth/LoginForm';
import { fetchCurrentUser, logoutRequest, type AuthUser } from './auth/api';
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
 * KAN-4 / US-01 authentication gate.
 *
 * AC-6: authenticated views are only reachable with a valid server-side
 * session; without one the login form is shown. After login (AC-1) the
 * KAN-5 onboarding/dashboard gate below decides what the runner sees.
 */
export default function App() {
  const [sessionState, setSessionState] = useState<'checking' | 'anonymous' | 'authenticated'>(
    'checking',
  );
  const [sessionUser, setSessionUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const user = await fetchCurrentUser();
        if (!cancelled) {
          setSessionUser(user);
          setSessionState(user === null ? 'anonymous' : 'authenticated');
        }
      } catch {
        // API unreachable: fail closed to the login form (never blocks login).
        if (!cancelled) {
          setSessionState('anonymous');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogout = async () => {
    await logoutRequest();
    setSessionState('anonymous');
  };

  /**
   * KAN-4 scope expansion (AC-9): both login and registration land here.
   * The authenticated user's id is cached so the KAN-5 onboarding upsert
   * (POST /api/onboarding with id) updates the registered row instead of
   * creating a duplicate. Stale onboarding caches from a different account
   * are cleared; the current account's draft/resume state is kept.
   */
  const handleAuthSuccess = (user: { id: number; is_onboarded: boolean }) => {
    if (readUserId() !== user.id) {
      clearOnboardingStep();
      writeUserProfile(emptyProfile());
      writeIsOnboarded(false);
    }
    writeUserId(user.id);
    writeIsOnboarded(user.is_onboarded);
    setSessionState('authenticated');
  };

  if (sessionState === 'checking') {
    return <p>Loading…</p>;
  }
  if (sessionState === 'anonymous') {
    // Per the doc (running_rewards_web_application_mvp.html VIEW 1): the
    // login view is a full-bleed split-screen (hero + auth card) and has
    // no navbar while anonymous. The KAN-5 navbar only applies to
    // authenticated screens.
    return <LoginForm onSuccess={handleAuthSuccess} />;
  }
  return <AuthenticatedApp sessionUser={sessionUser} onLogout={handleLogout} />;
}

/**
 * KAN-5 / US-02 onboarding gate (StrideRewards design + welcome bonus).
 *
 * AC-1: a brand-new user (no DB record) enters the onboarding flow
 * before any other screen.
 * AC-2: an existing onboarded user lands directly on the Home/Profile
 * dashboard and never sees onboarding again.
 * EC-1: if a DB record exists but onboarding is not complete, the flow
 * resumes (step restore handled by OnboardingFlow/storage).
 */
function AuthenticatedApp({
  sessionUser,
  onLogout,
}: {
  sessionUser: AuthUser | null;
  onLogout: () => void;
}) {
  const [phase, setPhase] = useState<'loading' | 'onboarding' | 'dashboard'>('loading');
  const [profile, setProfile] = useState<UserProfile | null>(null);
  // AC-12: real balance from the API (null = unknown, e.g. API unreachable).
  const [balance, setBalance] = useState<number | null>(null);

  // Identity resolution (duplicate-user regression fix): the cached DB id
  // first (handleAuthSuccess keeps it in sync with the session); the live
  // session user is the fallback for a fresh browser / cleared localStorage
  // with a valid session cookie. The gate and the completion upsert both use
  // it, so POST /api/onboarding always carries the id of the session's row.
  const identityId = readUserId() ?? sessionUser?.id ?? null;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const cachedId = readUserId() ?? sessionUser?.id ?? null;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sessionUser is stable for the session's lifetime
  }, [sessionUser?.id]);

  const handleComplete = async (completed: UserProfile) => {
    const user = await submitOnboarding({
      // Identity pass-through: upsert the authenticated user's row instead
      // of minting a duplicate (KAN-4+KAN-5 integration regression fix).
      id: identityId ?? undefined,
      displayName: completed.displayName,
      gender: completed.gender,
      dateOfBirth: completed.dateOfBirth,
      weightKg: completed.weight,
      heightCm: completed.height,
      weeklyGoalKm: completed.weeklyRunningGoal,
    });
    // Persist the DB-assigned id so the next launch reads the authoritative
    // row (is_onboarded = true, AC-2) and the welcome-bonus balance (AC-12).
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
    return <p>Loading…</p>;
  }

  if (phase === 'onboarding') {
    // StrideRewards onboarding: full-bleed card with its own dark top bar —
    // the site navbar is hidden during onboarding.
    return (
      <OnboardingFlow
        initialStep={readOnboardingStep()}
        // EC-1: a locally typed draft wins (most recent input); otherwise
        // the DB row, otherwise nothing.
        initialProfile={readUserProfile() ?? profile ?? undefined}
        onComplete={handleComplete}
      />
    );
  }

  // KAN-6 (US-03): the dashboard owns its data via the session-guarded
  // GET /api/profile (profile + balance + ledger + expiring-soon), keeping
  // AC-6 refetch-on-load and the EC-2 em-dash fallback for API failures.
  return (
    <ProfileDashboard
      initialProfile={profile ?? emptyProfile()}
      initialBalance={balance}
      onLogout={onLogout}
    />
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
  date_of_birth: string | null;
  weight_kg: string | number | null;
  height_cm: string | number | null;
  weekly_goal_km: string | number | null;
}): UserProfile {
  return {
    displayName: user.display_name,
    gender: user.gender ?? '',
    // Registered-but-not-onboarded users (KAN-4 AC-9) have no DOB yet.
    dateOfBirth: user.date_of_birth ?? '',
    weight: user.weight_kg === null ? '' : String(user.weight_kg),
    height: user.height_cm === null ? '' : String(user.height_cm),
    weeklyRunningGoal: user.weekly_goal_km === null ? '' : String(user.weekly_goal_km),
  };
}
