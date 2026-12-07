// @vitest-environment jsdom
/**
 * Sprint 4 QA: `LogRunContainer` (the manual Log Run flow) after Dev moved the Sprint 2 retry loop into
 * `views/runSubmit.ts` (D9.5). `fetch` is stubbed, so the real `api()` + `submitRun()` + container run.
 * Oracle: the Sprint 2 container spec (S2 Dev tasks "Container state" / "Idempotency-key lifecycle" /
 * "Response → props"): network failures retried 3× with the same key; Try again = same key; any field
 * change = new key; 5xx/ROLLED_BACK → error + Try again (no automatic retry); 422/409 mappings.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogRunContainer } from '../../src/client/views/LogRunContainer';
import type { RunLogResult } from '../../src/client/components/types';

type Reply = { status: number; body?: unknown } | 'network';

let replies: Reply[] = [];
let calls: Array<{ url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];

function fakeFetch(url: string, init: RequestInit) {
  calls.push({
    url,
    method: String(init.method),
    headers: init.headers as Record<string, string>,
    body: JSON.parse(String(init.body)),
  });
  const r = replies.shift() ?? 'network';
  if (r === 'network') return Promise.reject(new TypeError('Failed to fetch'));
  return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body ?? null, headers: new Headers() });
}

beforeEach(() => {
  replies = [];
  calls = [];
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function yesterday(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function result(balance: number, replayed = false): RunLogResult {
  return {
    run: { id: 7, distance_km: 5.25, duration_seconds: 1800, started_at: `${yesterday()}T07:30:00+00:00`, points_awarded: 105, ledger_id: 9, created_at: new Date().toISOString() },
    balance,
    replayed,
  };
}

function setup(props: Partial<Parameters<typeof LogRunContainer>[0]> = {}) {
  const onLogged = vi.fn();
  const onClose = vi.fn();
  render(<LogRunContainer open onClose={onClose} onLogged={onLogged} {...props} />);
  return { onLogged, onClose };
}

function fill(distance = '5.25') {
  fireEvent.change(screen.getByLabelText(/^Distance/), { target: { value: distance } });
  fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '30' } });
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: yesterday() } });
  fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '07:30' } });
}

const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Log run' }));
const keys = () => calls.map((c) => c.headers['Idempotency-Key']);

describe('LogRunContainer (manual Log Run) after the runSubmit extraction', () => {
  it('success: one POST /api/runs with header key = body key; onLogged gets the server result; "New balance" = result.balance', async () => {
    replies = [{ status: 201, body: result(655) }];
    const { onLogged } = setup();
    fill();
    submit();
    await screen.findByText('New balance');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/api\/runs$/);
    expect(calls[0].method).toBe('POST');
    expect(Object.keys(calls[0].body).sort()).toEqual(['distance_km', 'duration_seconds', 'idempotency_key', 'started_at']);
    expect(calls[0].body).toMatchObject({ distance_km: 5.25, duration_seconds: 1800 });
    expect(calls[0].headers['Idempotency-Key']).toBe(calls[0].body.idempotency_key);
    expect(calls[0].headers['Idempotency-Key']).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(onLogged).toHaveBeenCalledTimes(1);
    expect(onLogged.mock.calls[0][0].balance).toBe(655);
    expect(screen.getByText('655')).toBeInTheDocument();
  });

  it('a 200 replay is treated exactly like a 201', async () => {
    replies = [{ status: 200, body: result(700, true) }];
    const { onLogged } = setup();
    fill();
    submit();
    await screen.findByText('New balance');
    expect(onLogged.mock.calls[0][0]).toMatchObject({ balance: 700, replayed: true });
  });

  it('automatic retries on NETWORK_ERROR (2 failures, then 201) reuse the SAME key and identical bodies; "Attempt 2 of 3" shown', async () => {
    replies = ['network', 'network', { status: 201, body: result(655) }];
    const { onLogged } = setup();
    fill();
    submit();
    await screen.findByText(/Attempt 2 of 3/, {}, { timeout: 3000 });
    await screen.findByText('New balance', {}, { timeout: 6000 });
    expect(calls).toHaveLength(3);
    expect(new Set(keys()).size).toBe(1);
    expect(new Set(calls.map((c) => JSON.stringify(c.body))).size).toBe(1);
    expect(onLogged).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('3 network failures → error banner with Try again; Try again sends the SAME key and body', async () => {
    replies = ['network', 'network', 'network', { status: 201, body: result(655) }];
    setup();
    fill();
    submit();
    const again = await screen.findByRole('button', { name: 'Try again' }, { timeout: 6000 });
    expect(calls).toHaveLength(3);
    expect(screen.getByText("We couldn't confirm your run")).toBeInTheDocument();
    fireEvent.click(again);
    await screen.findByText('New balance');
    expect(calls).toHaveLength(4);
    expect(new Set(keys()).size).toBe(1);
    expect(new Set(calls.map((c) => JSON.stringify(c.body))).size).toBe(1);
  }, 15_000);

  it('5xx ROLLED_BACK / INTERNAL_ERROR are NOT retried automatically (S2 spec: network only); Try again reuses the key', async () => {
    replies = [{ status: 500, body: { code: 'ROLLED_BACK', error: 'rolled back' } }, { status: 500, body: { code: 'INTERNAL_ERROR', error: 'x' } }, { status: 201, body: result(1) }];
    setup();
    fill();
    submit();
    await screen.findByText("Your run wasn't saved");
    expect(calls).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Something went wrong on our side');
    expect(calls).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('New balance');
    expect(calls).toHaveLength(3);
    expect(new Set(keys()).size).toBe(1);
  });

  it('changing a field after an error, then resubmitting, generates a NEW key (and the banner is cleared)', async () => {
    replies = [{ status: 500, body: { code: 'ROLLED_BACK' } }, { status: 201, body: result(1) }];
    setup();
    fill();
    submit();
    await screen.findByText("Your run wasn't saved");
    fireEvent.change(screen.getByLabelText(/^Distance/), { target: { value: '5.3' } });
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    submit();
    await screen.findByText('New balance');
    expect(calls).toHaveLength(2);
    expect(keys()[0]).not.toBe(keys()[1]);
    expect(calls[1].body.distance_km).toBe(5.3);
  });

  it('changing a field and changing it back still drops the key (any change = new key)', async () => {
    replies = [{ status: 500, body: { code: 'ROLLED_BACK' } }, { status: 201, body: result(1) }];
    setup();
    fill();
    submit();
    await screen.findByText("Your run wasn't saved");
    fireEvent.change(screen.getByLabelText(/^Distance/), { target: { value: '5.3' } });
    fireEvent.change(screen.getByLabelText(/^Distance/), { target: { value: '5.25' } });
    submit();
    await screen.findByText('New balance');
    expect(keys()[0]).not.toBe(keys()[1]);
  });

  it('"Log another run" after success resets the form; the next submit uses a new key', async () => {
    replies = [{ status: 201, body: result(1) }, { status: 201, body: result(2) }];
    setup();
    fill();
    submit();
    fireEvent.click(await screen.findByRole('button', { name: 'Log another run' }));
    expect(screen.getByLabelText(/^Distance/)).toHaveValue('');
    fill();
    submit();
    await screen.findByText('New balance');
    expect(keys()).toHaveLength(2);
    expect(keys()[0]).not.toBe(keys()[1]);
  });

  it('422 SPEED_LIMIT_EXCEEDED → banner with speed_kmh and "No points were awarded", no Try again, no onLogged', async () => {
    replies = [{ status: 422, body: { code: 'SPEED_LIMIT_EXCEEDED', error: 'too fast', speed_kmh: 31.5, max_speed_kmh: 25 } }];
    const { onLogged } = setup();
    fill();
    submit();
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Run not credited: faster than 25 km/h')).toBeInTheDocument();
    expect(alert).toHaveTextContent(/31\.50 km\/h/); // formatSpeedKmh: 2 decimals
    expect(alert).toHaveTextContent('No points were awarded.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(onLogged).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it('409 RUN_ALREADY_LOGGED → "Run already logged" banner + inline start-time error; no Try again', async () => {
    replies = [{ status: 409, body: { code: 'RUN_ALREADY_LOGGED', error: "You've already logged a run that started at this time." } }];
    setup();
    fill();
    submit();
    await screen.findByText('Run already logged');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Start date')).toHaveAttribute('aria-invalid', 'true');
  });

  it('409 ONBOARDING_INCOMPLETE → onboarding view with Complete setup (when provided)', async () => {
    replies = [{ status: 409, body: { code: 'ONBOARDING_INCOMPLETE', error: 'Finish your profile first.' } }];
    const onCompleteOnboarding = vi.fn();
    const { onClose } = setup({ onCompleteOnboarding });
    fill();
    submit();
    fireEvent.click(await screen.findByRole('button', { name: 'Complete setup' }));
    expect(onClose).toHaveBeenCalled();
    expect(onCompleteOnboarding).toHaveBeenCalledTimes(1);
  });

  it('422 IDEMPOTENCY_KEY_MISMATCH drops the key: resubmitting the same values uses a NEW key', async () => {
    replies = [{ status: 422, body: { code: 'IDEMPOTENCY_KEY_MISMATCH', error: 'x' } }, { status: 201, body: result(1) }];
    setup();
    fill();
    submit();
    await screen.findByText('Something went wrong');
    submit();
    await screen.findByText('New balance');
    expect(keys()[0]).not.toBe(keys()[1]);
  });

  it('double submit while in flight sends one request', async () => {
    let release: (v: unknown) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init: RequestInit) => {
        calls.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
        return new Promise((res) => {
          release = () => res({ ok: true, status: 201, json: async () => result(1), headers: new Headers() });
        });
      }),
    );
    setup();
    fill();
    submit();
    const form = screen.getByRole('button', { name: /Logging run/ }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(calls).toHaveLength(1);
    await act(async () => release(null));
    await screen.findByText('New balance');
  });

  describe('"Track with GPS instead" (onSwitchToLiveRun)', () => {
    it('absent when the prop is not provided', () => {
      setup();
      expect(screen.queryByRole('button', { name: /Track with GPS instead/ })).not.toBeInTheDocument();
    });

    it('shown when provided; click closes (resets) the modal and calls it once', () => {
      const onSwitchToLiveRun = vi.fn();
      const { onClose } = setup({ onSwitchToLiveRun });
      fireEvent.click(screen.getByRole('button', { name: /Track with GPS instead/ }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onSwitchToLiveRun).toHaveBeenCalledTimes(1);
    });

    it('hidden while submitting/retrying, shown again in the error state', async () => {
      replies = ['network', 'network', 'network'];
      setup({ onSwitchToLiveRun: vi.fn() });
      fill();
      submit();
      expect(screen.queryByRole('button', { name: /Track with GPS instead/ })).not.toBeInTheDocument();
      await screen.findByText(/Attempt 2 of 3/, {}, { timeout: 3000 });
      expect(screen.queryByRole('button', { name: /Track with GPS instead/ })).not.toBeInTheDocument();
      await screen.findByRole('button', { name: 'Try again' }, { timeout: 6000 });
      expect(screen.getByRole('button', { name: /Track with GPS instead/ })).toBeInTheDocument();
    }, 15_000);
  });
});
