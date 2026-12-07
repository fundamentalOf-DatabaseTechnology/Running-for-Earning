import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  MarkUsedConfirmModal,
  VoucherDetail,
  WalletList,
  type LoadStatus,
  type WalletError,
  type WalletVoucher,
} from '../components';
import { api, ApiFailure, toApiError } from '../api';

// Sprint 4 E11: staff-only scanner (its container + modal, then the QR library one level deeper) loads only
// when "Validate voucher" is tapped (AC-11.14).
const StaffVoucherScanner = lazy(() => import('./StaffVoucherScanner'));

interface WalletViewProps {
  /** Reports the Active voucher count for the nav badge. */
  onVouchersChanged: (activeCount: number) => void;
  onBrowseCatalog: () => void;
  /**
   * Sprint 4 E11 (R11.12): `session.user.is_admin`. A display hint only (the server re-checks every request).
   * When false the "Validate voucher" entry is not rendered at all.
   */
  isStaff?: boolean;
}

/** BRD D4: the QR payload is exactly the voucher_code string (R5.9). */
const renderQrCode = (voucherCode: string) => (
  <QRCodeSVG value={voucherCode} size={176} level="M" marginSize={0} aria-label={`QR code for ${voucherCode}`} />
);

export function WalletView({ onVouchersChanged, onBrowseCatalog, isStaff = false }: WalletViewProps) {
  const [scannerOpen, setScannerOpen] = useState(false);
  /** A staff member may validate one of their own vouchers: refresh the list when the scanner closes. */
  const validatedRef = useRef(false);

  const [listStatus, setListStatus] = useState<LoadStatus>('loading');
  const [vouchers, setVouchers] = useState<WalletVoucher[] | null>(null);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [voucher, setVoucher] = useState<WalletVoucher | null>(null);
  const [detailStatus, setDetailStatus] = useState<LoadStatus>('loading');
  const [detailError, setDetailError] = useState<WalletError | null>(null);

  const [markOpen, setMarkOpen] = useState(false);
  const [marking, setMarking] = useState(false);
  const [markError, setMarkError] = useState<WalletError | null>(null);

  const setList = useCallback(
    (list: WalletVoucher[]) => {
      setVouchers(list);
      onVouchersChanged(list.filter((v) => v.status === 'Active').length);
    },
    [onVouchersChanged],
  );

  const loadList = useCallback(async () => {
    setListStatus('loading');
    try {
      const { data } = await api<{ vouchers: WalletVoucher[] }>('/api/rewards/wallet');
      setList(data.vouchers);
      setListStatus('ready');
    } catch {
      setListStatus('error');
    }
  }, [setList]);

  useEffect(() => {
    void loadList();
  }, []);

  const loadVoucher = useCallback(async (id: number) => {
    setDetailStatus('loading');
    setDetailError(null);
    try {
      const { data } = await api<{ voucher: WalletVoucher }>(`/api/rewards/vouchers/${id}`);
      setVoucher(data.voucher);
      setDetailStatus('ready');
    } catch (err) {
      setDetailError(toApiError<WalletError>(err));
      setDetailStatus('error');
    }
  }, []);

  const openVoucher = (id: number) => {
    setSelectedId(id);
    setVoucher(null);
    void loadVoucher(id);
  };

  /** Replaces the voucher in the detail view and in the list with the server's latest copy. */
  const replaceVoucher = (next: WalletVoucher) => {
    setVoucher(next);
    if (vouchers) setList(vouchers.map((v) => (v.id === next.id ? next : v)));
  };

  const markUsed = async () => {
    if (!voucher) return;
    setMarking(true);
    setMarkError(null);
    try {
      const { data } = await api<{ voucher: WalletVoucher }>(`/api/rewards/vouchers/${voucher.id}/use`, { method: 'POST' });
      replaceVoucher(data.voucher);
      setMarkOpen(false);
    } catch (err) {
      const body = err instanceof ApiFailure ? (err.body as WalletError & { voucher?: WalletVoucher }) : null;
      if (body?.code === 'ALREADY_USED' && body.voucher) {
        // Replay of a request that already committed (Q-32): treat as done, not as an error.
        replaceVoucher(body.voucher);
        setMarkOpen(false);
      } else if (body?.code === 'VOUCHER_EXPIRED' && body.voucher) {
        // Keep the modal's error message and re-render the detail as Expired.
        replaceVoucher(body.voucher);
        setMarkError(toApiError<WalletError>(err));
      } else {
        setMarkError(toApiError<WalletError>(err));
      }
    } finally {
      setMarking(false);
    }
  };

  if (selectedId !== null) {
    return (
      <>
        <VoucherDetail
          voucher={voucher}
          status={detailStatus}
          error={detailError}
          onBack={() => {
            setSelectedId(null);
            setVoucher(null);
          }}
          onRetry={() => void loadVoucher(selectedId)}
          renderQrCode={renderQrCode}
          onRequestMarkUsed={() => {
            setMarkError(null);
            setMarkOpen(true);
          }}
        />
        {voucher ? (
          <MarkUsedConfirmModal
            open={markOpen}
            voucher={voucher}
            submitting={marking}
            error={markError}
            onConfirm={() => void markUsed()}
            onCancel={() => setMarkOpen(false)}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <WalletList
        vouchers={vouchers}
        status={listStatus}
        onSelectVoucher={openVoucher}
        onRetry={() => void loadList()}
        onBrowseCatalog={onBrowseCatalog}
        onValidateVoucher={isStaff ? () => setScannerOpen(true) : undefined}
      />
      {isStaff && scannerOpen ? (
        <Suspense fallback={null}>
          <StaffVoucherScanner
            onValidated={() => {
              validatedRef.current = true;
            }}
            onClose={() => {
              setScannerOpen(false);
              if (validatedRef.current) {
                validatedRef.current = false;
                void loadList();
              }
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
