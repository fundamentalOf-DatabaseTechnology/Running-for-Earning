// @vitest-environment jsdom
/**
 * Sprint 4 QA (E11 UX, presentational): `StaffVoucherScannerModal` result phases (AC-11.4 / AC-11.7 look and copy
 * via STAFF_SCAN_COPY, AC-11.6 plain-text scanned value) and `WalletList` "Validate voucher" only when
 * `onValidateVoucher` is passed (AC-11.2, component level). Props-only: no fetch, no camera.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  STAFF_SCAN_COPY,
  StaffVoucherScannerModal,
  type StaffVoucherScannerModalProps,
} from '../../src/client/components/Wallet/StaffVoucherScannerModal';
import { WalletList } from '../../src/client/components/Wallet/WalletList';
import type { StaffVoucher, StaffScanPhase } from '../../src/client/components/types';

afterEach(cleanup);

function voucher(over: Partial<StaffVoucher> = {}): StaffVoucher {
  return {
    id: 42,
    redemption_code: 'RDM-48213',
    voucher_code: 'RUN-SOC-4821',
    item: { id: 3, title: 'Running Socks', image: null, fulfillment: 'digital' },
    status: 'Used',
    created_at: '2026-12-01T09:00:00.000Z',
    voucher_expires_at: '2026-12-31T09:00:00.000Z',
    used_at: '2026-12-07T15:04:05.123Z',
    owner: { display_name: 'Demo Runner' },
    validated_by: { id: 7, display_name: 'Counter Staff' },
    ...over,
  };
}

function props(over: Partial<StaffVoucherScannerModalProps> = {}): StaffVoucherScannerModalProps {
  return {
    open: true,
    phase: 'scanning',
    platform: 'android',
    scannerSlot: <div data-testid="scanner-stub" />,
    voucher: null,
    lastValue: null,
    retryAfterSeconds: null,
    retryAttempt: 0,
    maxRetries: 3,
    error: null,
    manualCode: '',
    manualError: null,
    onManualCodeChange: vi.fn(),
    onSubmitManualCode: vi.fn(),
    onScanNext: vi.fn(),
    onTryAgain: vi.fn(),
    onRetryCamera: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
}

function resultOf(phase: StaffScanPhase, v: StaffVoucher) {
  const { container, unmount } = render(<StaffVoucherScannerModal {...props({ phase, voucher: v })} />);
  const card = container.ownerDocument.querySelector('[data-result]') as HTMLElement | null;
  const heading = card ? within(card).getByRole('heading').textContent : null;
  const icon = card?.querySelector('svg path')?.getAttribute('d') ?? null;
  const tone = card?.getAttribute('data-result') ?? null;
  const live = container.ownerDocument.querySelector('[aria-live="assertive"]')?.textContent ?? '';
  const text = container.ownerDocument.body.textContent ?? '';
  unmount();
  return { heading, icon, tone, live, text };
}

describe('StaffVoucherScannerModal result phases', () => {
  it('success: "Voucher validated" + "Marked as used", reward, code, customer, Scan next; announced assertively', () => {
    const p = props({ phase: 'success', voucher: voucher() });
    render(<StaffVoucherScannerModal {...p} />);
    expect(screen.getByRole('heading', { name: STAFF_SCAN_COPY.successTitle })).toBeInTheDocument();
    expect(screen.getByText(STAFF_SCAN_COPY.successSub)).toBeInTheDocument();
    expect(screen.getByText('Running Socks')).toBeInTheDocument();
    expect(screen.getByText('RUN-SOC-4821')).toBeInTheDocument();
    expect(screen.getByText('Demo Runner')).toBeInTheDocument();
    expect(screen.queryByText(STAFF_SCAN_COPY.doNotHandOver)).not.toBeInTheDocument();
    expect(screen.queryByTestId('scanner-stub')).not.toBeInTheDocument(); // camera unmounted in result phases
    fireEvent.click(screen.getByRole('button', { name: 'Scan next' }));
    expect(p.onScanNext).toHaveBeenCalledTimes(1);
  });

  it('success with owner.display_name null → "Running & Earning member"', () => {
    render(<StaffVoucherScannerModal {...props({ phase: 'success', voucher: voucher({ owner: { display_name: null } }) })} />);
    expect(screen.getByText(STAFF_SCAN_COPY.memberFallback)).toBeInTheDocument();
  });

  it('already-used: "Already used", "Do not hand over the reward.", "by {staff}"', () => {
    render(<StaffVoucherScannerModal {...props({ phase: 'already-used', voucher: voucher() })} />);
    expect(screen.getByRole('heading', { name: STAFF_SCAN_COPY.alreadyUsedTitle })).toBeInTheDocument();
    expect(screen.getByText(STAFF_SCAN_COPY.doNotHandOver)).toBeInTheDocument();
    expect(screen.getByText('by Counter Staff')).toBeInTheDocument();
    expect(screen.queryByText(STAFF_SCAN_COPY.successSub)).not.toBeInTheDocument();
  });

  it('already-used with validated_by null → "by the customer in the app"', () => {
    render(<StaffVoucherScannerModal {...props({ phase: 'already-used', voucher: voucher({ validated_by: null }) })} />);
    expect(screen.getByText('by the customer in the app')).toBeInTheDocument();
  });

  it('expired: "Expired", "Do not hand over the reward.", expiry date line', () => {
    render(<StaffVoucherScannerModal {...props({ phase: 'expired', voucher: voucher({ status: 'Expired', used_at: null, validated_by: null }) })} />);
    expect(screen.getByRole('heading', { name: STAFF_SCAN_COPY.expiredTitle })).toBeInTheDocument();
    expect(screen.getByText(STAFF_SCAN_COPY.doNotHandOver)).toBeInTheDocument();
    expect(screen.getByText('Expired on')).toBeInTheDocument();
  });

  it('the three hand-over outcomes differ in heading, icon, tone and second line', () => {
    const s = resultOf('success', voucher());
    const u = resultOf('already-used', voucher());
    const e = resultOf('expired', voucher({ status: 'Expired', used_at: null, validated_by: null }));
    expect(new Set([s.heading, u.heading, e.heading]).size).toBe(3);
    expect(new Set([s.icon, u.icon, e.icon]).size).toBe(3);
    expect(new Set([s.tone, u.tone, e.tone]).size).toBe(3);
    expect(s.tone).toBe('success');
    expect(s.live).toMatch(/Voucher validated/);
    expect(u.live).toMatch(/Do not hand over the reward/);
    expect(e.live).toMatch(/Do not hand over the reward/);
    expect(s.text).not.toMatch(/Do not hand over/i);
  });

  it('a result phase without a voucher never shows the success look', () => {
    render(<StaffVoucherScannerModal {...props({ phase: 'success', voucher: null })} />);
    expect(screen.queryByText(STAFF_SCAN_COPY.successTitle)).not.toBeInTheDocument();
    expect(document.querySelector('[data-result="success"]')).toBeNull();
  });

  it('invalid-code: the scanned value is plain text (no link), capped at 64 chars + "…"', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const long = `https://evil.example/${'x'.repeat(80)}`;
    render(<StaffVoucherScannerModal {...props({ phase: 'invalid-code', lastValue: long })} />);
    expect(screen.getByText(STAFF_SCAN_COPY.invalid)).toBeInTheDocument();
    expect(document.querySelector('a')).toBeNull();
    expect(screen.getByText(`${long.slice(0, 64)}…`)).toBeInTheDocument();
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('manual entry: "abc" shows the format error and does not submit; " run-abc-1234 " submits the normalised code', () => {
    const p = props({ phase: 'camera-denied', manualCode: 'abc' });
    const { rerender } = render(<StaffVoucherScannerModal {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Validate code' }));
    expect(p.onSubmitManualCode).not.toHaveBeenCalled();
    expect(screen.getByText('Enter a code like RUN-ABC-1234.')).toBeInTheDocument();
    rerender(<StaffVoucherScannerModal {...p} manualCode=" run-abc-1234 " />);
    fireEvent.click(screen.getByRole('button', { name: 'Validate code' }));
    expect(p.onSubmitManualCode).toHaveBeenCalledWith('RUN-ABC-1234');
  });

  it('camera-denied copy depends on the platform', () => {
    const { rerender } = render(<StaffVoucherScannerModal {...props({ phase: 'camera-denied', platform: 'android' })} />);
    expect(screen.getByText(STAFF_SCAN_COPY.cameraDeniedAndroid)).toBeInTheDocument();
    rerender(<StaffVoucherScannerModal {...props({ phase: 'camera-denied', platform: 'web' })} />);
    expect(screen.getByText(STAFF_SCAN_COPY.cameraDeniedWeb)).toBeInTheDocument();
  });
});

describe('WalletList "Validate voucher" entry (staff only)', () => {
  const base = { vouchers: [], onSelectVoucher: vi.fn() };

  it('not rendered in any status when onValidateVoucher is omitted', () => {
    for (const status of ['loading', 'error', 'ready'] as const) {
      const { unmount } = render(<WalletList {...base} status={status} />);
      expect(screen.queryByRole('button', { name: /Validate voucher/ })).not.toBeInTheDocument();
      unmount();
    }
  });

  it('rendered in loading, error, empty and ready states when passed; click calls it', () => {
    const onValidateVoucher = vi.fn();
    for (const status of ['loading', 'error', 'ready'] as const) {
      const { unmount } = render(<WalletList {...base} vouchers={status === 'ready' ? [] : null} status={status} onValidateVoucher={onValidateVoucher} />);
      fireEvent.click(screen.getByRole('button', { name: /Validate voucher/ }));
      unmount();
    }
    expect(onValidateVoucher).toHaveBeenCalledTimes(3);
  });
});
