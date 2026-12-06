// @vitest-environment jsdom
/**
 * Sprint 2 component tests: RunLogForm / LogRunModal, every state in S2 UX notes (note 3) and the
 * "States" table of S2 UX deliverables. Presentational components driven by props; `now` pins the clock.
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogRunModal } from '../../src/client/components/Runs/LogRunModal';
import { RunLogForm, type RunLogFormProps } from '../../src/client/components/Runs/RunLogForm';
import type { RunLogError, RunLogFormValues, RunLogResult } from '../../src/client/components/types';

afterEach(cleanup);

// Local clock: 6 Dec 2026, 12:00 local time.
const NOW = new Date(2026, 11, 6, 12, 0, 0);

function vals(over: Partial<RunLogFormValues> = {}): RunLogFormValues {
  return {
    distance_km: '5.25',
    duration_h: '0',
    duration_min: '30',
    duration_s: '0',
    start_date: '2026-12-06',
    start_time: '07:30',
    ...over,
  };
}

const EMPTY: RunLogFormValues = { distance_km: '', duration_h: '', duration_min: '', duration_s: '', start_date: '2026-12-06', start_time: '' };

function baseProps(over: Partial<RunLogFormProps> = {}): RunLogFormProps {
  return {
    values: vals(),
    onChange: vi.fn(),
    phase: 'idle',
    onSubmit: vi.fn(),
    onTryAgain: vi.fn(),
    onCancel: vi.fn(),
    onDone: vi.fn(),
    onLogAnother: vi.fn(),
    now: NOW,
    ...over,
  };
}

/** Controlled wrapper so typing updates `values` like the real container. */
function Controlled(props: Partial<RunLogFormProps> & { initial?: RunLogFormValues }) {
  const [values, setValues] = useState<RunLogFormValues>(props.initial ?? EMPTY);
  return (
    <RunLogForm
      {...baseProps(props)}
      values={values}
      onChange={(v) => {
        setValues(v);
        props.onChange?.(v);
      }}
    />
  );
}

const RESULT: RunLogResult = {
  run: {
    id: 7,
    distance_km: 5.25,
    duration_seconds: 1800,
    started_at: '2026-12-06T02:00:00.000Z',
    points_awarded: 105,
    ledger_id: 58,
    created_at: '2026-12-06T10:00:00.000Z',
  },
  balance: 1355,
  replayed: false,
};

const distanceInput = () => screen.getByLabelText(/^Distance/);
const submitBtn = () => screen.getByRole('button', { name: /Log run|Logging run|Retrying/ });

/* ------------------------------------------------------------------ idle and preview */

describe('RunLogForm: idle and live preview', () => {
  it('idle: distance, h/min/s, date + time, preview placeholders, Cancel + "Log run"', () => {
    render(<RunLogForm {...baseProps({ values: EMPTY })} />);
    expect(distanceInput()).toBeEnabled();
    for (const l of ['Hours', 'Minutes', 'Seconds', 'Start date', 'Start time']) expect(screen.getByLabelText(l)).toBeEnabled();
    expect(screen.getByLabelText('Start date')).toHaveAttribute('max', '2026-12-06');
    expect(screen.getByLabelText('Start date')).toHaveAttribute('min', '2026-11-06');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Log run' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    const preview = screen.getByRole('group', { name: 'Run preview' });
    expect(within(preview).getAllByText('—')).toHaveLength(3);
  });

  it('preview: 10.000 km in 0:24:00 = 25.00 km/h, no warning, 200 PTS', () => {
    render(<RunLogForm {...baseProps({ values: vals({ distance_km: '10.000', duration_h: '0', duration_min: '24', duration_s: '0' }) })} />);
    const preview = screen.getByRole('group', { name: 'Run preview' });
    expect(within(preview).getByText('25.00 km/h')).toBeInTheDocument();
    expect(within(preview).getByText('2:24 /km')).toBeInTheDocument();
    expect(within(preview).getByText('200 PTS')).toBeInTheDocument();
    expect(screen.queryByText("That's faster than 25 km/h")).toBeNull();
    expect(screen.getByText(/aren't credited/)).toBeInTheDocument(); // the neutral hint instead of the warning
  });

  it('preview: 10.000 km in 0:23:59 shows the > 25 km/h warning (25.02), earn 0 PTS, submit stays enabled', () => {
    const onSubmit = vi.fn();
    render(<RunLogForm {...baseProps({ onSubmit, values: vals({ distance_km: '10', duration_min: '23', duration_s: '59' }) })} />);
    expect(screen.getByText("That's faster than 25 km/h")).toBeInTheDocument();
    expect(screen.getAllByText(/25\.02 km\/h/).length).toBeGreaterThanOrEqual(1);
    expect(within(screen.getByRole('group', { name: 'Run preview' })).getByText('0 PTS')).toBeInTheDocument();
    expect(screen.getByText(/will be rejected and no\s+points will be awarded/)).toBeInTheDocument();
    expect(submitBtn()).toBeEnabled();
    fireEvent.click(submitBtn());
    expect(onSubmit).toHaveBeenCalledTimes(1); // the server decides
  });

  it.each([
    ['5.049', '100 PTS'],
    ['5.050', '101 PTS'],
    ['42.195', '843 PTS'],
    ['0.1', '2 PTS'],
  ])('preview points: %s km -> %s (floor, never up)', (km, pts) => {
    render(<RunLogForm {...baseProps({ values: vals({ distance_km: km, duration_h: '5' }) })} />);
    expect(within(screen.getByRole('group', { name: 'Run preview' })).getByText(pts)).toBeInTheDocument();
  });

  it('typing updates the preview (controlled wrapper) and calls onChange', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    await user.type(distanceInput(), '5,05');
    await user.type(screen.getByLabelText('Minutes'), '30');
    expect(onChange).toHaveBeenCalled();
    expect(within(screen.getByRole('group', { name: 'Run preview' })).getByText('101 PTS')).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------ field errors and submit */

describe('RunLogForm: field errors and submit', () => {
  it('empty submit: required errors on all three groups, aria-invalid, focus on Distance, onSubmit not called', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<RunLogForm {...baseProps({ values: EMPTY, onSubmit })} />);
    await user.click(screen.getByRole('button', { name: 'Log run' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Enter the distance in km.')).toBeInTheDocument();
    expect(screen.getByText('Enter how long the run took.')).toBeInTheDocument();
    expect(screen.getByText('Enter the date and time your run started.')).toBeInTheDocument();
    expect(distanceInput()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Hours')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Start date')).toHaveAttribute('aria-invalid', 'true');
    expect(distanceInput()).toHaveFocus();
  });

  it.each<[string, Partial<RunLogFormValues>, string, string]>([
    ['4 decimals', { distance_km: '5.0001' }, 'Distance can have at most 3 decimal places.', 'Distance'],
    ['too long', { distance_km: '250.001', duration_h: '23' }, 'Distance must be between 0.1 and 250 km.', 'Distance'],
    ['not a number', { distance_km: 'five' }, 'Enter a number of kilometres, like 5 or 5.25.', 'Distance'],
    ['minutes > 59', { duration_min: '75' }, 'Minutes and seconds must be between 0 and 59.', 'Hours'],
    ['31 days ago', { start_date: '2026-11-05', start_time: '07:30' }, 'Run must have started within the last 30 days.', 'Start date'],
    ['ends in future', { start_time: '11:50' }, "Run can't end in the future.", 'Start date'],
  ])('client error: %s', async (_name, over, message, focusLabel) => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<RunLogForm {...baseProps({ values: vals(over), onSubmit })} />);
    await user.click(screen.getByRole('button', { name: 'Log run' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByLabelText(new RegExp(`^${focusLabel}`))).toHaveFocus();
  });

  it('valid submit: onSubmit gets {distance_km, duration_seconds, started_at with local offset} and no key', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<RunLogForm {...baseProps({ onSubmit })} />);
    await user.click(screen.getByRole('button', { name: 'Log run' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0][0];
    expect(Object.keys(payload).sort()).toEqual(['distance_km', 'duration_seconds', 'started_at']);
    expect(payload.distance_km).toBe(5.25);
    expect(payload.duration_seconds).toBe(1800);
    expect(payload.started_at).toMatch(/^2026-12-06T07:30:00[+-]\d{2}:\d{2}$/);
    expect(Date.parse(payload.started_at)).toBe(new Date(2026, 11, 6, 7, 30).getTime());
  });

  it('exact 25 km/h is valid on the client (10 km in 24:00) and is submitted', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<RunLogForm {...baseProps({ onSubmit, values: vals({ distance_km: '10', duration_min: '24' }) })} />);
    await user.click(screen.getByRole('button', { name: 'Log run' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ distance_km: 10, duration_seconds: 1440 }));
  });

  it('server VALIDATION_ERROR fields show inline under each group, aria-invalid, no banner', () => {
    const error: RunLogError = {
      code: 'VALIDATION_ERROR',
      error: 'Invalid',
      fields: {
        distance_km: 'Distance must be between 0.1 and 250 km.',
        duration_seconds: 'Duration must be between 1 second and 24 hours.',
        started_at: 'Run must have started within the last 30 days.',
      },
    };
    render(<RunLogForm {...baseProps({ phase: 'error', error })} />);
    expect(screen.getByText('Distance must be between 0.1 and 250 km.')).toBeInTheDocument();
    expect(screen.getByText('Duration must be between 1 second and 24 hours.')).toBeInTheDocument();
    expect(screen.getByText('Run must have started within the last 30 days.')).toBeInTheDocument();
    expect(distanceInput()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Seconds')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Start time')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

/* ------------------------------------------------------------------ busy states */

describe('RunLogForm: submitting and retrying', () => {
  it('submitting: aria-busy, inputs and buttons disabled, "Logging run…", repeat submits ignored', () => {
    const onSubmit = vi.fn();
    const { container } = render(<RunLogForm {...baseProps({ phase: 'submitting', onSubmit })} />);
    const form = container.querySelector('form')!;
    expect(form).toHaveAttribute('aria-busy', 'true');
    expect(distanceInput()).toBeDisabled();
    for (const l of ['Hours', 'Minutes', 'Seconds', 'Start date', 'Start time']) expect(screen.getByLabelText(l)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    const btn = screen.getByRole('button', { name: /Logging run…/ });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-busy', 'true');
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('retrying: amber "Retrying safely… Attempt 2 of 3. Your run will only be credited once.", locked', () => {
    const onSubmit = vi.fn();
    const { container } = render(<RunLogForm {...baseProps({ phase: 'retrying', retryAttempt: 2, maxRetries: 3, onSubmit })} />);
    expect(screen.getByText('Connection interrupted. Retrying safely…')).toBeInTheDocument();
    expect(screen.getByText(/Attempt 2 of 3\. Your run will only be credited once\./)).toBeInTheDocument();
    expect(container.querySelector('form')).toHaveAttribute('aria-busy', 'true');
    expect(distanceInput()).toBeDisabled();
    expect(screen.getByRole('button', { name: /Retrying…/ })).toBeDisabled();
    fireEvent.submit(container.querySelector('form')!);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ success */

describe('RunLogForm: success', () => {
  it('success: "+105 PTS credited", new balance 1,355, run summary, Log another run + Done; heading focused', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onLogAnother = vi.fn();
    render(<RunLogForm {...baseProps({ phase: 'success', result: RESULT, onDone, onLogAnother })} />);
    const heading = screen.getByText('+105 PTS credited');
    expect(heading).toHaveFocus();
    expect(screen.getByText('New balance')).toBeInTheDocument();
    expect(screen.getByText('1,355')).toBeInTheDocument();
    for (const t of ['Distance', 'Duration', 'Started', 'Avg speed', 'Pace']) expect(screen.getByText(t)).toBeInTheDocument();
    expect(screen.getByText('10.50 km/h')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Distance/)).toBeNull(); // form replaced
    await user.click(screen.getByRole('button', { name: 'Log another run' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onLogAnother).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('a 200 replay renders identically to the 201', () => {
    const a = render(<RunLogForm {...baseProps({ phase: 'success', result: RESULT })} />);
    const html201 = a.container.innerHTML;
    a.unmount();
    const b = render(<RunLogForm {...baseProps({ phase: 'success', result: { ...RESULT, replayed: true } })} />);
    expect(b.container.innerHTML).toBe(html201);
  });
});

/* ------------------------------------------------------------------ error banners */

describe('RunLogForm: server error states', () => {
  function renderError(error: RunLogError, over: Partial<RunLogFormProps> = {}) {
    return render(<RunLogForm {...baseProps({ phase: 'error', error, ...over })} />);
  }

  it('SPEED_LIMIT_EXCEEDED: shows speed_kmh and the 25 km/h limit, "No points were awarded", form editable, no Try again, banner focused', () => {
    renderError({ code: 'SPEED_LIMIT_EXCEEDED', error: 'x', speed_kmh: 25.02, max_speed_kmh: 25 }, { values: vals({ distance_km: '10', duration_min: '23', duration_s: '59' }) });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Run not credited: faster than 25 km/h');
    expect(alert).toHaveTextContent('Your average speed was 25.02 km/h. The limit is 25 km/h. No points were awarded.');
    expect(alert.parentElement).toHaveFocus();
    expect(distanceInput()).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Log run' })).toBeEnabled();
  });

  it('RUN_ALREADY_LOGGED: banner + server message inline on the Start group', () => {
    const msg = "You've already logged a run that started at this time.";
    renderError({ code: 'RUN_ALREADY_LOGGED', error: msg });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Run already logged');
    expect(alert).toHaveTextContent('No points were awarded. If this is a different run, change the start time.');
    expect(screen.getByLabelText('Start date')).toHaveAttribute('aria-invalid', 'true');
    // the inline message under the Start group (outside the banner)
    const inline = screen.getAllByText(msg).filter((el) => !alert.contains(el));
    expect(inline).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('ONBOARDING_INCOMPLETE: own view "Finish setting up first", message + "No points were awarded.", Close and Complete setup', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onCompleteOnboarding = vi.fn();
    renderError({ code: 'ONBOARDING_INCOMPLETE', error: 'Please complete onboarding before logging a run.' }, { onDone, onCompleteOnboarding });
    expect(screen.getByRole('heading', { name: 'Finish setting up first' })).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Please complete onboarding before logging a run. No points were awarded.');
    expect(screen.queryByLabelText(/^Distance/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Complete setup' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onCompleteOnboarding).toHaveBeenCalledTimes(1);
  });

  it('ONBOARDING_INCOMPLETE without onCompleteOnboarding: only Close', () => {
    renderError({ code: 'ONBOARDING_INCOMPLETE', error: 'x' });
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Complete setup' })).toBeNull();
  });

  it('ROLLED_BACK: "Your run wasn\'t saved", no points, safe retry; Try again calls onTryAgain', async () => {
    const user = userEvent.setup();
    const onTryAgain = vi.fn();
    renderError({ code: 'ROLLED_BACK', error: 'The run could not be saved.' }, { onTryAgain });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Your run wasn't saved");
    expect(alert).toHaveTextContent('No points were awarded.');
    expect(alert).toHaveTextContent('Trying again is safe');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onTryAgain).toHaveBeenCalledTimes(1);
  });

  it('NETWORK_ERROR: "We couldn\'t confirm your run", Try again, and does NOT claim no points were awarded', async () => {
    const user = userEvent.setup();
    const onTryAgain = vi.fn();
    renderError({ code: 'NETWORK_ERROR', error: 'Network' } as RunLogError, { onTryAgain });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("We couldn't confirm your run");
    expect(alert).toHaveTextContent('Trying again is safe');
    expect(alert).not.toHaveTextContent(/No points/i);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onTryAgain).toHaveBeenCalledTimes(1);
  });

  it.each(['INTERNAL_ERROR', 'MALFORMED_JSON'])('%s: generic server error + Try again', (code) => {
    renderError({ code, error: 'x' } as RunLogError);
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong on our side');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it.each(['IDEMPOTENCY_KEY_MISMATCH', 'IDEMPOTENCY_KEY_REQUIRED', 'IDEMPOTENCY_KEY_INVALID', 'SOMETHING_UNKNOWN'])(
    '%s: generic "Something went wrong", no points, no Try again',
    (code) => {
      renderError({ code, error: 'x' } as RunLogError);
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(/^Something went wrong/);
      expect(alert).toHaveTextContent("We couldn't log this run. No points were awarded. Check your run and submit again.");
      expect(alert).not.toHaveTextContent('on our side');
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(distanceInput()).toBeEnabled();
    },
  );

  it('UNAUTHENTICATED: "Your session has expired"', () => {
    renderError({ code: 'UNAUTHENTICATED', error: 'x' });
    expect(screen.getByRole('alert')).toHaveTextContent('Your session has expired');
  });

  it('editing after an error calls onChange (container resets to idle and drops the key)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderError({ code: 'SPEED_LIMIT_EXCEEDED', error: 'x', speed_kmh: 25.02, max_speed_kmh: 25 }, { onChange });
    await user.type(screen.getByLabelText('Seconds'), '1');
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

/* ------------------------------------------------------------------ LogRunModal */

describe('LogRunModal', () => {
  function modalProps(over: Partial<Parameters<typeof LogRunModal>[0]> = {}) {
    const { onCancel: _c, onDone: _d, ...rest } = baseProps();
    return { ...rest, open: true, onClose: vi.fn(), ...over };
  }

  it('closed: renders nothing', () => {
    render(<LogRunModal {...modalProps({ open: false })} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('idle: dialog named "Log a run" with description; Cancel, Escape and the close button call onClose', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<LogRunModal {...modalProps({ onClose })} />);
    const dialog = screen.getByRole('dialog', { name: 'Log a run' });
    expect(dialog).toHaveAccessibleDescription(/Earn 20 PTS for every km you run/);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await user.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it.each(['submitting', 'retrying'] as const)('%s: modal locked (no close button, Escape ignored)', (phase) => {
    const onClose = vi.fn();
    render(<LogRunModal {...modalProps({ onClose, phase, retryAttempt: 2, maxRetries: 3 })} />);
    const dialog = screen.getByRole('dialog', { name: 'Log a run' });
    expect(within(dialog).queryByRole('button', { name: 'Close dialog' })).toBeNull();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('success: dialog named "Run logged"; Done calls onClose', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<LogRunModal {...modalProps({ onClose, phase: 'success', result: { ...RESULT, replayed: true } })} />);
    const dialog = screen.getByRole('dialog', { name: 'Run logged' });
    expect(within(dialog).getByText('+105 PTS credited')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('onboarding incomplete: dialog name stays "Log a run" and "Finish setting up first" appears exactly once', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCompleteOnboarding = vi.fn();
    render(
      <LogRunModal
        {...modalProps({
          onClose,
          onCompleteOnboarding,
          phase: 'error',
          error: { code: 'ONBOARDING_INCOMPLETE', error: 'Please complete onboarding before logging a run.' },
        })}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Log a run' });
    expect(dialog).not.toHaveAccessibleName(/Finish setting up first/);
    expect(screen.getAllByText('Finish setting up first')).toHaveLength(1);
    expect((document.body.textContent ?? '').split('Finish setting up first').length - 1).toBe(1);
    expect(screen.getAllByRole('heading', { name: 'Finish setting up first' })).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(within(dialog).getByRole('button', { name: 'Complete setup' }));
    expect(onCompleteOnboarding).toHaveBeenCalledTimes(1);
  });

  it('the idempotency key is never a prop and never rendered (no UUID in the DOM in any view)', () => {
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    for (const p of [
      modalProps(),
      modalProps({ phase: 'success', result: RESULT }),
      modalProps({ phase: 'error', error: { code: 'ROLLED_BACK', error: 'x' } }),
    ]) {
      const r = render(<LogRunModal {...p} />);
      expect(document.body.innerHTML).not.toMatch(uuid);
      r.unmount();
    }
  });
});
