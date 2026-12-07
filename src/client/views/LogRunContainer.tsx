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
import { toApiError } from '../api';
import { newIdempotencyKey } from './idempotency';
import { DROP_KEY_CODES, MAX_ATTEMPTS, submitRun } from './runSubmit';

interface LogRunContainerProps {
  open: boolean;
  onClose: () => void;
  /** 201 or 200 replay. `result.balance` is the server's settled balance (never old balance + points). */
  onLogged: (result: RunLogResult) => void;
  /** ONBOARDING_INCOMPLETE "Complete setup". Omit to show only Close. */
  onCompleteOnboarding?: () => void;
  /** Sprint 4 E9: "Track with GPS instead". The modal is closed (and reset) first, then this is called. */
  onSwitchToLiveRun?: () => void;
}

/** R6.8 "same payload": equal distance_m, equal duration_seconds, started_at equal as an instant. */
function payloadSig(p: RunPayload): string {
  return `${Math.round(p.distance_km * 1000)}|${p.duration_seconds}|${Date.parse(p.started_at)}`;
}

/**
 * Sprint 2 (E6) container for `LogRunModal`: owns the form values, the request phase, the result and
 * the idempotency key lifecycle. Rendered once in `MainApp`, so a run can be logged from any section.
 * The key is held in a ref and is never rendered or passed as a prop.
 */
export function LogRunContainer({ open, onClose, onLogged, onCompleteOnboarding, onSwitchToLiveRun }: LogRunContainerProps) {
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
    // Retry policy (3 attempts on NETWORK_ERROR, same key, 800 ms back-off, 15 s timeout) lives in runSubmit.ts.
    try {
      const data = await submitRun(payload, key, {
        onRetry: (attempt) => {
          setRetryAttempt(attempt);
          setPhaseBoth('retrying');
        },
        isCurrent: () => gen === genRef.current,
      });
      if (!data || gen !== genRef.current) return;
      // 201 and 200 replay are handled identically.
      keyRef.current = null;
      payloadRef.current = null;
      setResult(data);
      setPhaseBoth('success');
      onLogged(data);
    } catch (err) {
      if (gen !== genRef.current) return;
      const e = toApiError<RunLogError>(err);
      if (DROP_KEY_CODES.has(e.code)) keyRef.current = null;
      setError(e);
      setPhaseBoth('error');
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
      onSwitchToLiveRun={
        onSwitchToLiveRun
          ? () => {
              reset();
              onClose();
              onSwitchToLiveRun();
            }
          : undefined
      }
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
