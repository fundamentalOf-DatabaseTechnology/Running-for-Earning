import { RUN_LIMITS } from '../constants';
import { Modal } from '../shared/Modal';
import { RunLogForm, type RunLogFormProps } from './RunLogForm';

export interface LogRunModalProps extends Omit<RunLogFormProps, 'onCancel' | 'onDone' | 'className'> {
  open: boolean;
  /**
   * Cancel, Done, Close, Escape and backdrop. Never called while submitting or retrying (the modal is
   * locked). Container: close the modal and reset the form state (values, phase, error, result, key).
   */
  onClose: () => void;
}

/**
 * Entry-point dialog for logging a run (S2 UX note 1/2). Bottom sheet on mobile, centered from `sm`.
 * Opened by "Log a run" on the dashboard (WeeklyGoalProgress) and in the AppShell (sidebar / mobile header).
 */
export function LogRunModal({ open, onClose, ...formProps }: LogRunModalProps) {
  const busy = formProps.phase === 'submitting' || formProps.phase === 'retrying';
  const customHeading =
    (formProps.phase === 'success' && !!formProps.result) || (formProps.phase === 'error' && formProps.error?.code === 'ONBOARDING_INCOMPLETE');
  // The onboarding view renders its own visible "Finish setting up first" heading, so the
  // (screen-reader-only) dialog title stays "Log a run" there to avoid announcing it twice.
  const title = formProps.phase === 'success' && formProps.result ? 'Run logged' : 'Log a run';

  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title={title}
      hideTitle={customHeading}
      description={customHeading ? undefined : `Earn ${RUN_LIMITS.points_per_km} PTS for every km you run. Enter a run you finished in the last ${RUN_LIMITS.backfill_days} days.`}
      size="md"
    >
      <RunLogForm {...formProps} onCancel={onClose} onDone={onClose} />
    </Modal>
  );
}
