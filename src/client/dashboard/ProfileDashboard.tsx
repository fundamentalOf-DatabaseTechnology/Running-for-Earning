import { useCallback, useEffect, useState } from 'react';
import HomeDashboard from './HomeDashboard';
import EditProfileForm from './EditProfileForm';
import AppShell, { type AppNavView } from '../components/AppShell';
import CatalogView from '../rewards/CatalogView';
import WalletView from '../rewards/WalletView';
import { fetchProfile, type ProfileResponse } from './api';
import { submitOnboarding } from '../onboarding/api';
import {
  readUserId,
  writeIsOnboarded,
  writeUserProfile,
  type UserProfile,
} from '../onboarding/storage';

/**
 * KAN-6 (US-03): container for the profile/dashboard view.
 *
 * - AC-6 (refetch on load): the profile, balance, ledger and expiring-soon
 *   data are fetched from GET /api/profile on every mount, so returning to
 *   the dashboard after any ledger-changing action shows fresh numbers.
 * - AC-4: Edit Profile saves through POST /api/onboarding's upsert (the
 *   user is already onboarded, so no ledger entry is created and
 *   is_onboarded stays true), then the profile is refetched (AC-6).
 * - EC-2: when GET /api/profile fails, balance stays null (em dash) and
 *   the ledger shows a truthful error state — never fabricated numbers.
 */
export default function ProfileDashboard({
  initialProfile,
  initialBalance,
  onLogout,
}: {
  initialProfile: UserProfile;
  initialBalance: number | null;
  onLogout: () => void;
}) {
  const [profile, setProfile] = useState<UserProfile>(initialProfile);
  const [balance, setBalance] = useState<number | null>(initialBalance);
  const [email, setEmail] = useState<string | null>(null);
  const [ledger, setLedger] = useState<ProfileResponse['ledger'] | null>(null);
  const [expiringSoon, setExpiringSoon] = useState<ProfileResponse['expiring_soon']>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // KAN-7 (US-04): which AppShell view is shown (AC-1/AC-15/AC-16).
  const [activeView, setActiveView] = useState<AppNavView>('dashboard');
  // KAN-7 AC-16: Active-voucher count for the "My Rewards (n)" nav badge.
  const [walletActiveCount, setWalletActiveCount] = useState<number | undefined>(undefined);

  const applyProfile = useCallback((data: ProfileResponse) => {
    setProfile({
      displayName: data.user.display_name ?? '',
      gender: data.user.gender ?? '',
      dateOfBirth: data.user.date_of_birth ?? '',
      weight: data.user.weight_kg === null ? '' : String(data.user.weight_kg),
      height: data.user.height_cm === null ? '' : String(data.user.height_cm),
      weeklyRunningGoal: data.user.weekly_goal_km === null ? '' : String(data.user.weekly_goal_km),
    });
    setBalance(data.balance);
    setEmail(data.user.email);
    setLedger(data.ledger);
    setExpiringSoon(data.expiring_soon);
  }, []);

  useEffect(() => {
    // KAN-7 AC-15: refetch on every return to the dashboard so a fresh
    // redemption's −cost ledger row and the updated balance pill appear.
    if (activeView !== 'dashboard') return undefined;
    let cancelled = false;
    (async () => {
      try {
        const data = await fetchProfile();
        if (!cancelled) applyProfile(data);
      } catch {
        // EC-2: keep the last known values; balance/em-dash semantics stay.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyProfile, activeView]);

  // KAN-7 AC-15: after a successful redemption, refresh the balance pill
  // and navigate to My Rewards where the new voucher is visible.
  const handleRedeemed = useCallback(() => {
    (async () => {
      try {
        const data = await fetchProfile();
        applyProfile(data);
      } catch {
        // Balance pill keeps its previous value until the next refetch.
      }
      setActiveView('wallet');
    })();
  }, [applyProfile]);

  const handleSave = async (edited: UserProfile) => {
    setSaving(true);
    setSaveError(null);
    try {
      // AC-4: same upsert endpoint as onboarding; the once-only guard means
      // no ledger entry is created for an already-onboarded user.
      const user = await submitOnboarding({
        id: readUserId() ?? undefined,
        displayName: edited.displayName,
        gender: edited.gender,
        dateOfBirth: edited.dateOfBirth,
        weightKg: edited.weight,
        heightCm: edited.height,
        weeklyGoalKm: edited.weeklyRunningGoal,
      });
      if (user) {
        writeUserProfile(edited);
        writeIsOnboarded(true);
        setEditing(false);
        // AC-6: refetch so balance/ledger reflect the saved profile.
        const data = await fetchProfile();
        applyProfile(data);
      }
    } catch {
      setSaveError('Could not save your profile. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    // Mockup VIEW 3 app shell: dark sidebar (lg+) / sticky mobile header,
    // with the dashboard content in the right column. The live balance
    // pill reuses this component's `balance` state (refetched on load and
    // after every Edit Profile save — AC-6). KAN-7: the Catalog/My Rewards
    // nav items are live views (AC-1/AC-16).
    <AppShell
      balance={balance}
      displayName={profile.displayName}
      onLogout={onLogout}
      activeView={activeView}
      onNavigate={setActiveView}
      walletActiveCount={walletActiveCount}
    >
      <main className="app-main">
        {activeView === 'catalog' ? (
          <CatalogView balance={balance ?? 0} onRedeemed={handleRedeemed} />
        ) : activeView === 'wallet' ? (
          <WalletView onActiveCountChange={setWalletActiveCount} />
        ) : editing ? (
          <EditProfileForm
            initialProfile={profile}
            email={email ?? ''}
            saving={saving}
            error={saveError}
            onCancel={() => setEditing(false)}
            onSave={handleSave}
          />
        ) : (
          <HomeDashboard
            profile={profile}
            balance={balance}
            email={email}
            ledger={ledger}
            expiringSoon={expiringSoon}
            onEditProfile={() => setEditing(true)}
          />
        )}
      </main>
    </AppShell>
  );
}
