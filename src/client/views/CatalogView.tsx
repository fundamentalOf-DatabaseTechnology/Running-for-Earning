import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CatalogGrid,
  ConfirmRedemptionModal,
  EMPTY_ADDRESS,
  ItemDetailModal,
  type CatalogError,
  type CatalogItem,
  type LoadStatus,
  type RedeemError,
  type RedeemResult,
  type RedemptionPhase,
  type RewardItemDetail,
  type RunLogResult,
  type ShippingAddress,
} from '../components';
import { api, ApiFailure, toApiError } from '../api';
import { newIdempotencyKey } from './idempotency';

interface CatalogViewProps {
  onBalance: (balance: number) => void;
  /** Sprint 2: the most recent logged run; its settled `balance` refreshes the catalog's "need N more" figures. */
  lastRun?: RunLogResult | null;
  onRedeemed: () => void;
  onViewWallet: () => void;
}

/** Automatic retries on a network failure, all with the SAME idempotency key (R4.3, AC-4.10). */
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 15_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function CatalogView({ onBalance, onRedeemed, onViewWallet, lastRun }: CatalogViewProps) {
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [balance, setBalance] = useState<number | null>(null);

  // Item detail
  const [detailId, setDetailId] = useState<number | null>(null);
  const [detail, setDetail] = useState<RewardItemDetail | null>(null);
  const [detailStatus, setDetailStatus] = useState<LoadStatus>('loading');
  const [detailError, setDetailError] = useState<CatalogError | null>(null);

  // Confirm redemption
  const [confirmItem, setConfirmItem] = useState<RewardItemDetail | null>(null);
  const [phase, setPhase] = useState<RedemptionPhase>('confirm');
  const [redeemError, setRedeemError] = useState<RedeemError | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [address, setAddress] = useState<ShippingAddress>(EMPTY_ADDRESS);
  const [result, setResult] = useState<RedeemResult | null>(null);
  /** One key per redemption attempt. Created on Confirm, reused for retries / Try again, never rendered. */
  const keyRef = useRef<string | null>(null);
  const addressRef = useRef<ShippingAddress | null>(null);

  const updateBalance = useCallback(
    (b: number) => {
      setBalance(b);
      onBalance(b);
    },
    [onBalance],
  );

  const loadCatalog = useCallback(async () => {
    setStatus((s) => (s === 'ready' ? s : 'loading'));
    try {
      const { data } = await api<{ balance: number; items: CatalogItem[] }>('/api/rewards/catalog');
      setItems(data.items);
      updateBalance(data.balance);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, [updateBalance]);

  useEffect(() => {
    void loadCatalog();
  }, []);

  // A run logged while this view is open: use the server's settled balance (never old + points).
  // The value present at mount is skipped, because loadCatalog fetches a fresher balance.
  const seenRunRef = useRef(lastRun);
  useEffect(() => {
    if (!lastRun || lastRun === seenRunRef.current) return;
    seenRunRef.current = lastRun;
    setBalance(lastRun.balance);
  }, [lastRun]);

  const loadDetail = useCallback(
    async (id: number) => {
      setDetailStatus('loading');
      setDetailError(null);
      try {
        const { data } = await api<{ balance: number; item: RewardItemDetail }>(`/api/rewards/items/${id}`);
        setDetail(data.item);
        updateBalance(data.balance);
        setDetailStatus('ready');
      } catch (err) {
        setDetailError(toApiError<CatalogError>(err));
        setDetailStatus('error');
      }
    },
    [updateBalance],
  );

  const openDetail = (id: number) => {
    setDetailId(id);
    setDetail(null);
    void loadDetail(id);
  };

  const closeDetail = () => {
    setDetailId(null);
    setDetail(null);
  };

  const startRedeem = () => {
    if (!detail) return;
    setConfirmItem(detail);
    setDetailId(null);
    setPhase('confirm');
    setRedeemError(null);
    setResult(null);
    setRetryAttempt(0);
    setAddress(EMPTY_ADDRESS);
    keyRef.current = null;
    addressRef.current = null;
  };

  const closeConfirm = () => {
    setConfirmItem(null);
    keyRef.current = null;
    addressRef.current = null;
    if (phase === 'success' || redeemError?.code === 'OUT_OF_STOCK' || redeemError?.code === 'UNKNOWN_ITEM') {
      void loadCatalog();
    }
  };

  /** Sends the redemption with the current key, retrying network failures with the same key. */
  const send = async () => {
    if (!confirmItem || !keyRef.current) return;
    const key = keyRef.current;
    const body: Record<string, unknown> = { item_id: confirmItem.id, idempotency_key: key };
    if (addressRef.current) body.address = addressRef.current;

    setRedeemError(null);
    setPhase('submitting');
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        setRetryAttempt(attempt);
        setPhase('retrying');
        await sleep(800 * (attempt - 1));
      }
      try {
        const { data } = await api<RedeemResult>('/api/rewards/redeem', {
          method: 'POST',
          body,
          headers: { 'Idempotency-Key': key },
          timeoutMs: REQUEST_TIMEOUT_MS,
        });
        setResult(data);
        updateBalance(data.balance);
        setPhase('success');
        keyRef.current = null; // attempt finished; a new redemption gets a new key
        onRedeemed();
        void loadCatalog();
        return;
      } catch (err) {
        const isNetwork = err instanceof ApiFailure && err.code === 'NETWORK_ERROR';
        if (isNetwork && attempt < MAX_ATTEMPTS) continue;
        const e = toApiError<RedeemError>(err);
        if (e.code === 'INSUFFICIENT_POINTS' && typeof e.balance === 'number') updateBalance(e.balance);
        setRedeemError(e);
        setPhase('error');
        return;
      }
    }
  };

  const onConfirm = (addr: ShippingAddress | null) => {
    // Generate the key once per attempt. Re-confirming after INVALID_ADDRESS (nothing was persisted)
    // keeps the same key; a fresh modal session starts with a fresh key.
    keyRef.current ??= newIdempotencyKey();
    addressRef.current = addr;
    void send();
  };

  const onTryAgain = () => {
    // Same key (R4.3): if the first request actually committed, the server replays the original voucher.
    keyRef.current ??= newIdempotencyKey();
    void send();
  };

  return (
    <>
      <CatalogGrid items={items} balance={balance} status={status} onSelectItem={openDetail} onRetry={() => void loadCatalog()} />
      <ItemDetailModal
        open={detailId !== null}
        item={detail}
        balance={balance}
        status={detailStatus}
        error={detailError}
        onClose={closeDetail}
        onRedeem={startRedeem}
        onRetry={() => detailId !== null && void loadDetail(detailId)}
      />
      {confirmItem ? (
        <ConfirmRedemptionModal
          open
          item={confirmItem}
          balance={balance ?? 0}
          phase={phase}
          error={redeemError}
          retryAttempt={retryAttempt}
          maxRetries={MAX_ATTEMPTS}
          address={address}
          onAddressChange={setAddress}
          onConfirm={onConfirm}
          onTryAgain={onTryAgain}
          onClose={closeConfirm}
          result={result}
          onViewWallet={() => {
            closeConfirm();
            onViewWallet();
          }}
        />
      ) : null}
    </>
  );
}
