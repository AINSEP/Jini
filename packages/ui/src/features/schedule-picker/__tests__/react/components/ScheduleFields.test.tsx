import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ScheduleFields } from '../../../react/components/ScheduleFields.js';
import { I18nProvider, type useT } from '../../../../i18n/index.js';
import type { ScheduleEditorState } from '../../../types.js';

const timezones = ['UTC', 'Asia/Tokyo', 'America/Los_Angeles'];

function hourlyState(overrides: Partial<ScheduleEditorState> = {}): ScheduleEditorState {
  return { kind: 'hourly', minute: 5, time: '09:00', weekday: 1, timezone: 'UTC', ...overrides };
}

/** A translator that is visibly not the key, so the assertion proves the injected hook ran. */
const useQuotingT: typeof useT = () => (key) => `«${key}»`;

describe('ScheduleFields', () => {
  it('renders the minute field for hourly and calls onMinuteChange', async () => {
    const onMinuteChange = vi.fn();
    render(
      <ScheduleFields
        state={hourlyState()}
        timezones={timezones}
        onMinuteChange={onMinuteChange}
        onTimeChange={vi.fn()}
        onTimezoneChange={vi.fn()}
      />,
    );
    const input = screen.getByLabelText('Minute of every hour') as HTMLInputElement;
    expect(input.value).toBe('5');
    await userEvent.clear(input);
    await userEvent.type(input, '42');
    expect(onMinuteChange).toHaveBeenCalled();
  });

  it.each(['daily', 'weekdays', 'weekly'] as const)('renders time+timezone fields for %s and calls the change handlers', async (kind) => {
    const onTimeChange = vi.fn();
    const onTimezoneChange = vi.fn();
    render(
      <ScheduleFields
        state={hourlyState({ kind, time: '09:00', timezone: 'UTC' })}
        timezones={timezones}
        onMinuteChange={vi.fn()}
        onTimeChange={onTimeChange}
        onTimezoneChange={onTimezoneChange}
      />,
    );
    expect(screen.queryByLabelText('Minute of every hour')).not.toBeInTheDocument();

    const timeInput = screen.getByLabelText('Time') as HTMLInputElement;
    expect(timeInput.value).toBe('09:00');
    await userEvent.clear(timeInput);
    await userEvent.type(timeInput, '11:30');
    expect(onTimeChange).toHaveBeenCalled();

    const tzSelect = screen.getByLabelText('Timezone');
    await userEvent.selectOptions(tzSelect, 'Asia/Tokyo');
    expect(onTimezoneChange).toHaveBeenCalledWith('Asia/Tokyo');
  });

  it('renders a timezone option per entry, city-labeled', () => {
    render(
      <ScheduleFields
        state={hourlyState({ kind: 'weekly' })}
        timezones={timezones}
        onMinuteChange={vi.fn()}
        onTimeChange={vi.fn()}
        onTimezoneChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('option', { name: 'Los Angeles' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Tokyo' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'UTC' })).toBeInTheDocument();
  });

  it('renders translated field labels under an I18nProvider', () => {
    render(
      <I18nProvider dictionaries={{ fr: { Time: 'Heure', Timezone: 'Fuseau horaire' } }} initialLocale="fr">
        <ScheduleFields
          state={hourlyState({ kind: 'weekdays' })}
          timezones={timezones}
          onMinuteChange={vi.fn()}
          onTimeChange={vi.fn()}
          onTimezoneChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Heure')).toBeInTheDocument();
    expect(screen.getByText('Fuseau horaire')).toBeInTheDocument();
  });

  it('renders the translator supplied through useTHook', () => {
    render(
      <ScheduleFields state={hourlyState({ kind: 'weekdays' })} timezones={timezones} onMinuteChange={vi.fn()} onTimeChange={vi.fn()} onTimezoneChange={vi.fn()} useTHook={useQuotingT} />,
    );
    expect(screen.getByText('«Time»')).toBeInTheDocument();
    expect(screen.getByText('«Timezone»')).toBeInTheDocument();
  });
});

describe('ScheduleFields once mode', () => {
  it('renders date, time and timezone, and parses a date edit in that timezone', () => {
    const onOnceAtChange = vi.fn();
    render(
      <ScheduleFields
        state={hourlyState({ kind: 'once', timezone: 'UTC' })}
        timezones={timezones}
        onMinuteChange={vi.fn()}
        onTimeChange={vi.fn()}
        onTimezoneChange={vi.fn()}
        onOnceAtChange={onOnceAtChange}
      />,
    );
    expect(screen.getByLabelText('Timezone')).toBeInTheDocument();
    const date = screen.getByLabelText('Date') as HTMLInputElement;
    const time = screen.getByLabelText('Time') as HTMLInputElement;
    expect(date.value).toBe('');
    expect(time.value).toBe('09:00');

    fireEvent.change(date, { target: { value: '2026-08-01' } });
    expect(onOnceAtChange).toHaveBeenCalledWith(Date.parse('2026-08-01T09:00:00Z'));
  });

  it('parses a time edit in the timezone and reports it to the time setter', () => {
    const onOnceAtChange = vi.fn();
    const onTimeChange = vi.fn();
    render(
      <ScheduleFields
        state={hourlyState({ kind: 'once', timezone: 'Asia/Tokyo', onceAt: Date.parse('2026-08-01T00:30:00Z') })}
        timezones={timezones}
        onMinuteChange={vi.fn()}
        onTimeChange={onTimeChange}
        onTimezoneChange={vi.fn()}
        onOnceAtChange={onOnceAtChange}
      />,
    );
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '17:45' } });
    expect(onTimeChange).toHaveBeenCalledWith('17:45');
    expect(onOnceAtChange).toHaveBeenCalledWith(Date.parse('2026-08-01T08:45:00Z'));
  });

  it('reports a cleared date as null', () => {
    const onOnceAtChange = vi.fn();
    render(
      <ScheduleFields
        state={hourlyState({ kind: 'once', timezone: 'UTC', onceAt: Date.parse('2026-08-01T10:30:00Z') })}
        timezones={timezones}
        onMinuteChange={vi.fn()}
        onTimeChange={vi.fn()}
        onTimezoneChange={vi.fn()}
        onOnceAtChange={onOnceAtChange}
      />,
    );
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '' } });
    expect(onOnceAtChange).toHaveBeenLastCalledWith(null);
  });

  it('shows an existing once instant as wall time in its timezone', () => {
    render(
      <ScheduleFields
        state={hourlyState({ kind: 'once', timezone: 'America/New_York', onceAt: Date.parse('2026-08-01T14:30:00Z') })}
        timezones={timezones}
        onMinuteChange={vi.fn()}
        onTimeChange={vi.fn()}
        onTimezoneChange={vi.fn()}
      />,
    );
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2026-08-01');
    expect((screen.getByLabelText('Time') as HTMLInputElement).value).toBe('10:30');
  });

  it('keeps the wall time when the timezone changes', () => {
    const onOnceAtChange = vi.fn();
    const onTimezoneChange = vi.fn();
    render(
      <ScheduleFields
        state={hourlyState({ kind: 'once', timezone: 'UTC', onceAt: Date.parse('2026-08-01T10:30:00Z') })}
        timezones={timezones}
        onMinuteChange={vi.fn()}
        onTimeChange={vi.fn()}
        onTimezoneChange={onTimezoneChange}
        onOnceAtChange={onOnceAtChange}
      />,
    );
    fireEvent.change(screen.getByLabelText('Timezone'), { target: { value: 'Asia/Tokyo' } });
    expect(onOnceAtChange).toHaveBeenCalledWith(Date.parse('2026-08-01T01:30:00Z'));
    expect(onTimezoneChange).toHaveBeenCalledWith('Asia/Tokyo');
  });

  it('leaves edits inert when the host did not wire onOnceAtChange', () => {
    render(
      <ScheduleFields
        state={hourlyState({ kind: 'once', timezone: 'UTC' })}
        timezones={timezones}
        onMinuteChange={vi.fn()}
        onTimeChange={vi.fn()}
        onTimezoneChange={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-08-01' } });
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('');
  });
});

describe('ScheduleFields cron mode', () => {
  const cronFields = (cronExpression: string, timezone = 'UTC', onCronExpressionChange = vi.fn()) => (
    <ScheduleFields
      state={hourlyState({ kind: 'cron', cronExpression, timezone })}
      timezones={timezones}
      onMinuteChange={vi.fn()}
      onTimeChange={vi.fn()}
      onTimezoneChange={vi.fn()}
      onCronExpressionChange={onCronExpressionChange}
    />
  );

  it('shows a hint while the expression is empty, and still offers the timezone', () => {
    render(cronFields(''));
    expect(screen.getByText('Enter a cron expression')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Timezone')).toBeInTheDocument();
  });

  it('shows the parse error for an invalid expression and no preview', () => {
    render(cronFields('61 * * * *'));
    expect(screen.getByRole('alert').textContent).toContain('CRON_INVALID: cron field "minute"');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('shows an unknown-timezone error for an otherwise valid expression', () => {
    render(cronFields('0 9 * * *', 'Mars/Base'));
    expect(screen.getByRole('alert').textContent).toBe('ROUTINE_TIMEZONE_INVALID: Invalid timezone: Mars/Base');
  });

  it('previews the next three runs for a valid expression and reports edits', async () => {
    const onCronExpressionChange = vi.fn();
    render(cronFields('*/15 * * * *', 'UTC', onCronExpressionChange));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Next runs')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);

    await userEvent.type(screen.getByLabelText('Cron expression'), 'x');
    expect(onCronExpressionChange).toHaveBeenCalled();
  });
});
