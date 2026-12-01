import { useState } from 'react';

type PermissionChoice = 'granted' | 'not_now' | 'denied';

/**
 * FR-2.4 mapped to web (decision recorded in .agents/work/KAN-5/handoff.md):
 * HealthKit/Google Fit do not apply to a web app, so the fitness prompt is a
 * non-blocking opt-in and push notifications use the browser Notification
 * API. Both prompts always offer "Not now" (AC-8) and neither choice ever
 * blocks onboarding (AC-9 / EC-4).
 */
export default function PermissionsStep({
  onFinish,
  submitting = false,
}: {
  onFinish: () => void;
  submitting?: boolean;
}) {
  const [fitnessChoice, setFitnessChoice] = useState<PermissionChoice | null>(null);
  const [notificationChoice, setNotificationChoice] = useState<PermissionChoice | null>(null);

  const enableNotifications = async () => {
    if (typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function') {
      try {
        const result = await Notification.requestPermission();
        setNotificationChoice(result === 'granted' ? 'granted' : 'denied');
        return;
      } catch {
        setNotificationChoice('denied');
        return;
      }
    }
    setNotificationChoice('denied');
  };

  return (
    <section className="screen" aria-label="Permissions">
      <div className="screen-head">
        <span className="eyebrow">Step 3 of 3</span>
        <h2>Stay in the loop</h2>
        <p className="sub">
          Optional permissions that make tracking effortless. You can skip both and continue.
        </p>
      </div>

      <div className="perm-grid">
        <div className="card perm-card">
          <div className="perm-icon" aria-hidden="true">
            <svg viewBox="0 0 26 26" fill="none">
              <path d="M13 3v6M9.5 5.5l1.4 1.4M16.5 5.5l-1.4 1.4" stroke="#15803D" strokeWidth="1.8" strokeLinecap="round" />
              <path d="M13 9c-3 0-5 2.2-5 5.5V19h10v-4.5C18 11.2 16 9 13 9Z" stroke="#15803D" strokeWidth="1.8" strokeLinejoin="round" />
              <path d="M11 21.5a2 2 0 0 0 4 0" stroke="#15803D" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </div>
          <div className="perm-body">
            <h3>Fitness Tracking</h3>
            <p className="perm-desc">Allow fitness tracking so your runs earn points automatically.</p>
            <div className="perm-actions">
              <button type="button" className="btn btn-primary" onClick={() => setFitnessChoice('granted')} data-testid="fitness-enable">
                Enable Fitness Tracking
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setFitnessChoice('not_now')} data-testid="fitness-not-now">
                Not now
              </button>
            </div>
            {fitnessChoice === 'granted' && (
              <p className="perm-status granted" data-testid="fitness-status">Fitness tracking enabled.</p>
            )}
            {fitnessChoice === 'not_now' && (
              <p className="perm-status skipped" data-testid="fitness-status">
                Fitness tracking skipped. You can enable it later in Settings.
              </p>
            )}
          </div>
        </div>

        <div className="card perm-card">
          <div className="perm-icon" aria-hidden="true">
            <svg viewBox="0 0 26 26" fill="none">
              <path d="M13 3a7 7 0 0 0-7 7v4l-2 3.5h18L20 14v-4a7 7 0 0 0-7-7Z" stroke="#15803D" strokeWidth="1.8" strokeLinejoin="round" />
              <path d="M10.5 20.5a2.6 2.6 0 0 0 5 0" stroke="#15803D" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </div>
          <div className="perm-body">
            <h3>Push Notifications</h3>
            <p className="perm-desc">Get push notifications about rewards and streaks.</p>
            <div className="perm-actions">
              <button type="button" className="btn btn-primary" onClick={enableNotifications} data-testid="notifications-enable">
                Enable Notifications
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setNotificationChoice('not_now')} data-testid="notifications-not-now">
                Not now
              </button>
            </div>
            {notificationChoice === 'granted' && (
              <p className="perm-status granted" data-testid="notifications-status">Notifications enabled.</p>
            )}
            {(notificationChoice === 'not_now' || notificationChoice === 'denied') && (
              <p className="perm-status skipped" data-testid="notifications-status">
                Notifications skipped. You can enable them later in Settings.
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="perm-footer">
        {/* AC-9: finishing never requires a permission grant. */}
        <button type="button" className="btn btn-primary" onClick={onFinish} disabled={submitting} data-testid="permissions-finish">
          Finish
        </button>
        <p className="non-blocking-note">
          Both permissions are optional — "Not now" never blocks you from finishing.
        </p>
      </div>
    </section>
  );
}
