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
    <section aria-label="Permissions">
      <h2>Stay in the loop</h2>

      <div>
        <p>Allow fitness tracking so your runs earn points automatically.</p>
        <button type="button" onClick={() => setFitnessChoice('granted')} data-testid="fitness-enable">
          Enable Fitness Tracking
        </button>
        <button type="button" onClick={() => setFitnessChoice('not_now')} data-testid="fitness-not-now">
          Not now
        </button>
        {fitnessChoice === 'granted' && <p data-testid="fitness-status">Fitness tracking enabled.</p>}
        {fitnessChoice === 'not_now' && (
          <p data-testid="fitness-status">Fitness tracking skipped. You can enable it later in Settings.</p>
        )}
      </div>

      <div>
        <p>Get push notifications about rewards and streaks.</p>
        <button type="button" onClick={enableNotifications} data-testid="notifications-enable">
          Enable Notifications
        </button>
        <button type="button" onClick={() => setNotificationChoice('not_now')} data-testid="notifications-not-now">
          Not now
        </button>
        {notificationChoice === 'granted' && <p data-testid="notifications-status">Notifications enabled.</p>}
        {notificationChoice === 'denied' && (
          <p data-testid="notifications-status">Notifications skipped. You can enable them later in Settings.</p>
        )}
      </div>

      {/* AC-9: finishing never requires a permission grant. */}
      <button type="button" onClick={onFinish} disabled={submitting} data-testid="permissions-finish">
        Finish
      </button>
    </section>
  );
}
