import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BalanceCard,
  createEditProfileValues,
  EditProfileModal,
  ExpiringSoonBanner,
  LedgerList,
  ProfileHeader,
  toProfilePatch,
  type AppSection,
  type EditProfileValues,
  type ExpiringSoon,
  type LedgerItem,
  type LoadStatus,
  type ProfileError,
  type RunLogResult,
  type User,
} from '../components';
import { api, toApiError } from '../api';

interface ProfilePayload {
  user: User;
  balance: number;
  weekly_goal_progress_pct: number;
  expiring_soon: ExpiringSoon | null;
  ledger: { items: LedgerItem[] };
}

interface DashboardViewProps {
  user: User;
  onBalance: (balance: number) => void;
  onUser: (user: User) => void;
  onNavigate: (section: AppSection) => void;
  /** Sprint 2: opens the Log-a-run dialog (ProfileHeader "Log a run"). */
  onLogRun?: () => void;
  /** Sprint 4 E9: opens the live GPS run (ProfileHeader → WeeklyGoalProgress "Start GPS run"). */
  onStartLiveRun?: () => void;
  /** Sprint 2: latest logged run (201 or 200 replay); patches the balance and quietly reloads the ledger. */
  lastRun?: RunLogResult | null;
}

export function DashboardView({ user, onBalance, onUser, onNavigate, onLogRun, onStartLiveRun, lastRun }: DashboardViewProps) {
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [profile, setProfile] = useState<ProfilePayload | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [editValues, setEditValues] = useState<EditProfileValues>(() => createEditProfileValues(user));
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<ProfileError | null>(null);

  /** `quiet`: keep the current data on screen (no skeleton) and ignore failures (background refresh). */
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setStatus('loading');
    try {
      const { data } = await api<ProfilePayload>('/api/profile');
      setProfile(data);
      setStatus('ready');
      onBalance(data.balance);
      onUser(data.user);
    } catch {
      if (!quiet) setStatus('error');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A run was logged (S2 UX note 4): show the returned balance at once, then reload /profile quietly so
  // the new "Run credit" ledger row appears. Skips the value present at mount (the mount load covers it).
  const seenRunRef = useRef(lastRun ?? null);
  useEffect(() => {
    if (!lastRun || lastRun === seenRunRef.current) return;
    seenRunRef.current = lastRun;
    setProfile((p) => (p ? { ...p, balance: lastRun.balance } : p));
    void load(true);
  }, [lastRun, load]);

  const currentUser = profile?.user ?? user;

  const openEdit = () => {
    setEditValues(createEditProfileValues(currentUser));
    setEditError(null);
    setEditOpen(true);
  };

  const save = async (values: EditProfileValues) => {
    setSaving(true);
    setEditError(null);
    try {
      const { data } = await api<{ user: User }>('/api/profile', { method: 'PATCH', body: toProfilePatch(values) });
      onUser(data.user);
      setProfile((p) => (p ? { ...p, user: data.user } : p));
      setEditOpen(false);
    } catch (err) {
      setEditError(toApiError<ProfileError>(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <ProfileHeader
            user={currentUser}
            weekly_goal_progress_pct={profile?.weekly_goal_progress_pct ?? 0}
            onEditProfile={openEdit}
            onLogRun={onLogRun}
            onStartLiveRun={onStartLiveRun}
          />
        </div>
        <div className="lg:col-span-5">
          <BalanceCard
            balance={status === 'ready' && profile ? profile.balance : null}
            loading={status === 'loading'}
            onRetry={() => void load()}
            onBrowseRewards={() => onNavigate('catalog')}
            onOpenWallet={() => onNavigate('wallet')}
          />
        </div>
      </div>
      <ExpiringSoonBanner expiring_soon={profile?.expiring_soon ?? null} onUsePoints={() => onNavigate('catalog')} />
      <LedgerList items={profile?.ledger.items ?? null} status={status} onRetry={() => void load()} />
      <EditProfileModal
        open={editOpen}
        values={editValues}
        onChange={setEditValues}
        onClose={() => setEditOpen(false)}
        onSave={(v) => void save(v)}
        saving={saving}
        error={editError}
      />
    </>
  );
}
