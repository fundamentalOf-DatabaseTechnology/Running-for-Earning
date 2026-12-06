import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';

export interface SessionExpiredNoticeProps {
  /** Optional dismiss handler. */
  onDismiss?: () => void;
}

/**
 * UX note 7: shown above the Login form when any request returned 401 UNAUTHENTICATED
 * (expired/invalid session). Pass it into `AuthScreen` via the `notice` prop.
 */
export function SessionExpiredNotice({ onDismiss }: SessionExpiredNoticeProps) {
  return (
    <Alert
      tone="warning"
      title="Your session has expired"
      action={
        onDismiss ? (
          <Button variant="secondary" size="sm" onClick={onDismiss}>
            Dismiss
          </Button>
        ) : undefined
      }
    >
      For your security, please sign in again. Any onboarding progress is saved on this device.
    </Alert>
  );
}
