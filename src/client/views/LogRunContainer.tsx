import { useCallback, useRef, useState } from 'react';
import {
  createRunLogFormValues,
  LogRunModal,
  type RunLogError,
  type RunLogFormValues,
  type RunLogPhase,
  type RunLogResult,
  type RunPayload,
} from '../components';
import { api, ApiFailure, toApiError } from '../api';
import { newIdempotencyKey } from './idempotency';

interface LogRunContainerProps {
  open: boolean;
  onClose: () => void;
  /** 201 or 200 replay. `result.balance` is the server's settled balance (never old balance + points). */
  onLogged: (result: RunLogResult) => void;
  /** ONBOARDING_INCOMPLETE "Complete setup". Omit to show only Close. */
  onCompleteOnboarding?: () => void;
}

/** Automatic retries on a network failure, all with the SAME idempotency key (as CatalogView, R4.3). */
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 15_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** R6.8 "same payload": equal distance_m, equal duration_seconds, started_at equal as an instant. */
function payloadSig(p: RunPayload): string {
  return `${Math.round(p.distance_km * 1000)}|${p.duration_seconds}|${Date.parse(p.started_at)}`;
}

/** Codes after which the key must not be reused (the next submit gets a fresh key). */
const DROP_KEY_CODES = new Set(['IDEMPOTENCY_KEY_MISMATCH', 'IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_KEY_INVALID']);

/**
 * Sprint 2 (E6) container for `LogRunModal`: owns the form values, the request phase, the result and
 * the idempotency key lifecycle. Rendered once in `MainApp`, so a run can be logged from any section.
 * The key is held in a ref and is never rendered or passed as a prop.
 */
export function LogRunContainer({ open, onClose, onLogged, onCompleteOnboarding }: LogRunContainerProps) {
  const [values, setValues] = useState<RunLogFormValues>(() => createRunLogFormValues());
  const [phase, setPhase] = useState<RunLogPhase>('idle');
  const [error, setError] = useState<RunLogError | null>(null);
  const [result, setResult] = useState<RunLogResult | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);

  const keyRef = useRef<{ key: string; sig: string } | null>(null);
  const payloadRef = useRef<RunPayload | null>(null);
  /** Mirrors `phase` for synchronous checks (double-submit guard, onChange). */
  const phaseRef = useRef<RunLogPhase>('idle');
  /** Bumped on every reset; an in-flight response from an older generation is ignored. */
  const genRef = useRef(0);

  const setPhaseBoth = (p: RunLogPhase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  const reset = useCallback(() => {
    genRef.current += 1;
    keyRef.current = null;
    payloadRef.current = null;
    phaseRef.current = 'idle';
    setValues(createRunLogFormValues());
    setPhase('idle');
    setError(null);
    setResult(null);
    setRetryAttempt(0);
  }, []);

  /** Sends payloadRef with keyRef.key, retrying network failures with the same key. */
  const send = async () => {
    const payload = payloadRef.current;
    const k = keyRef.current;
    if (!payload || !k) return;
    if (phaseRef.current === 'submitting' || phaseRef.current === 'retrying') return;
    const gen = genRef.current;
    const key = k.key;

    setError(null);
    setRetryAttempt(0);
    setPhaseBoth('submitting');
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        setRetryAttempt(attempt);
        setPhaseBoth('retrying');
        await sleep(800 * (attempt - 1));
        if (gen !== genRef.current) return;
      }
      try {
        const { data } = await api<RunLogResult>('/api/runs', {
          method: 'POST',
          body: { ...payload, idempotency_key: key },
          headers: { 'Idempotency-Key': key },
          timeoutMs: REQUEST_TIMEOUT_MS,
        });
        if (gen !== genRef.current) return;
        // 201 and 200 replay are handled identically.
        keyRef.current = null;
        payloadRef.current = null;
        setResult(data);
        setPhaseBoth('success');
        onLogged(data);
        return;
      } catch (err) {
        if (gen !== genRef.current) return;
        const isNetwork = err instanceof ApiFailure && err.code === 'NETWORK_ERROR';
        if (isNetwork && attempt < MAX_ATTEMPTS) continue;
        const e = toApiError<RunLogError>(err);
        if (DROP_KEY_CODES.has(e.code)) keyRef.current = null;
        setError(e);
        setPhaseBoth('error');
        return;
      }
    }
  };

  const onSubmit = (payload: RunPayload) => {
    if (phaseRef.current === 'submitting' || phaseRef.current === 'retrying') return;
    const sig = payloadSig(payload);
    if (!keyRef.current || keyRef.current.sig !== sig) keyRef.current = { key: newIdempotencyKey(), sig };
    payloadRef.current = payload;
    void send();
  };

  const onTryAgain = () => {
    // Same payload, same key: if the first request committed, the server replays it (200).
    if (!payloadRef.current) return;
    if (!keyRef.current) keyRef.current = { key: newIdempotencyKey(), sig: payloadSig(payloadRef.current) };
    void send();
  };

  const onChange = (next: RunLogFormValues) => {
    if (phaseRef.current === 'submitting' || phaseRef.current === 'retrying') return;
    setValues(next);
    keyRef.current = null; // any field change = a new key on the next submit
    if (phaseRef.current === 'error') {
      setPhaseBoth('idle');
      setError(null);
    }
  };

  const close = () => {
    reset();
    onClose();
  };

  return (
    <LogRunModal
      open={open}
      onClose={close}
      values={values}
      onChange={onChange}
      phase={phase}
      error={error}
      retryAttempt={retryAttempt}
      maxRetries={MAX_ATTEMPTS}
      result={result}
      onSubmit={onSubmit}
      onTryAgain={onTryAgain}
      onLogAnother={reset}
      onCompleteOnboarding={
        onCompleteOnboarding
          ? () => {
              reset();
              onClose();
              onCompleteOnboarding();
            }
          : undefined
      }
    />
  );
}
