import { MAX_RAW_CRON_EXPRESSION_LENGTH } from '@jini-ai/core/routine-schedule';
import { useT } from '../../../i18n/index.js';
import { tzCityLabel } from '../../../../utils/timezone.js';
import { cronPreview, formatCronRunTime } from '../../cron.js';
import { checkedOnceSchedule, onceEditorTimezone, onceInstantFromWall, onceWallFromState, scheduleInputError } from '../../rules.js';
import type { OnceWallDraft, ScheduleEditorState } from '../../types.js';

export interface ScheduleFieldsProps {
  state: ScheduleEditorState;
  timezones: string[];
  onMinuteChange: (minute: number) => void;
  onTimeChange: (time: string) => void;
  onTimezoneChange: (timezone: string) => void;
  /** Required to edit a `once` schedule; a host that never offers that kind can omit it. */
  onOnceAtChange?: ((at: number | null) => void) | undefined;
  onOnceWallChange?: ((wall: OnceWallDraft) => void) | undefined;
  commitError?: string | undefined;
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
  state, timezones, onMinuteChange, onTimeChange, onTimezoneChange, onOnceAtChange, onOnceWallChange, onCronExpressionChange, commitError, useTHook = useT,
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

  if (state.kind === 'once') return <OnceFields state={state} timezones={timezones} onOnceAtChange={onOnceAtChange} onOnceWallChange={onOnceWallChange} commitError={commitError} onTimeChange={onTimeChange} onTimezoneChange={onTimezoneChange} t={t} />;

  if (state.kind === 'cron') return <CronFields state={state} timezones={timezones} onCronExpressionChange={onCronExpressionChange} commitError={commitError} onTimezoneChange={onTimezoneChange} t={t} />;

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
        {/* Retain the current selection even if the host no longer offers it. */}
        {timezones.includes(timezone) ? null : <option value={timezone}>{timezone || t('Unknown timezone')}</option>}
        {timezones.map((tz) => (
          <option key={tz} value={tz}>
            {tzCityLabel({ timezone: tz })}
          </option>
        ))}
      </select>
    </label>
  );
}

function onceFieldError(state: ScheduleEditorState): string | null {
  try {
    checkedOnceSchedule(state, new Date(Date.now()));
    return null;
  } catch (error) {
    return scheduleInputError(error);
  }
}

/** The once inputs retain wall-clock text independently of the resolved instant. */
function OnceFields({ state, timezones, onOnceAtChange, onOnceWallChange, commitError, onTimeChange, onTimezoneChange, t }: {
  state: ScheduleEditorState; timezones: string[]; onOnceAtChange: ScheduleFieldsProps['onOnceAtChange'];
  onOnceWallChange: ScheduleFieldsProps['onOnceWallChange']; commitError: ScheduleFieldsProps['commitError'];
  onTimeChange: (time: string) => void; onTimezoneChange: (timezone: string) => void; t: ReturnType<typeof useT>;
}) {
  const timezone = onceEditorTimezone(state);
  const { date, time } = onceWallFromState(state);
  const error = commitError ?? onceFieldError(state);
  const change = (wall: OnceWallDraft) => {
    // Standalone fields still support the instant callback used by existing hosts.
    if (onOnceWallChange) onOnceWallChange(wall);
    else onOnceAtChange?.(onceInstantFromWall(wall, timezone));
  };
  const changeTime = (nextTime: string) => {
    // Only hosts using the legacy instant callback receive the shared time callback.
    if (!onOnceWallChange) onTimeChange(nextTime);
    change({ date, time: nextTime });
  };
  const changeTimezone = (nextTimezone: string) => {
    // The wall-draft controller resolves timezone edits itself.
    if (!onOnceWallChange && date) onOnceAtChange?.(onceInstantFromWall({ date, time }, nextTimezone));
    onTimezoneChange(nextTimezone);
  };
  return (
    <>
      <div className="jini-schedule-picker__row">
        <label className="jini-schedule-picker__field">
          <span>{t('Date')}</span>
          <input type="date" value={date} onChange={(e) => change({ date: e.target.value, time })} />
        </label>
        <label className="jini-schedule-picker__field">
          <span>{t('Time')}</span>
          <input type="time" value={time} onChange={(e) => changeTime(e.target.value)} />
        </label>
        <TimezoneField timezone={timezone} timezones={timezones} onTimezoneChange={changeTimezone} t={t} />
      </div>
      {error === null ? null : <p role="alert" className="jini-schedule-picker__error">{error}</p>}
    </>
  );
}

/** The `cron` row: the expression, its timezone, and either the parse error or the next three runs in plain words. */
function CronFields({ state, timezones, onCronExpressionChange, onTimezoneChange, commitError, t }: {
  state: ScheduleEditorState; timezones: string[]; commitError: ScheduleFieldsProps['commitError']; onCronExpressionChange: ((expression: string) => void) | undefined;
  onTimezoneChange: (timezone: string) => void; t: ReturnType<typeof useT>;
}) {
  const expression = state.cronExpression ?? '';
  const empty = expression.length <= MAX_RAW_CRON_EXPRESSION_LENGTH && expression.trim() === '';
  const { error: previewError, runs } = empty ? { error: null, runs: [] } : cronPreview({ expression, timezone: state.timezone, now: new Date(), count: 3 });
  const error = commitError ?? previewError;
  return (
    <>
      <div className="jini-schedule-picker__row">
        <label className="jini-schedule-picker__field">
          <span>{t('Cron expression')}</span>
          <input
            type="text"
            value={expression.slice(0, MAX_RAW_CRON_EXPRESSION_LENGTH)}
            maxLength={MAX_RAW_CRON_EXPRESSION_LENGTH}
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
