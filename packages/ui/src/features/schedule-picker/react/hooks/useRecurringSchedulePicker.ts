import { isValidTimezone } from '@jini-ai/core/routine-schedule';
import { useMemo, useRef, useState } from 'react';
import type { RefObject, Dispatch, SetStateAction } from 'react';
import { useDismissOnOutsideOrEscape } from '../../../../browser/index.js';
import { detectLocalTimezone, listSupportedTimezones } from '../../../../utils/timezone.js';
import {
  boundedCronDraft,
  checkedScheduleValue,
  clampMinute,
  defaultScheduleEditorState,
  onceEditorTimezone,
  onceInstantFromWall,
  onceWallFromState,
  scheduleEditorStateFromValue,
  scheduleInputError,
} from '../../rules.js';
import type { OnceWallDraft, ScheduleEditorState, ScheduleValue } from '../../types.js';

export interface UseRecurringSchedulePickerParams {
  value: ScheduleValue;
  onChange: (next: ScheduleValue) => void;
  /** Timezone list for the timezone `<select>`. Defaults to every timezone
   *  the runtime knows about (via `listSupportedTimezones()`), deduplicated
   *  against the runtime's own detected timezone. */
  timezones?: string[] | undefined;
}

export interface UseRecurringSchedulePickerResult {
  open: boolean;
  toggleOpen: () => void;
  close: () => void;
  containerRef: RefObject<HTMLDivElement | null>;
  state: ScheduleEditorState;
  timezones: string[];
  setKind: (kind: ScheduleEditorState['kind']) => void;
  setMinute: (minute: number) => void;
  setTime: (time: string) => void;
  setWeekday: (weekday: ScheduleEditorState['weekday']) => void;
  setTimezone: (timezone: string) => void;
  /** Sets the `once` instant (epoch ms), or `null` when the date-time input is cleared. */
  setOnceAt: (at: number | null) => void;
  /** Updates the once wall-clock fields without changing the recurring time. */
  setOnceWall?: (wall: OnceWallDraft) => void;
  commitError?: string | undefined;
  /** Sets the raw `cron` expression draft, subject to the editor length bound. */
  setCronExpression: (expression: string) => void;
  /** Commits the current editor state as a `ScheduleValue` via `onChange`
   *  and closes the popover — bound to the popover's "Done" action. Does
   *  nothing when the active kind's input is invalid (empty `once`
   *  date-time, unparseable `cron` expression), so the last valid value
   *  stays committed. */
  commit: () => void;
}

/**
 * Owns the `RecurringSchedulePicker` popover's open/closed state and its
 * editor working-state (kind/minute/time/weekday/timezone), including
 * outside-click/Escape dismissal (via the shared `useDismissOnOutsideOrEscape`
 * hook). Deliberately i18n-free — this hook returns plain data, never
 * translated strings; the presentational layer wraps labels in `useT()`
 * itself (see this package's i18n policy: a hook that threads `t` through a
 * `useEffect`/`useCallback` dependency array risks an infinite render loop
 * when no `I18nProvider` is mounted).
 */
export function useRecurringSchedulePicker({
  value,
  onChange,
  timezones,
}: UseRecurringSchedulePickerParams, _optional: Record<string, never> = {}): UseRecurringSchedulePickerResult {
  const [open, setOpen] = useState(false);
  const [refusal, setRefusal] = useState<{ state: ScheduleEditorState; message: string }>();
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [state, setState] = useState<ScheduleEditorState>(() =>
    scheduleEditorStateFromValue({ value, base: defaultScheduleEditorState({ timezone: detectLocalTimezone() }) }),
  );

  const resolvedTimezones = useMemo(() => {
    if (timezones && timezones.length > 0) return timezones;
    const local = detectLocalTimezone();
    return Array.from(new Set([local, ...listSupportedTimezones()]));
  }, [timezones]);

  useDismissOnOutsideOrEscape({ onDismiss: () => setOpen(false) }, { enabled: open, containerRef });

  const toggleOpen = () => toggleScheduleEditor({ value, setState, setOpen });

  const close = () => setOpen(false);

  const commit = () => {
    let next: ScheduleValue;
    try {
      next = checkedScheduleValue(state, new Date(Date.now()));
    } catch (error) {
      setRefusal({ state, message: scheduleInputError(error) });
      return;
    }
    onChange(next);
    setOpen(false);
  };

  return {
    open,
    toggleOpen,
    close,
    containerRef,
    state,
    timezones: resolvedTimezones,
    setKind: (kind) => setState((current) => selectScheduleKind(current, kind)),
    setMinute: (minute) => setState((current) => ({ ...current, minute: clampMinute({ value: minute }) })),
    setTime: (time) => setState((current) => ({ ...current, time })),
    setWeekday: (weekday) => setState((current) => ({ ...current, weekday })),
    setTimezone: (timezone) => setState((current) => changeEditorTimezone(current, timezone)),
    setOnceAt: (onceAt) => setState(({ onceWall: _onceWall, ...current }) => ({ ...current, onceAt })),
    setOnceWall: (onceWall) => setState((current) => ({
      ...current, onceWall, onceAt: onceInstantFromWall(onceWall, onceEditorTimezone(current)),
    })),
    // A refusal belongs to the exact draft that was submitted.
    commitError: refusal?.state === state ? refusal.message : undefined,
    setCronExpression: (expression) => setState((current) => ({ ...current, cronExpression: boundedCronDraft(expression) })),
    commit,
  };
}

function selectScheduleKind(state: ScheduleEditorState, kind: ScheduleEditorState['kind']): ScheduleEditorState {
  // Remember the once zone when leaving the tab so later recurring edits cannot move its instant.
  if (state.kind === 'once') return { ...state, kind, onceTimezone: onceEditorTimezone(state) };
  return { ...state, kind };
}

function changeEditorTimezone(state: ScheduleEditorState, timezone: string): ScheduleEditorState {
  if (state.kind !== 'once') return { ...state, timezone };
  // An untouched instant with an unknown zone has no wall-time interpretation to carry over.
  if (!state.onceWall && !isValidTimezone({ tz: onceEditorTimezone(state) })) {
    return { ...state, onceTimezone: timezone };
  }
  // Keep the wall time the person picked when they switch timezone, as the
  // other kinds do; only the instant behind it moves.
  const onceWall = onceWallFromState(state);
  return { ...state, onceTimezone: timezone, onceWall, onceAt: onceInstantFromWall(onceWall, timezone) };
}

/** Re-open from the latest committed value rather than stale in-progress edits. */
function toggleScheduleEditor({ value, setState, setOpen }: {
  value: ScheduleValue; setState: Dispatch<SetStateAction<ScheduleEditorState>>;
  setOpen: Dispatch<SetStateAction<boolean>>;
}, _optional: Record<string, never> = {}) {
  setOpen((current) => {
    const next = !current;
    if (next) {
      // Re-sync the editor state from the latest committed value each time
      // the popover opens, so an external change to `value` (e.g. a reset)
      // is reflected instead of showing stale in-progress edits.
      setState((currentState) => scheduleEditorStateFromValue({ value, base: currentState }));
    }
    return next;
  });
}
