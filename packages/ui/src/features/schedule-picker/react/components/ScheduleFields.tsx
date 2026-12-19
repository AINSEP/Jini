import { useT } from '../../../i18n/index.js';
import { dateTimeLocalToInstant, dateTimeLocalValue, tzCityLabel } from '../../../../utils/timezone.js';
import { cronPreview, formatCronRunTime } from '../../cron.js';
import type { ScheduleEditorState } from '../../types.js';

export interface ScheduleFieldsProps {
  state: ScheduleEditorState;
  timezones: string[];
  onMinuteChange: (minute: number) => void;
  onTimeChange: (time: string) => void;
  onTimezoneChange: (timezone: string) => void;
  /** Required to edit a `once` schedule; a host that never offers that kind can omit it. */
  onOnceAtChange?: ((at: number | null) => void) | undefined;
  /** Required to edit a `cron` schedule; a host that never offers that kind can omit it. */
  onCronExpressionChange?: ((expression: string) => void) | undefined;
  useTHook?: typeof useT;
}

/**
 * The kind-dependent input rows: an "hour minute" number field for
 * `'hourly'`, a date-time + timezone pair for `'once'`, an expression +
 * timezone pair (with its error or next-runs preview) for `'cron'`, and a
 * time + timezone pair for every other kind.
 */
export function ScheduleFields({
  state, timezones, onMinuteChange, onTimeChange, onTimezoneChange, onOnceAtChange, onCronExpressionChange, useTHook = useT,
}: ScheduleFieldsProps) {
  const t = useTHook();

  if (state.kind === 'hourly') {
    return (
      <label className="jini-schedule-picker__field">
        <span>{t('Minute of every hour')}</span>
        <input
          type="number"
          min={0}
          max={59}
          step={1}
          value={state.minute}
          onChange={(e) => onMinuteChange(Number(e.target.value))}
        />
      </label>
    );
  }

  if (state.kind === 'once') return <OnceFields state={state} timezones={timezones} onOnceAtChange={onOnceAtChange} onTimeChange={onTimeChange} onTimezoneChange={onTimezoneChange} t={t} />;

  if (state.kind === 'cron') return <CronFields state={state} timezones={timezones} onCronExpressionChange={onCronExpressionChange} onTimezoneChange={onTimezoneChange} t={t} />;

  return (
    <div className="jini-schedule-picker__row">
      <label className="jini-schedule-picker__field">
        <span>{t('Time')}</span>
        <input type="time" value={state.time} onChange={(e) => onTimeChange(e.target.value)} />
      </label>
      <TimezoneField timezone={state.timezone} timezones={timezones} onTimezoneChange={onTimezoneChange} t={t} />
    </div>
  );
}

function TimezoneField({ timezone, timezones, onTimezoneChange, t }: {
  timezone: string; timezones: string[]; onTimezoneChange: (timezone: string) => void; t: ReturnType<typeof useT>;
}) {
  return (
    <label className="jini-schedule-picker__field">
      <span>{t('Timezone')}</span>
      <select value={timezone} onChange={(e) => onTimezoneChange(e.target.value)}>
        {timezones.map((tz) => (
          <option key={tz} value={tz}>
            {tzCityLabel({ timezone: tz })}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The `once` row: a date and a time input, both read as wall time in the
 * chosen timezone, plus that timezone. The instant stays the source of truth,
 * so an untouched value round-trips exactly even below minute precision.
 */
function OnceFields({ state, timezones, onOnceAtChange, onTimeChange, onTimezoneChange, t }: {
  state: ScheduleEditorState; timezones: string[]; onOnceAtChange: ((at: number | null) => void) | undefined;
  onTimeChange: (time: string) => void; onTimezoneChange: (timezone: string) => void; t: ReturnType<typeof useT>;
}) {
  const at = state.onceAt ?? null;
  const local = at === null ? '' : dateTimeLocalValue({ timezone: state.timezone, at });
  const date = local.slice(0, 10);
  const time = at === null ? state.time : local.slice(11, 16);
  const change = ({ nextDate, nextTime }: { nextDate: string; nextTime: string }) => {
    if (nextDate === '') {
      onOnceAtChange?.(null);
      return;
    }
    const next = dateTimeLocalToInstant({ timezone: state.timezone, value: `${nextDate}T${nextTime}` });
    if (next !== null) onOnceAtChange?.(next);
  };
  // Keep the wall time the person picked when they switch timezone, as the
  // other kinds do; only the instant behind it moves.
  const changeTimezone = (timezone: string) => {
    if (at !== null) {
      const next = dateTimeLocalToInstant({ timezone, value: `${date}T${time}` });
      if (next !== null) onOnceAtChange?.(next);
    }
    onTimezoneChange(timezone);
  };
  return (
    <div className="jini-schedule-picker__row">
      <label className="jini-schedule-picker__field">
        <span>{t('Date')}</span>
        <input type="date" value={date} onChange={(e) => change({ nextDate: e.target.value, nextTime: time })} />
      </label>
      <label className="jini-schedule-picker__field">
        <span>{t('Time')}</span>
        <input
          type="time"
          value={time}
          onChange={(e) => {
            onTimeChange(e.target.value);
            change({ nextDate: date, nextTime: e.target.value });
          }}
        />
      </label>
      <TimezoneField timezone={state.timezone} timezones={timezones} onTimezoneChange={changeTimezone} t={t} />
    </div>
  );
}

/** The `cron` row: the expression, its timezone, and either the parse error or the next three runs in plain words. */
function CronFields({ state, timezones, onCronExpressionChange, onTimezoneChange, t }: {
  state: ScheduleEditorState; timezones: string[]; onCronExpressionChange: ((expression: string) => void) | undefined;
  onTimezoneChange: (timezone: string) => void; t: ReturnType<typeof useT>;
}) {
  const expression = state.cronExpression ?? '';
  const empty = expression.trim() === '';
  const { error, runs } = empty ? { error: null, runs: [] } : cronPreview({ expression, timezone: state.timezone, now: new Date(), count: 3 });
  return (
    <>
      <div className="jini-schedule-picker__row">
        <label className="jini-schedule-picker__field">
          <span>{t('Cron expression')}</span>
          <input
            type="text"
            value={expression}
            placeholder="0 9 * * MON-FRI"
            spellCheck={false}
            onChange={(e) => onCronExpressionChange?.(e.target.value)}
          />
        </label>
        <TimezoneField timezone={state.timezone} timezones={timezones} onTimezoneChange={onTimezoneChange} t={t} />
      </div>
      {empty ? <p className="jini-schedule-picker__hint">{t('Enter a cron expression')}</p> : null}
      {error !== null ? <p role="alert" className="jini-schedule-picker__error">{error}</p> : null}
      {runs.length > 0 ? (
        <div className="jini-schedule-picker__preview">
          <span>{t('Next runs')}</span>
          <ul>
            {runs.map((run) => (
              <li key={run.getTime()}>{formatCronRunTime({ at: run, timezone: state.timezone })}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}
