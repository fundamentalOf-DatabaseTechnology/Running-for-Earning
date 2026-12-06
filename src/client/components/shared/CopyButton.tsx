import { useEffect, useState } from 'react';
import { Button, type ButtonProps } from './Button';

export interface CopyButtonProps extends Omit<ButtonProps, 'onClick' | 'children'> {
  /** Text to copy (e.g. a voucher code). */
  value: string;
  label?: string;
  /** Optional hook for analytics/toasts after a successful copy. */
  onCopied?: (value: string) => void;
}

/** Copies `value` with the browser Clipboard API and shows "Copied" for 2 s. No network calls. */
export function CopyButton({ value, label = 'Copy code', onCopied, variant = 'primary', size = 'sm', ...rest }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);

  const handleClick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      onCopied?.(value);
    } catch {
      // Clipboard unavailable (e.g. insecure context): the code stays visible and selectable.
    }
  };

  return (
    <Button variant={variant} size={size} onClick={handleClick} aria-label={copied ? `Copied ${value}` : `${label}: ${value}`} {...rest}>
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </Button>
  );
}
