import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecurringSchedulePicker } from '../../../react/components/RecurringSchedulePicker.js';
import { I18nProvider, type useT } from '../../../../i18n/index.js';
import type { ScheduleValue } from '../../../types.js';

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

describe('RecurringSchedulePicker', () => {
  it('shows the schedule summary on the trigger and opens the popover on click', async () => {
    const value: ScheduleValue = { kind: 'daily', time: '09:00', timezone: 'UTC' };
    render(<RecurringSchedulePicker value={value} onChange={vi.fn()} />);
    expect(screen.getByText('Daily')).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Daily at 9:00 AM/ }));
    expect(screen.getByRole('tablist')).toBeInTheDocument();
  });

  it('switching kind tabs shows the weekday grid only for weekly', async () => {
    const value: ScheduleValue = { kind: 'daily', time: '09:00', timezone: 'UTC' };
    render(<RecurringSchedulePicker value={value} onChange={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /Daily at/ }));
    expect(screen.queryByLabelText('Weekday')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Weekdays' }));
    expect(screen.queryByLabelText('Weekday')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Weekly' }));
    expect(screen.getByLabelText('Weekday')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Hourly' }));
    expect(screen.queryByLabelText('Weekday')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Minute of every hour')).toBeInTheDocument();
  });

  it('editing the schedule and clicking Done commits the new value and closes', async () => {
    const value: ScheduleValue = { kind: 'daily', time: '09:00', timezone: 'UTC' };
    const onChange = vi.fn();
    render(<RecurringSchedulePicker value={value} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: /Daily at/ }));

    const timeInput = screen.getByLabelText('Time') as HTMLInputElement;
    await userEvent.clear(timeInput);
    await userEvent.type(timeInput, '13:00');

    await userEvent.click(screen.getByRole('button', { name: 'Done' }));

    expect(onChange).toHaveBeenCalledWith({ kind: 'daily', time: '13:00', timezone: 'UTC' });
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('closes the popover on outside click without committing', async () => {
    const value: ScheduleValue = { kind: 'daily', time: '09:00', timezone: 'UTC' };
    const onChange = vi.fn();
    render(
      <div>
        <RecurringSchedulePicker value={value} onChange={onChange} />
        <button type="button">outside</button>
      </div>,
    );
    await userEvent.click(screen.getByRole('button', { name: /Daily at/ }));
    expect(screen.getByRole('tablist')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'outside' }));
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('disables the trigger when disabled', () => {
    const value: ScheduleValue = { kind: 'hourly', minute: 0 };
    render(<RecurringSchedulePicker value={value} onChange={vi.fn()} disabled />);
    expect(screen.getByRole('button')).toBeDisabled();
  });

  it('accepts a custom kinds/weekdays/timezones configuration', async () => {
    const value: ScheduleValue = { kind: 'weekly', weekday: 1, time: '09:00', timezone: 'UTC' };
    render(
      <RecurringSchedulePicker
        value={value}
        onChange={vi.fn()}
        kinds={[{ kind: 'weekly', label: 'Weekly' }]}
        weekdays={[{ value: 1, short: 'M', long: 'Mon-day' }]}
        timezones={['UTC']}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Mon-day at/ }));
    expect(screen.queryByRole('tab', { name: 'Hourly' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'M' })).toBeInTheDocument();
  });

  it('keeps the recurring-only choices by default and shows a saved special schedule', async () => {
    const value: ScheduleValue = { kind: 'daily', time: '09:00', timezone: 'UTC' };
    const { rerender } = render(<RecurringSchedulePicker value={value} onChange={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /Daily at/ }));
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Hourly', 'Daily', 'Weekdays', 'Weekly']);
    await userEvent.click(screen.getByRole('button', { name: /Daily at/ }));
    rerender(<RecurringSchedulePicker value={{ kind: 'cron', expression: '0 9 * * *', timezone: 'UTC' }} onChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Cron/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Cron/ }));
    expect(screen.getByRole('tab', { name: 'Cron' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: 'Once' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Cron expression')).toHaveValue('0 9 * * *');
  });

  it('offers no once or cron tab to a hook that cannot edit them', () => {
    const recurringOnly = () => ({
      containerRef: { current: null }, open: true, toggleOpen: vi.fn(),
      state: { kind: 'daily' as const, minute: 0, weekday: 1, time: '09:00', timezone: 'UTC' }, timezones: ['UTC'],
      setKind: vi.fn(), setWeekday: vi.fn(), setMinute: vi.fn(), setTime: vi.fn(), setTimezone: vi.fn(), commit: vi.fn(),
    });
    render(<RecurringSchedulePicker value={{ kind: 'cron', expression: '0 9 * * *', timezone: 'UTC' }} onChange={vi.fn()}
      allowOnceAndCron useRecurringSchedulePicker={recurringOnly as any} />);
    expect(screen.getByRole('button', { name: /Cron/ })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Hourly', 'Daily', 'Weekdays', 'Weekly']);
  });

  it('uses all tabs with advanced schedules enabled and Sunday-first weekday labels', async () => {
    const value: ScheduleValue = { kind: 'weekly', weekday: 1, time: '09:00', timezone: 'UTC' };
    render(<RecurringSchedulePicker value={value} onChange={vi.fn()} allowOnceAndCron />);
    await userEvent.click(screen.getByRole('button', { name: /Monday at/ }));
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Hourly', 'Daily', 'Weekdays', 'Weekly', 'Once', 'Cron']);
    expect(screen.getByRole('button', { name: 'Mon' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Sun' }));
    expect(screen.getByRole('button', { name: 'Sun' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('commits a timezone selected from the runtime choices', async () => {
    const onChange = vi.fn();
    render(<RecurringSchedulePicker value={{ kind: 'daily', time: '09:00', timezone: 'UTC' }} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: /Daily at/ }));
    await userEvent.selectOptions(screen.getByLabelText('Timezone'), 'Asia/Tokyo');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'daily', time: '09:00', timezone: 'Asia/Tokyo' });
  });

  it('renders translated copy end-to-end under an I18nProvider', async () => {
    const value: ScheduleValue = { kind: 'daily', time: '09:00', timezone: 'UTC' };
    render(
      <I18nProvider dictionaries={{ fr: { Daily: 'Quotidien', Done: 'Terminé', Time: 'Heure' } }} initialLocale="fr">
        <RecurringSchedulePicker value={value} onChange={vi.fn()} />
      </I18nProvider>,
    );
    expect(screen.getByText('Quotidien')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Quotidien/ }));
    expect(screen.getByText('Heure')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Terminé' })).toBeInTheDocument();
  });
});

describe('RecurringSchedulePicker 4-pattern hook override test suite', () => {
  const sampleValue: ScheduleValue = { kind: 'hourly', minute: 15 };

  it('Pattern 1 — State 1: Closed popover state via hook override', () => {
    const customHook = () => ({
      containerRef: { current: null },
      open: false,
      toggleOpen: vi.fn(),
      state: { kind: 'hourly' as const, minute: 15, weekday: 0, time: '09:00', timezone: 'UTC' },
      timezones: ['UTC'],
      setKind: vi.fn(),
      setWeekday: vi.fn(),
      setMinute: vi.fn(),
      setTime: vi.fn(),
      setTimezone: vi.fn(),
      commit: vi.fn(),
    });

    render(
      <RecurringSchedulePicker
        value={sampleValue}
        onChange={vi.fn()}
        useRecurringSchedulePicker={customHook as any}
      />,
    );

    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('Pattern 2 — State 2: Open popover state via hook override', () => {
    const customHook = () => ({
      containerRef: { current: null },
      open: true,
      toggleOpen: vi.fn(),
      state: { kind: 'daily' as const, minute: 0, weekday: 0, time: '09:00', timezone: 'UTC' },
      timezones: ['UTC'],
      setKind: vi.fn(),
      setWeekday: vi.fn(),
      setMinute: vi.fn(),
      setTime: vi.fn(),
      setTimezone: vi.fn(),
      commit: vi.fn(),
    });

    render(
      <RecurringSchedulePicker
        value={{ kind: 'daily', time: '09:00', timezone: 'UTC' }}
        onChange={vi.fn()}
        useRecurringSchedulePicker={customHook as any}
      />,
    );

    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('Pattern 3 — State 3: Weekly state with weekday grid via hook override', () => {
    const customHook = () => ({
      containerRef: { current: null },
      open: true,
      toggleOpen: vi.fn(),
      state: { kind: 'weekly' as const, minute: 0, weekday: 1, time: '09:00', timezone: 'UTC' },
      timezones: ['UTC'],
      setKind: vi.fn(),
      setWeekday: vi.fn(),
      setMinute: vi.fn(),
      setTime: vi.fn(),
      setTimezone: vi.fn(),
      commit: vi.fn(),
    });

    render(
      <RecurringSchedulePicker
        value={{ kind: 'weekly', weekday: 1, time: '09:00', timezone: 'UTC' }}
        onChange={vi.fn()}
        useRecurringSchedulePicker={customHook as any}
      />,
    );

    expect(screen.getByRole('button', { name: 'Mon' })).toBeInTheDocument();
  });

  it('Pattern 4 — State 4: Dynamic schedule value transition walkthrough using React useState inside test harness', () => {
    function DynamicScheduleHarness() {
      const [schedule, setSchedule] = useState<ScheduleValue>({ kind: 'hourly', minute: 0 });
      return <RecurringSchedulePicker value={schedule} onChange={setSchedule} />;
    }

    render(<DynamicScheduleHarness />);

    expect(screen.getByRole('button', { name: /Hourly at/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Hourly at/ }));
    expect(screen.getByRole('tablist')).toBeInTheDocument();
  });

  it('renders the translator supplied through useTHook', async () => {
    const value: ScheduleValue = { kind: 'daily', time: '09:00', timezone: 'UTC' };
    render(<RecurringSchedulePicker value={value} onChange={vi.fn()} useTHook={useQuotingT} />);
    await userEvent.click(screen.getAllByRole('button')[0]!);
    expect(screen.getByRole('button', { name: '«Done»' })).toBeInTheDocument();
  });
});

describe('RecurringSchedulePicker all six kinds', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T00:00:00Z'));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const openPicker = async (value: ScheduleValue = { kind: 'daily', time: '09:00', timezone: 'UTC' }, timezones = ['UTC', 'Asia/Tokyo']) => {
    const onChange = vi.fn();
    render(<RecurringSchedulePicker value={value} onChange={onChange} timezones={timezones} allowOnceAndCron />);
    await userEvent.click(screen.getAllByRole('button')[0]!);
    return onChange;
  };

  it('renders six kind tabs', async () => {
    await openPicker();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Hourly', 'Daily', 'Weekdays', 'Weekly', 'Once', 'Cron']);
  });

  it('edits and emits an hourly schedule', async () => {
    const onChange = await openPicker();
    await userEvent.click(screen.getByRole('tab', { name: 'Hourly' }));
    const minute = screen.getByLabelText('Minute of every hour');
    await userEvent.clear(minute);
    await userEvent.type(minute, '42');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'hourly', minute: 42 });
  });

  it('edits and emits a daily schedule', async () => {
    const onChange = await openPicker();
    const time = screen.getByLabelText('Time');
    await userEvent.clear(time);
    await userEvent.type(time, '13:00');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'daily', time: '13:00', timezone: 'UTC' });
  });

  it('edits and emits a weekdays schedule', async () => {
    const onChange = await openPicker();
    await userEvent.click(screen.getByRole('tab', { name: 'Weekdays' }));
    const time = screen.getByLabelText('Time');
    await userEvent.clear(time);
    await userEvent.type(time, '08:15');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'weekdays', time: '08:15', timezone: 'UTC' });
  });

  it('edits and emits a weekly schedule', async () => {
    const onChange = await openPicker();
    await userEvent.click(screen.getByRole('tab', { name: 'Weekly' }));
    await userEvent.click(screen.getByRole('button', { name: 'Wed' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'weekly', weekday: 3, time: '09:00', timezone: 'UTC' });
  });

  it('edits and emits a once schedule in the picker timezone', async () => {
    const onChange = await openPicker();
    await userEvent.click(screen.getByRole('tab', { name: 'Once' }));
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-08-01' } });
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'once', at: Date.parse('2026-08-01T09:00:00Z'), timezone: 'UTC' });
  });

  it('edits and emits a cron schedule', async () => {
    const onChange = await openPicker();
    await userEvent.click(screen.getByRole('tab', { name: 'Cron' }));
    await userEvent.type(screen.getByLabelText('Cron expression'), '30 9 * * MON-FRI');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith({ kind: 'cron', expression: '30 9 * * MON-FRI', timezone: 'UTC' });
  });

  it('round-trips a once value unchanged', async () => {
    const value: ScheduleValue = { kind: 'once', at: Date.parse('2026-01-15T14:30:45.123Z'), timezone: 'Europe/Paris' };
    const onChange = await openPicker(value);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith(value);
  });

  it('round-trips a cron value unchanged', async () => {
    const value: ScheduleValue = { kind: 'cron', expression: '30 9 * * MON-FRI', timezone: 'Europe/Paris' };
    const onChange = await openPicker(value);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith(value);
  });

  it('shows an invalid cron error, emits nothing, and keeps the popover open', async () => {
    const onChange = await openPicker({ kind: 'cron', expression: '0 9 * * *', timezone: 'UTC' });
    const input = screen.getByLabelText('Cron expression');
    await userEvent.clear(input);
    await userEvent.type(input, 'every morning');
    expect(screen.getByRole('alert').textContent).toContain('CRON_INVALID');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('tablist')).toBeInTheDocument();
  });
  const done = () => fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  const setDate = (value: string) => fireEvent.change(screen.getByLabelText('Date'), { target: { value } });
  const setTime = (value: string) => fireEvent.change(screen.getByLabelText('Time'), { target: { value } });

  it.each([
    { kind: 'once', at: Date.parse('2026-08-01T09:00:45Z') },
    { kind: 'cron', expression: '0 9 * * *' },
  ] as const)('opens $kind with an unknown timezone and commits after correction', async (value) => {
    const onChange = await openPicker({ ...value, timezone: 'Mars/Base' });
    expect(screen.getByLabelText('Timezone')).toHaveValue('Mars/Base');
    expect(screen.getByRole('alert')).toHaveTextContent('ROUTINE_TIMEZONE_INVALID: Invalid timezone: Mars/Base');
    done();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Timezone'), { target: { value: 'UTC' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    done();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...value, timezone: 'UTC' });
  });

  it('opens an invalid stored instant and commits a replacement date', async () => {
    const onChange = await openPicker({ kind: 'once', at: Number.NaN, timezone: 'UTC' });
    expect(screen.getByRole('alert')).toHaveTextContent('ROUTINE_ONCE_INVALID: once.at must be a positive integer');
    done();
    expect(onChange).not.toHaveBeenCalled();
    setDate('2026-08-01');
    done();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ kind: 'once', at: Date.parse('2026-08-01T09:00Z'), timezone: 'UTC' });
  });

  it('shows the coded refusal when a once schedule expires while open', async () => {
    const at = Date.parse('2026-01-01T09:00Z');
    const onChange = await openPicker({ kind: 'once', at, timezone: 'UTC' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    vi.mocked(Date.now).mockReturnValue(at);
    done();
    expect(screen.getByRole('alert')).toHaveTextContent('ROUTINE_SCHEDULE_IN_PAST:');
    expect(onChange).not.toHaveBeenCalled();
    setTime('10:00');
    done();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ kind: 'once', at: at + 3_600_000, timezone: 'UTC' });
  });

  it('keeps an incomplete once draft across tabs and preserves the daily draft', async () => {
    const onChange = await openPicker({ kind: 'daily', time: '13:45', timezone: 'UTC' });
    const select = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));
    select('Once');
    setDate('2026-08-01');
    setTime('');
    expect(screen.getByLabelText('Time')).toHaveValue('');
    expect(screen.getByRole('alert')).toHaveTextContent('ROUTINE_ONCE_INCOMPLETE:');
    done();
    expect(onChange).not.toHaveBeenCalled();
    select('Daily');
    expect(screen.getByLabelText('Time')).toHaveValue('13:45');
    select('Once');
    expect(screen.getByLabelText('Date')).toHaveValue('2026-08-01');
    expect(screen.getByLabelText('Time')).toHaveValue('');
    select('Daily');
    done();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ kind: 'daily', time: '13:45', timezone: 'UTC' });
  });

  it.each([
    ['2026-03-08', '02:30', '2026-03-08T10:00Z'],
    ['2026-11-01', '01:30', '2026-11-01T08:30Z'],
  ])('keeps the requested wall time through the DST transition on %s', async (date, time, expected) => {
    const timezone = 'America/Los_Angeles';
    const onChange = await openPicker({ kind: 'daily', time: '09:00', timezone }, [timezone]);
    fireEvent.click(screen.getByRole('tab', { name: 'Once' }));
    setDate(date);
    setTime(time);
    expect(screen.getByLabelText('Time')).toHaveValue(time);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    done();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ kind: 'once', at: Date.parse(expected), timezone });
  });

  it('limits the cron field and commits the canonical expression', async () => {
    const onChange = await openPicker({ kind: 'cron', timezone: 'UTC', expression: '0 9 * * *' });
    const input = screen.getByLabelText('Cron expression');
    expect(input).toHaveAttribute('maxlength', '1024');
    fireEvent.change(input, { target: { value: '0 9 * * *'.padEnd(1025) } });
    expect(screen.getByRole('alert')).toHaveTextContent('CRON_INVALID: a raw cron expression must be at most 1024 characters');
    expect((input as HTMLInputElement).value).toHaveLength(1024);
    done();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '  0 9 * * *  ' } });
    done();
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ kind: 'cron', timezone: 'UTC', expression: '0 9 * * *' });
  });

});
