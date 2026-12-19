/**
 * `createInMemoryEventLog` — the in-memory reference implementation of the `EventLog` port
 * (extraction-plan §12 C1).
 *
 * The port's own types (`EventLog`, `EventLogEntry`, `EventLogAppendInput`,
 * `EventLogReplayResult`) moved to `@jini-ai/protocol` on 2026-07-29 so a storage adapter can
 * implement them without depending on this runtime package — see that file's module doc. They are
 * re-exported below, so every existing `import { EventLog } from '@jini-ai/daemon'` keeps working
 * unchanged.
 *
 * OD's own event durability is split across three tiers today: a ~2000-event in-memory ring
 * (`apps/daemon/src/runtimes/runs.ts` on the researched `arch/server-startserver-endgame` branch),
 * a durable copy written into the product's own `messages.events_json` column, and a best-effort
 * JSONL tail file that nothing ever reads back for replay. Because the durable half lives outside
 * any port, a non-OD consumer that only wires the in-memory ring silently loses in-flight output
 * on a long-run reload. `EventLog` is the fix: a single, storage-agnostic port that any adapter
 * (this module's in-memory reference implementation, or `@jini-ai/daemon/store/event-log/sqlite`'s durable adapter)
 * can satisfy.
 */
export type {
  EventLog,
  EventLogAppendInput,
  EventLogAppendOptions,
  EventLogEntry,
  EventLogReplayResult,
} from '@jini-ai/protocol';

import type { EventLog, EventLogAppendInput, EventLogAppendOptions, EventLogEntry, EventLogReplayResult } from '@jini-ai/protocol';
import { createTimeoutScheduler, type SchedulerPort } from './scheduler.js';
import { estimatePayloadBytes, slimEntryMedia, slimEntryText } from './event-log-budget.js';

export { SUGGESTED_MAX_EVENT_LOG_BYTES, SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN } from './event-log-budget.js';

/**
 * The protocol event that closes a run (`RunLifecycle.finish()` appends it). Seeing it is how this
 * in-memory log knows a run's payloads have become history rather than live output.
 */
const TERMINAL_EVENT = 'end';

/**
 * Default time a terminal run's full payloads stay in memory after its `'end'` entry before they are
 * compacted down to that `'end'` entry alone. A finished run's in-memory log only has to cover a
 * client reconnecting and replaying, which takes minutes; a host that needs the full history long
 * term keeps a durable copy (a product transcript, or `@jini-ai/daemon/store/event-log/sqlite`).
 * Without this, every event of every run since boot stayed on the heap — measured at 118 MB of a
 * 430 MB daemon heap, mostly base64 screenshot tool results (memory investigation 2026-10-21).
 * Each delegated tool result is held twice while retained: the bridge's own `tool_result` and the
 * CLI's MCP-wrapped `tool_result` for the same call. They are not deduplicated here because their
 * ids are uncorrelated (the MCP server mints a fresh `toolUseId` per call) and their content differs
 * in shape, and hosts persist transcripts from this stream; this retention window bounds both.
 */
export const DEFAULT_TERMINAL_EVENT_RETENTION_MS = 15 * 60 * 1000;

/**
 * Default cap on runs held at all. Matches `RunLifecycle`'s own `DEFAULT_MAX_TERMINAL_RUNS`, so a
 * terminal run record the lifecycle still retains can still replay its `'end'` entry. Only ended
 * runs are ever evicted to honour it — see {@link InMemoryEventLogOptions.maxRuns}.
 */
export const DEFAULT_MAX_EVENT_LOG_RUNS = 1000;

export interface InMemoryEventLogOptions {
  /**
   * Maximum entries retained per run before the oldest are evicted. Eviction is opt-in: if
   * omitted, retention is unbounded and nothing is ever silently dropped. Pass an explicit
   * value only when bounded memory (or, for `@jini-ai/daemon/store/event-log/sqlite`, bounded disk) is a deliberate
   * choice — the caller then owns the tradeoff, rather than inheriting a hidden 2000-entry
   * cap OD's own in-memory ring happened to use.
   */
  readonly maxEntriesPerRun?: number;
  /** Host clock; defaults to Date.now to preserve recorded timestamps. */
  readonly now?: () => number;
  /**
   * How long after a run's `'end'` entry its other entries are kept before the run is compacted to
   * that `'end'` entry alone (a replay from `null` then reports `truncated`; a reconnect cursor older
   * than it reports `replay-gap`, both existing port outcomes). Any later append to the run (a
   * `resume()`) cancels the pending compaction. `null` keeps every entry forever (the old behaviour).
   * Defaults to {@link DEFAULT_TERMINAL_EVENT_RETENTION_MS}.
   */
  readonly terminalRetentionMs?: number | null;
  /**
   * Cap on runs held. Past it, the oldest *ended* runs are dropped entirely; a live run (no `'end'`
   * yet, or resumed since) is never evicted to make room, so with more live runs than the cap the
   * log holds every live run and no ended one. `null` disables the cap. Defaults to
   * {@link DEFAULT_MAX_EVENT_LOG_RUNS}.
   */
  readonly maxRuns?: number | null;
  /** Timer port for the compaction above; defaults to unref'd native timers, so it never keeps a process alive. */
  readonly scheduler?: SchedulerPort;
  /**
   * Payload budget for one ended run. Once the run has ended and holds more than this, its oldest
   * entries are slimmed: images first, then long tool and diagnostic text, each leaving a marker that
   * says what was removed and why (policy and order: `event-log-budget.ts`). A live run is never
   * slimmed. Off (`null`) unless the host sets it; {@link SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN} is a
   * sane desktop value. Replay returns slimmed entries unmarked, so a host that saves a transcript
   * from a cursor-less replay must leave this off (see `event-log-budget.ts`).
   */
  readonly maxBytesPerRun?: number | null;
  /**
   * Payload budget for the whole log. Past it, ended runs are slimmed the same way, oldest first; live
   * runs are never slimmed. Off (`null`) unless the host sets it; {@link SUGGESTED_MAX_EVENT_LOG_BYTES}
   * is a sane desktop value. Same replay caveat as `maxBytesPerRun`.
   */
  readonly maxTotalBytes?: number | null;
  /**
   * Called once per budget pass that actually cut bytes, with what the run (or the whole log) held
   * before and after, so a host can record the cut instead of leaving it invisible. A throwing
   * reporter is contained: observability never breaks the log.
   */
  readonly onBudget?: (required: EventLogBudgetReport) => void;
}

/** What one event-log budget pass cut. `keptBytes` is what remains after the pass. */
export interface EventLogBudgetReport {
  readonly budget: 'event_log.run' | 'event_log.total';
  /** Present for a per-run pass. */
  readonly runId?: string;
  readonly originalBytes: number;
  readonly keptBytes: number;
}

interface RunLog {
  entries: EventLogEntry[];
  nextId: number;
  dedupeIndex: Map<string, EventLogEntry>;
  /** Cancels this run's pending post-`'end'` compaction; `undefined` while none is armed. */
  cancelCompaction: (() => void) | undefined;
  /** Estimated payload bytes of `entries` (see `estimatePayloadBytes`). */
  bytes: number;
  /** Per slimming pass, the id of the newest entry already considered, so no entry is scanned twice. */
  slimmedThrough: [number, number];
}

/**
 * Shrinks an ended run to its newest entry (its `'end'`), keeping `nextId` so cursors stay valid.
 * Dedupe keys pointing at a compacted entry are forgotten with it (no production caller passes a
 * `dedupeKey` today); keeping them would keep the payloads alive.
 */
function compactRunLog(runLog: RunLog, onBytes: (delta: number) => void): void {
  runLog.cancelCompaction = undefined;
  runLog.entries.splice(0, runLog.entries.length - 1);
  const bytes = runLog.entries.reduce((sum, entry) => sum + estimatePayloadBytes(entry.data), 0);
  onBytes(bytes - runLog.bytes);
  runLog.bytes = bytes;
  const retained = runLog.entries[0];
  for (const [key, entry] of runLog.dedupeIndex) {
    if (entry !== retained) runLog.dedupeIndex.delete(key);
  }
}

function createInMemoryLogState(options: InMemoryEventLogOptions) {
  const maxEntriesPerRun = options.maxEntriesPerRun;
  const now = options.now ?? Date.now;
  const terminalRetentionMs = options.terminalRetentionMs === undefined ? DEFAULT_TERMINAL_EVENT_RETENTION_MS : options.terminalRetentionMs;
  const maxRuns = options.maxRuns === undefined ? DEFAULT_MAX_EVENT_LOG_RUNS : options.maxRuns;
  const scheduler = options.scheduler ?? createTimeoutScheduler({});
  // Off by default: replay returns slimmed entries unmarked, and a host that saves its transcript from
  // a cursor-less replay would save the markers over the real data. Hosts opt in.
  const maxBytesPerRun = options.maxBytesPerRun ?? null;
  const maxTotalBytes = options.maxTotalBytes ?? null;
  const runs = new Map<string, RunLog>();
  // Ended runs, oldest `'end'` first (Set insertion order): the only runs `enforceRunCap` may evict.
  const endedRuns = new Set<string>();
  const totals = { bytes: 0 };
  const onBudget = options.onBudget;

  return { maxEntriesPerRun, now, terminalRetentionMs, maxRuns, scheduler, runs, endedRuns, maxBytesPerRun, maxTotalBytes, totals, onBudget };
}

function getOrCreateRunLog(runs: Map<string, RunLog>, runId: string): RunLog {
  let runLog = runs.get(runId);
  if (!runLog) {
    runLog = { entries: [], nextId: 1, dedupeIndex: new Map(), cancelCompaction: undefined, bytes: 0, slimmedThrough: [0, 0] };
    runs.set(runId, runLog);
  }
  return runLog;
}

function createEventLogRetention(state: ReturnType<typeof createInMemoryLogState>) {
  const { runs, endedRuns, terminalRetentionMs, maxRuns, scheduler, totals } = state;
  const onBytes = (delta: number): void => { totals.bytes += delta; };
  function removeRun(runId: string): void {
    const runLog = runs.get(runId);
    runLog?.cancelCompaction?.();
    if (runLog) totals.bytes -= runLog.bytes;
    runs.delete(runId);
    endedRuns.delete(runId);
  }

  /** Tracks whether `runId` is live or ended after appending `event`, arming the post-`'end'` compaction. */
  function noteRunPhase(runId: string, runLog: RunLog, event: string): void {
    runLog.cancelCompaction?.();
    runLog.cancelCompaction = undefined;
    endedRuns.delete(runId);
    if (event !== TERMINAL_EVENT) return;
    endedRuns.add(runId);
    if (terminalRetentionMs === null) return;
    runLog.cancelCompaction = scheduler.schedule({ delayMs: terminalRetentionMs, callback: () => compactRunLog(runLog, onBytes) });
  }

  /** Drops the oldest ended runs until at most `maxRuns` remain, or no ended run is left to drop. */
  function enforceRunCap(): void {
    if (maxRuns === null) return;
    for (const runId of endedRuns) {
      if (runs.size <= maxRuns) return;
      removeRun(runId);
    }
  }
  return { removeRun, noteRunPhase, enforceRunCap };
}

/** Pass 0 removes media, pass 1 cuts long text; `undefined` when the entry has nothing to slim. */
function slimEntry(pass: 0 | 1, entry: EventLogEntry, budgetBytes: number): EventLogEntry | undefined {
  return pass === 0 ? slimEntryMedia(entry, { budgetBytes }) : slimEntryText(entry);
}

/** Puts `slimmed` in place of `entries[index]` and moves the byte counts by the difference. */
function replaceSlimmedEntry({ runLog, index, slimmed, onBytes }: {
  runLog: RunLog; index: number; slimmed: EventLogEntry; onBytes: (delta: number) => void;
}): void {
  const entry = runLog.entries[index]!;
  const delta = estimatePayloadBytes(slimmed.data) - estimatePayloadBytes(entry.data);
  runLog.entries[index] = slimmed;
  runLog.bytes += delta;
  onBytes(delta);
  // A dedupe hit must return what the log now holds, and must not keep the old payload alive.
  for (const [key, held] of runLog.dedupeIndex) if (held === entry) runLog.dedupeIndex.set(key, slimmed);
}

/**
 * Runs one slimming pass over `runLog`, oldest unscanned entry first, until the run is down to
 * `targetBytes` or the pass reaches the newest entry. Entry ids are contiguous from the first
 * retained one, so the resume point is found in O(1).
 * @complexity O(k) for the k entries scanned; each entry is scanned at most once per pass.
 */
function slimRunPass({ runLog, pass, targetBytes, budgetBytes, onBytes }: {
  runLog: RunLog; pass: 0 | 1; targetBytes: number; budgetBytes: number; onBytes: (delta: number) => void;
}): void {
  const { entries } = runLog;
  if (entries.length === 0) return;
  const start = Math.max(0, runLog.slimmedThrough[pass] + 1 - Number(entries[0]!.id));
  for (let index = start; index < entries.length && runLog.bytes > targetBytes; index += 1) {
    const entry = entries[index]!;
    runLog.slimmedThrough[pass] = Number(entry.id);
    const slimmed = slimEntry(pass, entry, budgetBytes);
    if (slimmed) replaceSlimmedEntry({ runLog, index, slimmed, onBytes });
  }
}

function createEventLogBudget(state: ReturnType<typeof createInMemoryLogState>) {
  const { runs, endedRuns, maxBytesPerRun, maxTotalBytes, totals, onBudget } = state;
  const onBytes = (delta: number): void => { totals.bytes += delta; };
  const report = (entry: EventLogBudgetReport): void => {
    try { onBudget?.(entry); } catch { /* A host reporter cannot break the log it observes. */ }
  };
  /**
   * Slims an ended run to the per-run budget, media of every entry before any text. A live run is
   * never slimmed: a client reconnecting mid-run, or a finalizer replaying from no cursor, must get
   * exactly what was streamed. The run is slimmed when its `'end'` is appended.
   */
  function enforceRunBudget(runId: string, runLog: RunLog): void {
    if (maxBytesPerRun === null || !endedRuns.has(runId)) return;
    const before = runLog.bytes;
    for (const pass of [0, 1] as const) {
      if (runLog.bytes <= maxBytesPerRun) break;
      slimRunPass({ runLog, pass, targetBytes: maxBytesPerRun, budgetBytes: maxBytesPerRun, onBytes });
    }
    if (runLog.bytes < before) report({ budget: 'event_log.run', runId, originalBytes: before, keptBytes: runLog.bytes });
  }
  /**
   * Slims ended runs, oldest `'end'` first, until the whole log is within its budget: media of every
   * ended run before text of any. Live runs are never touched, so the log can stay over budget while
   * live runs alone exceed it.
   */
  function enforceTotalBudget(): void {
    if (maxTotalBytes === null || totals.bytes <= maxTotalBytes) return;
    const before = totals.bytes;
    const ordered = [...endedRuns].flatMap(runId => runs.get(runId) ?? []);
    const overBudget = (): boolean => totals.bytes > maxTotalBytes;
    for (const pass of [0, 1] as const) {
      for (const runLog of ordered) {
        if (!overBudget()) break;
        slimRunPass({ runLog, pass, targetBytes: runLog.bytes - (totals.bytes - maxTotalBytes), budgetBytes: maxTotalBytes, onBytes });
      }
      if (!overBudget()) break;
    }
    if (totals.bytes < before) report({ budget: 'event_log.total', originalBytes: before, keptBytes: totals.bytes });
  }
  return { enforceRunBudget, enforceTotalBudget };
}

function createEventLogAppender(state: ReturnType<typeof createInMemoryLogState>, retention: ReturnType<typeof createEventLogRetention>) {
  const { runs, now, maxEntriesPerRun, totals } = state;
  const { noteRunPhase, enforceRunCap } = retention;
  const { enforceRunBudget, enforceTotalBudget } = createEventLogBudget(state);
  return async function append<Payload>(input: EventLogAppendInput<Payload>, options: EventLogAppendOptions = {}): Promise<EventLogEntry<Payload>> {
    const runLog = getOrCreateRunLog(runs, input.runId);
    if (options.dedupeKey !== undefined) {
      const existing = runLog.dedupeIndex.get(options.dedupeKey);
      if (existing) {
        return existing as EventLogEntry<Payload>;
      }
    }
    const entry: EventLogEntry<Payload> = {
      id: String(runLog.nextId),
      event: input.event,
      data: input.data,
      recordedAt: now(),
    };
    runLog.nextId += 1;
    runLog.entries.push(entry as EventLogEntry);
    const bytes = estimatePayloadBytes(entry.data);
    runLog.bytes += bytes;
    totals.bytes += bytes;
    if (options.dedupeKey !== undefined) {
      runLog.dedupeIndex.set(options.dedupeKey, entry as EventLogEntry);
    }
    if (maxEntriesPerRun !== undefined && runLog.entries.length > maxEntriesPerRun) {
      const evicted = runLog.entries.splice(0, runLog.entries.length - maxEntriesPerRun)
        .reduce((sum, old) => sum + estimatePayloadBytes(old.data), 0);
      runLog.bytes -= evicted;
      totals.bytes -= evicted;
    }
    noteRunPhase(input.runId, runLog, input.event);
    enforceRunCap();
    // The run cap may have just evicted this run (it had ended, and was the oldest); `removeRun`
    // already subtracted its bytes, so slimming the detached log would subtract them twice.
    if (runs.get(input.runId) === runLog) enforceRunBudget(input.runId, runLog);
    enforceTotalBudget();
    return entry;
  };
}

function replayRunLog(runLog: RunLog | undefined, afterCursor: string | null): EventLogReplayResult {
  if (!runLog) {
    return { kind: 'unknown-run' };
  }
  if (afterCursor === null) {
    const oldest = runLog.entries[0];
    const truncated = oldest !== undefined && Number(oldest.id) > 1;
    return {
      kind: 'ok',
      entries: runLog.entries.slice(),
      ...(truncated ? { truncated: true as const } : {}),
    };
  }
  const afterCursorNum = Number(afterCursor);
  if (!Number.isFinite(afterCursorNum)) {
    return { kind: 'invalid-cursor', requestedCursor: afterCursor };
  }
  const oldestRetained = runLog.entries[0];
  const oldestRetainedId = oldestRetained ? Number(oldestRetained.id) : runLog.nextId;
  if (afterCursorNum < oldestRetainedId - 1) {
    return {
      kind: 'replay-gap',
      requestedCursor: afterCursor,
      oldestAvailableCursor: oldestRetained ? oldestRetained.id : null,
    };
  }
  return {
    kind: 'ok',
    entries: runLog.entries.filter((entry) => Number(entry.id) > afterCursorNum),
  };
}

/**
 * Reference `EventLog` implementation: a per-run FIFO array, optionally capped at
 * `maxEntriesPerRun` (opt-in — see {@link InMemoryEventLogOptions}), functionally a ring
 * buffer once a cap is set (oldest entries evicted once the cap is exceeded) without needing
 * an actual circular-index structure at this scale. This is the in-memory half only — no
 * durable copy — matching this task's scope (a real persistent adapter is `@jini-ai/daemon/store/event-log/sqlite`'s
 * job).
 *
 * Memory is bounded by default: an ended run is compacted to its `'end'` entry after
 * `terminalRetentionMs`, at most `maxRuns` runs are held (ended ones evicted first), and past
 * `maxBytesPerRun` / `maxTotalBytes` (both off unless the host sets them) old entries of
 * ended runs are slimmed, images first, each with a marker saying what was removed (see
 * `event-log-budget.ts`). A live run is never slimmed.
 *
 * @param options.maxEntriesPerRun - Retention cap per run, see {@link InMemoryEventLogOptions}.
 * @param options.terminalRetentionMs - Post-`'end'` retention, see {@link InMemoryEventLogOptions}.
 * @param options.maxRuns - Run cap, see {@link InMemoryEventLogOptions}.
 * @param options.maxBytesPerRun - Per-run byte budget, see {@link InMemoryEventLogOptions}.
 * @param options.maxTotalBytes - Whole-log byte budget, see {@link InMemoryEventLogOptions}.
 * @returns An `EventLog` port implementation.
 * @complexity `append`/`drop` are O(1) amortized (O(k) only on the eviction
 * splice, k = entries over cap, which is normally 1; the run-cap pass is O(1)
 * per append once at the cap). `replay` is O(n) in the number of retained
 * entries for the run.
 */
export function createInMemoryEventLog(_requiredArgs: Record<string, never>, options: InMemoryEventLogOptions = {}): EventLog {
  const state = createInMemoryLogState(options);
  const { runs } = state;
  const retention = createEventLogRetention(state);
  const { removeRun } = retention;
  const append = createEventLogAppender(state, retention);
  return {
    append,
    async replay({ runId, afterCursor }: { runId: string; afterCursor: string | null }): Promise<EventLogReplayResult> {
      return replayRunLog(runs.get(runId), afterCursor);
    },
    async listRunIds(_requiredArgs: Record<string, never>): Promise<readonly string[]> {
      return Array.from(runs.keys()).sort();
    },

    async drop({ runId }: { runId: string }): Promise<void> {
      removeRun(runId);
    },
  };
}
