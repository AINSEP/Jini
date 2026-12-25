/** @file Warnings as the server runs them: saved in the store, handed to the app's own sink, and read
 * back after a restart so that the same warning is not raised twice in a day. Each process saves under
 * its role and reads back only its own: others may share the file. */
import type {
  ObservabilityProcessRole, ObservabilityStore, RunawaySubject, RunawayWarning, RunawayWarningRow, RunawayWarningSignal, RunawayWarningSink,
} from '@jini-ai/core/contracts/observability-module';
import { subjectKey } from '../runaway/meters.js';
import type { ProcessWatchHost } from './process-watch.js';
import { createServerRunaway, type ObservabilityWarningOptions, type ServerRunaway } from './runaway.js';

/** The most saved warnings read back after a restart. */
const RESTORE_LIMIT = 2_000;

/** A signal before the role of this process is put on it. */
type Unsigned = Omit<RunawayWarningSignal, 'role'>;
type Save = (signal: Unsigned) => void;
type OnFailure = ((failure: { error: Error }) => void) | undefined;

function named(subject: RunawaySubject): Pick<RunawayWarningSignal, 'cause' | 'callKind' | 'name'> {
  return { cause: subject.cause, callKind: 'kind' in subject ? subject.kind : null, name: 'name' in subject ? subject.name : null };
}

function seen(warning: RunawayWarning, state: 'shown' | 'interrupted'): Unsigned {
  return {
    kind: 'runaway_warning', at: warning.at, state, ...named(warning), since: warning.since, value: warning.value,
    limit: warning.limit, memoryValue: warning.memoryValue ?? null,
  };
}

function over({ subject, at }: { subject: RunawaySubject; at: number }): Unsigned {
  return {
    kind: 'runaway_warning', at, state: 'ended', ...named(subject), since: null, value: null, limit: null, memoryValue: null,
  };
}

/** Saving comes first, so a warning is kept even when the app's sink throws. What holds again after its
 * end is saved as a new warning, and the app's sink is not told of it. */
function savingSink(save: Save, sink: RunawayWarningSink | undefined): RunawayWarningSink {
  return {
    show: required => {
      save(seen(required.warning, 'shown'));
      return sink?.show(required);
    },
    interrupt: required => {
      for (const warning of required.warnings) save(seen(warning, 'interrupted'));
      return sink?.interrupt(required);
    },
    end: required => {
      save(over(required));
      return sink?.end(required);
    },
    resume: ({ warning }) => save(seen(warning, 'shown')),
    endResumed: required => save(over(required)),
  };
}

function subjectOf({ cause, callKind, name }: RunawayWarningRow): RunawaySubject {
  if (cause === 'repeat') return { cause, kind: callKind ?? '', name: name ?? '' };
  if (cause === 'growth') return { cause, name: name ?? '' };
  return { cause };
}

/** `rows` are newest first, so the first one about a subject says how it stands. One still going on is
 * taken whatever its age, so that the watch ends it when it does not hold again. A warning from before
 * midnight that is already over does not count against today. */
function savedToday(rows: readonly RunawayWarningRow[], midnight: number) {
  const today = rows.filter(row => row.state === 'ongoing' || (row.since ?? 0) >= midnight);
  const latest = new Map<string, RunawayWarningRow>();
  for (const row of today) {
    const key = subjectKey(subjectOf(row));
    if (!latest.has(key)) latest.set(key, row);
  }
  return {
    shown: today.map(subjectOf),
    interrupted: today.filter(row => row.interrupted).map(subjectOf),
    ended: [...latest.values()].filter(row => row.state === 'ended').map(subjectOf),
  };
}

function warningStoreOf(store: ObservabilityStore | undefined) {
  const timings = store?.timings;
  return { signals: store?.signals, read: timings?.readWarnings?.bind(timings) };
}

export interface ServerWarnings {
  readonly runaway: ServerRunaway;
  /** Reads today's saved warnings and every one still going on. Call once the store has opened. Never
   * rejects. */
  restore(): Promise<void>;
}

/**
 * On by default when the store can save warnings and read them back; with the app's own sink, on
 * with any store. `undefined` when off.
 * @throws {InvalidRunawaySetting} A setting is outside its range.
 */
export function createServerWarnings(
  { options, store, host, role }: {
    options: ObservabilityWarningOptions | false | undefined; store: ObservabilityStore | undefined; host: ProcessWatchHost;
    role: ObservabilityProcessRole;
  },
  { onFailure }: { onFailure?: OnFailure } = {},
): ServerWarnings | undefined {
  if (options === false) return undefined;
  const { signals, read } = warningStoreOf(store);
  if (options?.sink === undefined && (signals === undefined || read === undefined)) return undefined;
  const failed = (message: string, cause: unknown): void => {
    const error = new Error(message, { cause });
    void new Promise(resolve => resolve(onFailure?.({ error }))).catch(() => {});
  };
  const save: Save = signal => {
    try {
      signals?.record({ ...signal, role });
    } catch (cause) {
      failed('OBSERVABILITY_WARNING_NOT_SAVED: a warning could not be saved', cause);
    }
  };
  const runaway = createServerRunaway(
    { warnings: { ...options, sink: savingSink(save, options?.sink) }, host }, { onFailure },
  );
  return {
    runaway,
    restore: async () => {
      if (read === undefined) return;
      const midnight = new Date(host.now()).setHours(0, 0, 0, 0);
      try {
        // The store returns the ones still going on from before `since` too.
        const { rows } = await read({ since: midnight, limit: RESTORE_LIMIT });
        runaway.restore(savedToday(rows.filter(row => row.role === role), midnight));
      } catch (cause) {
        // Nothing has been saved yet.
        if ((cause as { code?: unknown } | null)?.code === 'sqlite_trace_file_not_found') return;
        failed('OBSERVABILITY_WARNINGS_NOT_READ: today\'s warnings may be raised again', cause);
      }
    },
  };
}
