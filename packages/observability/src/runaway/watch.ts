/** @file Warns when work does not stop. The host reports calls and freezes as they happen and ticks
 * the watch once a minute; the watch decides when to show a warning, when to interrupt and when the
 * warning is over. It reads no clock but the one given, starts no timer and saves nothing. */
import type {
  RunawayCallKind, RunawaySettings, RunawaySubject, RunawayWarning, RunawayWarningSink,
} from '@jini-ai/core/contracts/observability-module';
import { createRunawayMeters, subjectKey, type Met, type Minute } from './meters.js';
import { changedRunawaySettings, DEFAULT_RUNAWAY_SETTINGS } from './settings.js';

/** Minutes in a row below the limit before a warning is over. */
const OVER_AFTER_MINUTES = 5;
/** A later tick than this means the process was stopped or asleep, so its minute says nothing. */
const LONGEST_TICK_MS = 120_000;
/** How long a restored subject of a cause without a window of its own has to show itself again. */
const DEFAULT_RESTORE_MINUTES = 60;

export interface RunawayWatch {
  /** `calls` of one name have finished: 1, or as many as one folded record stands for. */
  count(required: { kind: RunawayCallKind; name: string; calls: number }): void;
  freeze(required: Record<string, never>): void;
  /** Once a minute. `cpuCores` is the share of one core used since the last tick; `null` when unknown. */
  tick(required: { cpuCores: number | null }): void;
  /** Takes effect at the next tick.
   * @throws {InvalidRunawaySetting} A value is outside its range; nothing changes. */
  configure(required: { settings: Partial<RunawaySettings> }): void;
  /** What was already shown, interrupted for and ended today, so a restart does not repeat it. A shown
   * one that does not hold again within its window is ended. */
  restore(required: {
    shown: readonly RunawaySubject[]; interrupted: readonly RunawaySubject[]; ended: readonly RunawaySubject[];
  }): void;
}

/** One subject raised today, or still going on. */
interface Raised {
  readonly subject: RunawaySubject;
  readonly day: string;
  since: number;
  value: number;
  limit: number;
  /** Meeting its rule, or not yet below its limit for long enough. */
  active: boolean;
  /** `end` has been sent, so it is never shown, interrupted for or ended again today. */
  over: boolean;
  interrupted: boolean;
  quiet: number;
  held: number;
  /** Restored: the minutes it has left to hold again. */
  awaiting?: number | undefined;
}

const dayOf = (at: number): string => new Date(at).toDateString();

/** A warning that cannot be delivered must not stop the watch or reach its caller. */
function deliver(send: () => unknown): void {
  try {
    const sent = send();
    if (sent instanceof Promise) sent.catch(() => {});
  } catch {
    // Ignored for the reason above.
  }
}

const warningOf = ({ subject, since, value, limit }: Raised, at: number): RunawayWarning => ({ ...subject, since, at, value, limit });

function restoreMinutes(subject: RunawaySubject, settings: RunawaySettings): number {
  if (subject.cause === 'repeat') return settings.repeatMinutes;
  return subject.cause === 'cpu' ? settings.cpuWindowMinutes : DEFAULT_RESTORE_MINUTES;
}

/** The levels: what is shown, what interrupts and what has ended. */
function createWarnings(sink: RunawayWarningSink) {
  const raised = new Map<string, Raised>();

  function finish(record: Raised, at: number): void {
    record.active = false;
    record.awaiting = undefined;
    if (record.over) return;
    record.over = true;
    deliver(() => sink.end({ subject: record.subject, at }));
  }
  function update(record: Raised, met: Met): void {
    record.value = met.value;
    record.limit = met.limit;
  }
  function follow(record: Raised, minute: Minute, key: string, at: number): void {
    const met = minute.met.get(key);
    if (record.active) {
      record.held++;
      record.quiet = minute.atLimit(record.subject) ? 0 : record.quiet + 1;
      if (met) update(record, met);
      if (record.quiet >= OVER_AFTER_MINUTES) finish(record, at);
    } else if (met && minute.atLimit(record.subject)) {
      // Holding again: after a restart it goes on, after `end` it goes on silently.
      if (record.awaiting !== undefined) record.since = met.since;
      Object.assign(record, { active: true, awaiting: undefined, quiet: 0, held: 0 });
      update(record, met);
    } else if (record.awaiting !== undefined && --record.awaiting <= 0) {
      finish(record, at);
    }
  }
  function interrupt(at: number, settings: RunawaySettings): void {
    const all = [...raised.values()];
    if (all.some(one => one.interrupted && (one.active || one.awaiting !== undefined))) return;
    const holding = all.filter(one => one.active && one.quiet === 0);
    const waiting = holding.filter(one => !one.over && !one.interrupted);
    const causes = new Set(holding.map(one => one.subject.cause));
    if (waiting.length === 0 || (causes.size < 2 && !waiting.some(one => one.held >= settings.interruptAfterMinutes))) return;
    waiting.sort((a, b) => b.held - a.held);
    for (const one of waiting) one.interrupted = true;
    deliver(() => sink.interrupt({ warnings: waiting.map(one => warningOf(one, at)) }));
  }

  return {
    minute(minute: Minute, at: number, settings: RunawaySettings): void {
      const today = dayOf(at);
      for (const [key, record] of raised) {
        if (record.day !== today && !record.active && record.awaiting === undefined) raised.delete(key);
        else follow(record, minute, key, at);
      }
      for (const [key, met] of minute.met) {
        if (raised.has(key)) continue;
        const record: Raised = { ...met, day: today, active: true, over: false, interrupted: false, quiet: 0, held: 0 };
        raised.set(key, record);
        deliver(() => sink.show({ warning: warningOf(record, at) }));
      }
      interrupt(at, settings);
    },
    /** A gap breaks a run of quiet minutes. */
    gap(): void {
      for (const record of raised.values()) record.quiet = 0;
    },
    restore(subject: RunawaySubject, { at, interrupted, over, settings }: {
      at: number; interrupted: boolean; over: boolean; settings: RunawaySettings;
    }): void {
      const key = subjectKey(subject);
      const known = raised.get(key);
      if (known) {
        known.interrupted ||= interrupted;
        return;
      }
      raised.set(key, {
        subject, day: dayOf(at), since: at, value: 0, limit: 0, active: false, over, interrupted, quiet: 0, held: 0,
        awaiting: over ? undefined : restoreMinutes(subject, settings),
      });
    },
  };
}

/**
 * @param optional.settings Changes to `DEFAULT_RUNAWAY_SETTINGS`.
 * @throws {InvalidRunawaySetting} A setting is outside its range.
 */
export function createRunawayWatch(
  { now, sink }: { now: () => number; sink: RunawayWarningSink },
  optional: { settings?: Partial<RunawaySettings> } = {},
): RunawayWatch {
  let settings = changedRunawaySettings(DEFAULT_RUNAWAY_SETTINGS, optional.settings ?? {});
  const meters = createRunawayMeters();
  const warnings = createWarnings(sink);
  let last = now();

  return {
    count: required => meters.count(required),
    freeze: () => meters.freeze(),
    tick({ cpuCores }): void {
      const at = now();
      const passed = at - last;
      last = at;
      if (!(passed > 0 && passed <= LONGEST_TICK_MS)) {
        meters.clear();
        warnings.gap();
        return;
      }
      const known = cpuCores !== null && Number.isFinite(cpuCores) ? cpuCores : null;
      warnings.minute(meters.minute({ at, seconds: passed / 1_000, cpuCores: known, settings }), at, settings);
    },
    configure({ settings: changes }): void {
      settings = changedRunawaySettings(settings, changes);
    },
    restore({ shown, interrupted, ended }): void {
      const at = now();
      const wasInterrupted = new Set(interrupted.map(subjectKey));
      const wasEnded = new Set(ended.map(subjectKey));
      for (const subject of [...shown, ...interrupted, ...ended]) {
        const key = subjectKey(subject);
        warnings.restore(subject, { at, interrupted: wasInterrupted.has(key), over: wasEnded.has(key), settings });
      }
    },
  };
}
