/**
 * App shell: state-based routing (no router library).
 *   boot -> GET /auth/me -> no session: Auth | is_onboarded=false: Onboarding | else: Dashboard/Catalog/Wallet
 * Any 401 UNAUTHENTICATED from a guarded call drops the session and shows the session-expired notice.
 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, AppShell, Button, Spinner, type AppSection, type RunLogResult, type User } from './components';
import { api, ApiFailure, setSessionExpiredHandler } from './api';
import { AuthView } from './views/AuthView';
import { OnboardingView } from './views/OnboardingView';
import { DashboardView } from './views/DashboardView';
import { CatalogView } from './views/CatalogView';
import { WalletView } from './views/WalletView';
import { LogRunContainer } from './views/LogRunContainer';

export interface Session {
  user: User;
  balance: number | null;
}

type Boot = 'loading' | 'ready' | 'error';

export function App() {
  const [boot, setBoot] = useState<Boot>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);

  useEffect(() => {
    setSessionExpiredHandler(() => {
      setSession(null);
      setSessionExpired(true);
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  const loadMe = useCallback(async () => {
    setBoot('loading');
    try {
      const { data } = await api<Session>('/api/auth/me', { authOptional: true });
      setSession(data);
      setBoot('ready');
    } catch (err) {
      if (err instanceof ApiFailure && err.status === 401) {
        setSession(null);
        setBoot('ready');
      } else {
        setBoot('error');
      }
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', authOptional: true });
    } catch {
      /* the server clears the cookie when reachable; locally we sign out regardless */
    }
    setSessionExpired(false);
    setSession(null);
  }, []);

  if (boot === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner size="lg" label="Loading" />
      </div>
    );
  }

  if (boot === 'error') {
    return (
      <div className="mx-auto flex min-h-screen max-w-md items-center px-4">
        <Alert
          tone="error"
          title="We couldn't reach the server"
          action={
            <Button size="sm" onClick={() => void loadMe()}>
              Try again
            </Button>
          }
        >
          Check your connection and try again.
        </Alert>
      </div>
    );
  }

  if (!session) {
    return (
      <AuthView
        sessionExpired={sessionExpired}
        onDismissExpired={() => setSessionExpired(false)}
        onAuthenticated={(s) => {
          setSessionExpired(false);
          setSession(s);
        }}
      />
    );
  }

  if (!session.user.is_onboarded) {
    return (
      <OnboardingView
        user={session.user}
        onCompleted={(s) => setSession(s)}
        onAlreadyOnboarded={() => void loadMe()}
        onSaveAndExit={() => void logout()}
      />
    );
  }

  return (
    <MainApp
      session={session}
      onBalance={(balance) => setSession((s) => (s ? { ...s, balance } : s))}
      onUser={(user) => setSession((s) => (s ? { ...s, user } : s))}
      onLogout={logout}
      onReloadSession={() => void loadMe()}
    />
  );
}

interface MainAppProps {
  session: Session;
  onBalance: (balance: number) => void;
  onUser: (user: User) => void;
  onLogout: () => Promise<void>;
  /** Re-read GET /auth/me; App then routes to onboarding if the user is not onboarded. */
  onReloadSession: () => void;
}

function MainApp({ session, onBalance, onUser, onLogout, onReloadSession }: MainAppProps) {
  const [section, setSection] = useState<AppSection>('dashboard');
  const [loggingOut, setLoggingOut] = useState(false);
  const [activeVoucherCount, setActiveVoucherCount] = useState<number | undefined>(undefined);
  // Sprint 2: the Log-a-run dialog works over every section.
  const [logRunOpen, setLogRunOpen] = useState(false);
  const [lastRun, setLastRun] = useState<RunLogResult | null>(null);
  const openLogRun = useCallback(() => setLogRunOpen(true), []);

  // Nav badge: count of Active vouchers (refreshed by the wallet view and after redemptions).
  const refreshVoucherCount = useCallback(async () => {
    try {
      const { data } = await api<{ vouchers: Array<{ status: string }> }>('/api/rewards/wallet');
      setActiveVoucherCount(data.vouchers.filter((v) => v.status === 'Active').length);
    } catch {
      /* badge is optional */
    }
  }, []);
  useEffect(() => {
    void refreshVoucherCount();
  }, [refreshVoucherCount]);

  const handleLogout = async () => {
    setLoggingOut(true);
    await onLogout();
  };

  return (
    <>
      <AppShell
        current={section}
        onNavigate={setSection}
        balance={session.balance}
        user={session.user}
        onLogout={() => void handleLogout()}
        loggingOut={loggingOut}
        activeVoucherCount={activeVoucherCount}
        onLogRun={openLogRun}
      >
        {section === 'dashboard' ? (
          <DashboardView
            user={session.user}
            onBalance={onBalance}
            onUser={onUser}
            onNavigate={setSection}
            onLogRun={openLogRun}
            lastRun={lastRun}
          />
        ) : null}
        {section === 'catalog' ? (
          <CatalogView
            onBalance={onBalance}
            lastRun={lastRun}
            onRedeemed={() => void refreshVoucherCount()}
            onViewWallet={() => setSection('wallet')}
          />
        ) : null}
        {section === 'wallet' ? (
          <WalletView onVouchersChanged={setActiveVoucherCount} onBrowseCatalog={() => setSection('catalog')} />
        ) : null}
      </AppShell>
      <LogRunContainer
        open={logRunOpen}
        onClose={() => setLogRunOpen(false)}
        onLogged={(r) => {
          onBalance(r.balance); // AppShell pill: the server's settled balance, never old + points
          setLastRun(r);
        }}
        onCompleteOnboarding={onReloadSession}
      />
    </>
  );
}
