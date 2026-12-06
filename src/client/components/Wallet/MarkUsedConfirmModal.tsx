import { Alert } from '../shared/Alert';
import { Button } from '../shared/Button';
import { Modal } from '../shared/Modal';
import type { WalletError, WalletVoucher } from '../types';

export interface MarkUsedConfirmModalProps {
  open: boolean;
  voucher: Pick<WalletVoucher, 'item' | 'voucher_code'>;
  /** True while the mark-as-used request is in flight (modal locked, no double submit). */
  submitting?: boolean;
  /**
   * Last mark-as-used error. NETWORK_ERROR and INTERNAL_ERROR get fixed copy; any other
   * code (e.g. the voucher is already used or has expired) shows the server `error` message.
   */
  error?: WalletError | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** FR-4.5 "Mark as used" confirmation. The action is one-way, so it always asks first. */
export function MarkUsedConfirmModal({ open, voucher, submitting = false, error, onConfirm, onCancel }: MarkUsedConfirmModalProps) {
  const message = !error
    ? null
    : error.code === 'NETWORK_ERROR'
      ? "We couldn't reach the server. The voucher was not changed. Try again."
      : error.code === 'INTERNAL_ERROR' || error.code === 'MALFORMED_JSON'
        ? 'Something went wrong on our side. The voucher was not changed.'
        : error.error ?? "This voucher can't be marked as used.";

  return (
    <Modal
      open={open}
      onClose={onCancel}
      dismissible={!submitting}
      size="sm"
      title="Mark voucher as used?"
      description="Do this after you've used the code at checkout. You can't undo it."
      footer={
        <div className="grid grid-cols-2 gap-3">
          <Button variant="secondary" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={onConfirm} loading={submitting} loadingText="Saving…">
            {error ? 'Try again' : 'Mark as used'}
          </Button>
        </div>
      }
    >
      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
        <p className="font-bold text-slate-900">{voucher.item.title}</p>
        <p className="font-mono text-xs text-slate-600">{voucher.voucher_code}</p>
      </div>
      {message ? <Alert tone="error" title="Couldn't update the voucher">{message}</Alert> : null}
    </Modal>
  );
}
