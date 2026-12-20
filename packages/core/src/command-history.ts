import type { CommandHistoryRecorder, CommandHistoryStep } from './contracts/command-history.js';
import type { JsonValue } from './primitives/json.js';

export type CommandHistory<Payload = JsonValue> = {
  readonly past: readonly CommandHistoryStep<Payload>[];
  readonly future: readonly CommandHistoryStep<Payload>[];
};

type HistoryTarget = { scope: string; checkpointId: string };

/** A transaction-bound SQL adapter can read and save using the caller's transaction connection.
 * For a newly applied command, record against the revision produced by the same transaction.
 * For undo and redo, checkpointId is the revision the caller reviewed before requesting the move.
 */
export interface CommandHistoryPort<Payload = JsonValue> {
  load(input: { scope: string }): Promise<{ checkpointId: string; history: CommandHistory<Payload> | null } | null>;
  /** Compare both the revision and the previous history, then save and apply any effect atomically. */
  save(input: HistoryTarget & {
    expectedHistory: CommandHistory<Payload> | null;
    history: CommandHistory<Payload>;
    effect?: { direction: 'undo' | 'redo'; value: Payload };
  }): Promise<boolean>;
}

type StepResult<Payload> =
  | { status: 'applied'; step: CommandHistoryStep<Payload> }
  | { status: 'blocked'; reason: 'irreversible' | 'unverified' }
  | { status: 'empty' | 'stale' };

const emptyHistory: CommandHistory<never> = { past: [], future: [] };
const encoder = new TextEncoder();

export function commandHistorySizeBytes<Payload = JsonValue>(history: CommandHistory<Payload>): number {
  return encoder.encode(JSON.stringify(history)).byteLength;
}

function append<Payload>(
  history: CommandHistory<Payload>, step: CommandHistoryStep<Payload>, entryLimit: number, byteLimit: number,
): CommandHistory<Payload> {
  const past = [step];
  let size = commandHistorySizeBytes({ past, future: [] });
  for (const previous of history.past.slice(-entryLimit).reverse()) {
    // Always retain the newest command, even when it alone exceeds the budget.
    if (past.length === entryLimit) break;
    size += 1 + encoder.encode(JSON.stringify(previous)).byteLength;
    if (size > byteLimit) break;
    past.push(previous);
  }
  return { past: past.reverse(), future: [] };
}

function appendMeasured<Payload>(
  history: CommandHistory<Payload>, step: CommandHistoryStep<Payload>, entryLimit: number, limit: number,
  measureSize: (candidate: CommandHistory<Payload>) => number,
): CommandHistory<Payload> {
  let candidate: CommandHistory<Payload> = { past: [step], future: [] };
  for (const previous of history.past.slice(-entryLimit).reverse()) {
    // An oversized newest entry is retained, matching the default recorder.
    if (candidate.past.length === entryLimit) break;
    const expanded = { past: [previous, ...candidate.past], future: [] };
    // The host's storage shape can include per-stack overhead and ordering.
    if (measureSize(expanded) > limit) break;
    candidate = expanded;
  }
  return candidate;
}

export interface CommandHistoryLimits<Payload = JsonValue> {
  entryLimit?: number;
  /** Set false when distinct commands can share a revision ID. Defaults to true. */
  deduplicateById?: boolean;
  /** Budget in bytes by default, or in the units returned by measureSize. */
  byteLimit?: number;
  /** Size of a candidate in persisted stack order, including the cleared redo stack. */
  measureSize?: (candidate: CommandHistory<Payload>) => number;
}

interface CommandHistoryAppender<Payload> {
  /** Append without I/O. The caller owns persistence and supplies a stable step ID. */
  append(input: { history: CommandHistory<Payload> | null; step: CommandHistoryStep<Payload> }): CommandHistory<Payload>;
}

type PersistedHistoryRecorder<Payload> = CommandHistoryAppender<Payload> & CommandHistoryRecorder<Payload> & {
  undo(input: HistoryTarget): Promise<StepResult<Payload>>;
  redo(input: HistoryTarget): Promise<StepResult<Payload>>;
};

/** Use the same append rules with caller-owned stacks or an async persistence port. */
export function createCommandHistoryRecorder<Payload = JsonValue>(
  input: { port: CommandHistoryPort<Payload> }, limits?: CommandHistoryLimits<Payload>,
): PersistedHistoryRecorder<Payload>;
export function createCommandHistoryRecorder<Payload = JsonValue>(
  input: { port?: undefined }, limits?: CommandHistoryLimits<Payload>,
): CommandHistoryAppender<Payload>;
export function createCommandHistoryRecorder<Payload = JsonValue>(
  { port }: { port?: CommandHistoryPort<Payload> | undefined },
  { entryLimit = 50, byteLimit = 4_000_000, measureSize, deduplicateById = true }: CommandHistoryLimits<Payload> = {},
): CommandHistoryAppender<Payload> | PersistedHistoryRecorder<Payload> {
  if (![entryLimit, byteLimit].every(limit => Number.isSafeInteger(limit) && limit > 0)) {
    throw new RangeError('Command history limits must be positive safe integers');
  }

  const appender: CommandHistoryAppender<Payload> = {
    append({ history, step }) {
      const current = history ?? emptyHistory;
      // A retry can arrive after the original command moved to the redo stack.
      if (deduplicateById && [...current.past, ...current.future].some(previous => previous.id === step.id)) return current;
      // Preserve linear UTF-8 sizing for the default persisted shape.
      return measureSize
        ? appendMeasured(current, step, entryLimit, byteLimit, measureSize)
        : append(current, step, entryLimit, byteLimit);
    },
  };
  return port ? withPersistence(port, appender) : appender;
}

/** Persist bounded command history alongside the host's revisions. IDs deduplicate retained entries. */
// The recorder can opt out, in which case the appender always creates a new history.
function withPersistence<Payload>(port: CommandHistoryPort<Payload>, appender: CommandHistoryAppender<Payload>): PersistedHistoryRecorder<Payload> {
  async function move(input: HistoryTarget, direction: 'undo' | 'redo'): Promise<StepResult<Payload>> {
    const current = await port.load({ scope: input.scope });
    if (current?.checkpointId !== input.checkpointId) return { status: 'stale' };
    const history = current.history ?? emptyHistory;
    const [from, to] = direction === 'undo' ? ['past', 'future'] as const : ['future', 'past'] as const;
    const step = history[from].at(-1);
    if (!step) return { status: 'empty' };
    // A barrier cannot be skipped without applying snapshots out of order.
    if (step.reason !== undefined) return { status: 'blocked', reason: step.reason };
    const saved = await port.save({
      ...input,
      expectedHistory: current.history,
      history: { ...history, [from]: history[from].slice(0, -1), [to]: [...history[to], step] },
      effect: { direction, value: step[direction] },
    });
    return saved ? { status: 'applied', step } : { status: 'stale' };
  }

  return {
    ...appender,
    async record({ scope, checkpointId, step }) {
      const current = await port.load({ scope });
      if (current?.checkpointId !== checkpointId) return { status: 'stale' };
      const history = appender.append({ history: current.history, step });
      // Deduplicating a retained ID returns the original value, so avoid a duplicate write.
      if (history === current.history) return { status: 'duplicate' };
      const saved = await port.save({ scope, checkpointId, expectedHistory: current.history, history });
      return { status: saved ? 'recorded' : 'stale' };
    },
    undo: input => move(input, 'undo'),
    redo: input => move(input, 'redo'),
  };
}
