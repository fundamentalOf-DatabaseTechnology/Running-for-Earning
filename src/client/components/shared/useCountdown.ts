import { useEffect, useRef, useState } from 'react';

/**
 * Counts down from `seconds` to 0 (wall-clock based, so it stays accurate if the
 * tab is throttled) and calls `onExpire` once at 0. UI-only state; no network.
 * To restart with the same value (e.g. a second 423 response), remount the
 * consuming component with a new React `key`.
 */
export function useCountdown(seconds: number, onExpire?: () => void): number {
  const total = Math.max(0, Math.ceil(seconds));
  const [remaining, setRemaining] = useState(total);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    setRemaining(total);
    if (total === 0) {
      onExpireRef.current?.();
      return undefined;
    }
    const start = Date.now();
    const id = window.setInterval(() => {
      const left = Math.max(0, total - Math.floor((Date.now() - start) / 1000));
      setRemaining(left);
      if (left === 0) {
        window.clearInterval(id);
        onExpireRef.current?.();
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [total]);

  return remaining;
}
