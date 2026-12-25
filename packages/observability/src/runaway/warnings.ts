/** @file The levels of the runaway watch: what is shown, what interrupts and what has ended. */
import type { RunawaySettings, RunawaySubject, RunawayWarning, RunawayWarningSink } from '@jini-ai/core/contracts/observability-module';
import { subjectKey, type Met, type Minute } from './meters.js';

/** Minutes in a row below the limit before a warning is over. */
const OVER_AFTER_MINUTES = 5;
/** How long a restored subject of a cause without a window of its own has to show itself again. */
const DEFAULT_RESTORE_MINUTES = 60;
/** Memory growth needs an hour of readings after a restart before it can show again. */
const MEMORY_RESTORE_MINUTES = 75;
/** Steady growth needs 3 hours of storage readings before it can show again. */
const GROWTH_RESTORE_MINUTES = 195;

/** One subject raised today, or still going on. */
interface Raised {
  readonly subject: RunawaySubject;
  readonly day: string;
  since: number;
  value: number;
  limit: number;
  memoryValue?: RunawayWarning['memoryValue'];
  /** Meeting its rule, or not yet below its limit for long enough. */
  active: boolean;
  /** The last thing said about it today was `end`: not shown again, and ended again only after an
   * interrupt. */
  over: boolean;
  /** Holds again while `over`: only the sink's record was told. */
  resumed: boolean;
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

const warningOf = ({ subject, since, value, limit, memoryValue }: Raised, at: number): RunawayWarning =>
  ({ ...subject, since, at, value, limit, ...(memoryValue === undefined ? {} : { memoryValue }) });

function restoreMinutes(subject: RunawaySubject, settings: RunawaySettings): number {
  if (subject.cause === 'repeat') return settings.repeatMinutes;
  if (subject.cause === 'cpu') return settings.cpuWindowMinutes;
  if (subject.cause === 'growth') return GROWTH_RESTORE_MINUTES;
  return subject.cause === 'memory' ? MEMORY_RESTORE_MINUTES : DEFAULT_RESTORE_MINUTES;
}

function measured(record: Raised, met: Met): void {
  record.value = met.value;
  record.limit = met.limit;
  record.memoryValue = met.memoryValue;
}

/** A warning going on may move from the heap to the resident memory, never back: the heap holding on
 * its own only keeps it going, so its figure does not change what it measures. */
const fallsBackToHeap = (record: Raised, met: Met): boolean =>
  met.memoryValue === 'heap_added' && record.memoryValue !== 'heap_added';

/** The warnings to interrupt about now, longest held first. Empty when nothing calls for one. */
function toInterrupt(all: readonly Raised[], settings: RunawaySettings): Raised[] {
  if (all.some(one => one.interrupted && (one.active || one.awaiting !== undefined))) return [];
  const holding = all.filter(one => one.active && one.quiet === 0);
  const waiting = holding.filter(one => !one.interrupted);
  const causes = new Set(holding.map(one => one.subject.cause));
  if (causes.size < 2 && !waiting.some(one => one.held >= settings.interruptAfterMinutes)) return [];
  return waiting.sort((a, b) => b.held - a.held);
}

export function createRunawayWarnings(sink: RunawayWarningSink) {
  const raised = new Map<string, Raised>();

  function finish(record: Raised, at: number): void {
    record.active = false;
    record.awaiting = undefined;
    const { over, resumed } = record;
    if (over && !resumed) return;
    Object.assign(record, { over: true, resumed: false });
    const ended = { subject: record.subject, at };
    deliver(() => (over ? sink.endResumed?.(ended) : sink.end(ended)));
  }
  function stillGoing(record: Raised, minute: Minute, { met, at }: { met: Met | undefined; at: number }): void {
    record.held++;
    record.quiet = minute.atLimit(record.subject) ? 0 : record.quiet + 1;
    if (met && !fallsBackToHeap(record, met)) measured(record, met);
    if (record.quiet >= OVER_AFTER_MINUTES) finish(record, at);
  }
  /** After a restart or after `end`. Neither is announced, and its held time starts from 0. */
  function holdingAgain(record: Raised, met: Met, at: number): void {
    Object.assign(record, { since: met.since, active: true, awaiting: undefined, quiet: 0, held: 0 });
    measured(record, met);
    if (!record.over) return;
    record.resumed = true;
    deliver(() => sink.resume?.({ warning: warningOf(record, at) }));
  }
  function awaitingRestored(record: Raised, at: number): void {
    if (record.awaiting !== undefined && --record.awaiting <= 0) finish(record, at);
  }
  function follow(record: Raised, minute: Minute, { key, at }: { key: string; at: number }): void {
    const met = minute.met.get(key);
    if (record.active) stillGoing(record, minute, { met, at });
    else if (met && minute.atLimit(record.subject)) holdingAgain(record, met, at);
    else awaitingRestored(record, at);
  }
  function interrupt(at: number, settings: RunawaySettings): void {
    const waiting = toInterrupt([...raised.values()], settings);
    if (waiting.length === 0) return;
    // The interrupt is now the last thing said, so its end is sent too.
    for (const one of waiting) Object.assign(one, { interrupted: true, over: false });
    deliver(() => sink.interrupt({ warnings: waiting.map(one => warningOf(one, at)) }));
  }

  return {
    minute(minute: Minute, { at, settings }: { at: number; settings: RunawaySettings }): void {
      const today = dayOf(at);
      for (const [key, record] of raised) {
        if (record.day !== today && !record.active && record.awaiting === undefined) raised.delete(key);
        else follow(record, minute, { key, at });
      }
      for (const [key, met] of minute.met) {
        if (raised.has(key)) continue;
        const record: Raised = { ...met, day: today, active: true, over: false, resumed: false, interrupted: false, quiet: 0, held: 0 };
        raised.set(key, record);
        deliver(() => sink.show({ warning: warningOf(record, at) }));
      }
      interrupt(at, settings);
    },
    /** Everything going on is over, restored ones included. */
    stop({ at }: { at: number }): void {
      for (const record of raised.values()) finish(record, at);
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
        subject, day: dayOf(at), since: at, value: 0, limit: 0, active: false, over, resumed: false, interrupted, quiet: 0,
        held: 0,
        awaiting: over ? undefined : restoreMinutes(subject, settings),
      });
    },
  };
}
