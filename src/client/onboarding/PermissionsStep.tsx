import { useState } from 'react';

/**
 * FR-2.4 (revised AC-8): permissions are toggle switches, defaulting ON.
 * Toggling OFF shows a "skipped" status pill; finishing is never blocked
 * (AC-9/EC-4). Web mapping (recorded decision): HealthKit/Google Fit do not
 * apply on web — "Fitness Tracking" is a non-blocking opt-in; when Push
 * Notifications are left ON we attempt the browser Notification permission
 * on completion (non-blocking, failures ignored).
 */

const WELCOME_BONUS_PTS = 250;

interface PermissionsStepProps {
  onBack: () => void;
  onFinish: () => void;
  submitting?: boolean;
}

export default function PermissionsStep({ onBack, onFinish, submitting = false }: PermissionsStepProps) {
  const [fitnessEnabled, setFitnessEnabled] = useState(true);
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);

  const handleFinish = () => {
    // Web mapping of FR-2.4: request browser notification permission only
    // when the toggle is ON; never block completion regardless of outcome.
    if (notificationsEnabled && typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function') {
      try {
        void Notification.requestPermission().catch(() => undefined);
      } catch {
        /* non-blocking */
      }
    }
    onFinish();
  };

  return (
    <div className="ob-stage">
      <div className="ob-stage-head">
        <h2>Sync &amp; Notification Permissions</h2>
        <p className="sub">Enable activity syncing and reminders before claiming your welcome bonus.</p>
      </div>

      <div className="perm-list">
        {/* Fitness tracking — web mapping: no HealthKit/Google Fit on web; non-blocking opt-in */}
        <div className="perm-row">
          <div className="perm-row-main">
            <div className="perm-icon heart" aria-hidden="true">
              <svg fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
              </svg>
            </div>
            <div className="perm-info">
              <h3>Fitness Tracking</h3>
              <p>Automatically verify completed runs and credit points to your ledger.</p>
              {fitnessEnabled ? null : (
                <p className="perm-status skipped" data-testid="fitness-status">
                  Skipped — you can enable this later in Settings.
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={fitnessEnabled}
            aria-label="Fitness tracking"
            data-testid="fitness-toggle"
            className="switch"
            onClick={() => setFitnessEnabled((v) => !v)}
          />
        </div>

        {/* Push notifications (browser Notification API on the web) */}
        <div className="perm-row">
          <div className="perm-row-main">
            <div className="perm-icon bell" aria-hidden="true">
              <svg fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"
                />
              </svg>
            </div>
            <div className="perm-info">
              <h3>Push Notifications</h3>
              <p>Receive alerts when rewards launch or your points are about to expire.</p>
              {notificationsEnabled ? null : (
                <p className="perm-status skipped" data-testid="notifications-status">
                  Skipped — you can enable this later in Settings.
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={notificationsEnabled}
            aria-label="Push notifications"
            data-testid="notifications-toggle"
            className="switch"
            onClick={() => setNotificationsEnabled((v) => !v)}
          />
        </div>

        {/* Welcome bonus callout (from the design) */}
        <div className="bonus-callout">
          <div className="bonus-callout-main">
            <span className="bonus-emoji" aria-hidden="true">
              🎉
            </span>
            <div>
              <p className="bonus-callout-title">First-Time Runner Welcome Bonus</p>
              <p className="bonus-callout-sub">Credited immediately upon completing onboarding.</p>
            </div>
          </div>
          <span className="bonus-amount">+{WELCOME_BONUS_PTS} PTS</span>
        </div>
      </div>

      <div className="ob-footer">
        <button type="button" className="btn-outline" data-testid="perm-back" onClick={onBack}>
          ← Back
        </button>
        <button type="button" className="btn-primary btn-action" data-testid="permissions-finish" onClick={handleFinish} disabled={submitting}>
          Complete Setup &amp; Claim +{WELCOME_BONUS_PTS} PTS
        </button>
      </div>
    </div>
  );
}
