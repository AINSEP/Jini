import { useT } from '../../../i18n/index.js';
import { Icon } from '../../../../react/components/Icon.js';
import { PillButton } from '../../../../react/components/PillButton.js';
import { DEFAULT_SCHEDULE_KINDS, DEFAULT_WEEKDAYS } from '../../constants.js';
import { showsWeekdayGrid } from '../../rules.js';
import {
  useRecurringSchedulePicker,
  type UseRecurringSchedulePickerParams,
  type UseRecurringSchedulePickerResult,
} from '../hooks/useRecurringSchedulePicker.js';
import { ScheduleFields } from './ScheduleFields.js';
import { ScheduleKindTabs } from './ScheduleKindTabs.js';
import { ScheduleSummary, translatedScheduleSummaryLabel } from './ScheduleSummary.js';
import { WeekdayGrid } from './WeekdayGrid.js';
import type { ScheduleKindOption, ScheduleValue, WeekdayOption } from '../../types.js';

/** What the component needs from a hook. It never calls `close`, and offers no `once` or `cron` tab
 *  to a hook without that kind's setter, so a host's own hook may leave all three out. */
type OptionalHookMember = 'close' | 'setOnceAt' | 'setCronExpression';
type PickerController = Omit<UseRecurringSchedulePickerResult, OptionalHookMember>
  & Partial<Pick<UseRecurringSchedulePickerResult, OptionalHookMember>>;

export interface RecurringSchedulePickerProps {
  value: ScheduleValue;
  onChange: (next: ScheduleValue) => void;
  /** Override the default Hourly/Daily/Weekdays/Weekly tab set. */
  kinds?: ScheduleKindOption[];
  /** Offer Once and Cron alongside the default recurring choices. */
  allowOnceAndCron?: boolean;
  /** Override the default Sunday-first weekday grid. */
  weekdays?: WeekdayOption[];
  /** Override the timezone `<select>` options. Defaults to every timezone
   *  the runtime knows about. */
  timezones?: string[];
  disabled?: boolean;
  /** Custom hook override for dependency injection / testing. */
  useRecurringSchedulePicker?: (params: UseRecurringSchedulePickerParams) => PickerController;
  useTHook?: typeof useT;
}

/**
 * A self-contained recurring-schedule picker: a labeled trigger pill showing
 * the current schedule's summary, expanding into a popover with kind tabs, a
 * weekday grid (weekly only), time/timezone (or hourly minute) fields, a date
 * and time pair for `once`, and an expression with a next-runs preview for
 * `cron`, with a "Done" action that commits the edit (or refuses an invalid
 * once/cron input, leaving the last valid value in place).
 *
 * Origin: `SchedulePopover` from the vendored schedule/mention god-component
 * (recon r6 §1.19) — a generic schedule builder. Its product-specific
 * `RoutineSchedule` type is now the neutral contract `ScheduleValue` aliases
 * (see `types.ts`). The form-building/REST-submission wiring the original
 * component sat inside stays behind in the host (per r6 §1.19's own
 * "OD-specific" list).
 */
export function RecurringSchedulePicker({
  value,
  onChange,
  kinds,
  allowOnceAndCron = false,
  weekdays = DEFAULT_WEEKDAYS,
  timezones,
  disabled = false,
  useRecurringSchedulePicker: useRecurringSchedulePickerHook = useRecurringSchedulePicker,
  useTHook = useT,
}: RecurringSchedulePickerProps) {
  const t = useTHook();
  const picker = useRecurringSchedulePickerHook({ value, onChange, timezones });
  const offered = offeredScheduleKinds({ kinds, allowOnceAndCron, current: value.kind, picker });

  return (
    <div ref={picker.containerRef} className="jini-schedule-picker">
      <PillButton
        icon={<Icon name="history" size={12} />}
        trailingIcon={<Icon name="chevron-down" size={11} />}
        active={picker.open}
        label={<ScheduleSummary schedule={value} weekdays={weekdays} />}
        aria-label={translatedScheduleSummaryLabel(t, value, weekdays)}
        onClick={picker.toggleOpen}
        disabled={disabled}
      >
        {picker.open ? <RecurringScheduleFields picker={picker} kinds={offered} weekdays={weekdays} t={t} /> : null}
      </PillButton>
    </div>
  );
}

type SpecialScheduleEditors = Pick<PickerController, 'setOnceAt' | 'setCronExpression'>;

/** A hook without a kind's setter cannot edit it, so a tab for that kind would do nothing. */
function lacksEditor(editors: SpecialScheduleEditors, kind: ScheduleValue['kind']): boolean {
  if (kind === 'once') return !editors.setOnceAt;
  return kind === 'cron' && !editors.setCronExpression;
}

function offeredScheduleKinds({ kinds, allowOnceAndCron, current, picker }: {
  kinds: ScheduleKindOption[] | undefined; allowOnceAndCron: boolean; current: ScheduleValue['kind'];
  picker: PickerController;
}): ScheduleKindOption[] {
  const configured = kinds ?? (allowOnceAndCron ? DEFAULT_SCHEDULE_KINDS
    : DEFAULT_SCHEDULE_KINDS.filter(({ kind }) => kind !== 'once' && kind !== 'cron'));
  const offered = configured.filter(({ kind }) => !lacksEditor(picker, kind));
  // Existing special schedules must still have their own selected tab and editor.
  if (current !== 'once' && current !== 'cron') return offered;
  if (offered.some(({ kind }) => kind === current)) return offered;
  // A hook that cannot edit the kind, and drafts another one, gets no dead tab; the summary still names it.
  if (lacksEditor(picker, current) && picker.state.kind !== current) return offered;
  const currentOption = DEFAULT_SCHEDULE_KINDS.find(({ kind }) => kind === current);
  return currentOption ? [...offered, currentOption] : offered;
}

/** The configured field set commits through the same picker controller as the trigger. */
function RecurringScheduleFields({ picker, kinds, weekdays, t }: {
  picker: PickerController; kinds: ScheduleKindOption[];
  weekdays: WeekdayOption[]; t: ReturnType<typeof useT>;
}) {
  return (
    <div className="jini-schedule-picker__popover">
      <ScheduleKindTabs kinds={kinds} active={picker.state.kind} onChange={picker.setKind} />

      {showsWeekdayGrid({ kind: picker.state.kind }) ? (
        <WeekdayGrid weekdays={weekdays} active={picker.state.weekday} onChange={picker.setWeekday} />
      ) : null}

      <ScheduleFields
        state={picker.state}
        timezones={picker.timezones}
        onMinuteChange={picker.setMinute}
        onTimeChange={picker.setTime}
        onTimezoneChange={picker.setTimezone}
        onOnceAtChange={picker.setOnceAt}
        onOnceWallChange={picker.setOnceWall}
        commitError={picker.commitError}
        onCronExpressionChange={picker.setCronExpression}
      />

      <div className="jini-schedule-picker__done">
        <button type="button" className="jini-schedule-picker__done-btn" onClick={picker.commit}>
          {t('Done')}
        </button>
      </div>
    </div>
  );
}
