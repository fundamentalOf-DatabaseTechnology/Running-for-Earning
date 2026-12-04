const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const PASSWORD_MIN_LENGTH = 8;
export const USERNAME_MIN_LENGTH = 3;

export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

/** True when `value` is a finite number inside `[min, max]`. */
export function isValidNumberInRange(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

export type PasswordChecks = {
  length: boolean;
  number: boolean;
  mixedCase: boolean;
  symbol: boolean;
};

export function getPasswordChecks(password: string): PasswordChecks {
  return {
    length: password.length >= PASSWORD_MIN_LENGTH,
    number: /\d/.test(password),
    mixedCase: /[a-z]/.test(password) && /[A-Z]/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
  };
}

/** 0 = empty, 1 = weak, 2 = fair, 3 = strong. */
export function getPasswordStrength(password: string): 0 | 1 | 2 | 3 {
  if (!password) return 0;

  const checks = getPasswordChecks(password);
  const score = [checks.length, checks.number, checks.mixedCase, checks.symbol].filter(Boolean).length;

  if (!checks.length || score <= 1) return 1;
  if (score === 2) return 2;
  return 3;
}
