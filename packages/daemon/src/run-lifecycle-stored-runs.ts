/** @file Removes the stored events of long-finished runs, only when a host asks for it. */
import type { EventLog } from './event-log.js';
import type { RunRecord } from './run-lifecycle-registry.js';

export interface DropStoredRunsResult {
  /** How many runs' stored events were removed. */
  readonly dropped: number;
}

export interface DropStoredRunsOptions {
  /** Remove runs ending before this epoch time, independently of size pressure. */
  readonly endedBefore?: number;
  /** Logical bytes allowed in each event-log table. */
  readonly maxBytesPerTable?: number;
  /** Logical bytes allowed across both event-log tables. */
  readonly maxTotalBytes?: number;
}

export interface StoredRunSize {
  readonly runId: string;
  readonly endedAt: number | null;
  readonly runBytes: number;
  readonly entryBytes: number;
}

export interface StoredRunRetentionLog {
  measureStoredRuns(): Promise<readonly StoredRunSize[]>;
  dropFinishedRun(args: { runId: string; endedBefore: number }): Promise<boolean>;
}

function validateSizeLimit(limit: number | undefined): void {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new RangeError('Run event-log byte limits must be non-negative safe integers.');
  }
}

function exceedsBudget(
  { runBytes, entryBytes }: Pick<StoredRunSize, 'runBytes' | 'entryBytes'>,
  { maxBytesPerTable = Infinity, maxTotalBytes = Infinity }: DropStoredRunsOptions,
): boolean {
  return Math.max(runBytes, entryBytes) > maxBytesPerTable || runBytes + entryBytes > maxTotalBytes;
}

function canDrop(run: StoredRunSize, keepSince: number, live: ReadonlyMap<string, RunRecord>): run is StoredRunSize & { endedAt: number } {
  return run.endedAt !== null && run.endedAt < keepSince && !live.has(run.runId);
}

async function dropUnderPressure(
  { log, runs, keepSince }: { log: StoredRunRetentionLog; runs: ReadonlyMap<string, RunRecord>; keepSince: number },
  options: DropStoredRunsOptions,
): Promise<DropStoredRunsResult> {
  const stored = await log.measureStoredRuns();
  const totals = { runBytes: 0, entryBytes: 0 };
  for (const run of stored) {
    totals.runBytes += run.runBytes;
    totals.entryBytes += run.entryBytes;
  }
  const candidates = stored
    .filter((run): run is StoredRunSize & { endedAt: number } => canDrop(run, keepSince, runs))
    .sort((a, b) => a.endedAt - b.endedAt || a.runId.localeCompare(b.runId));
  let dropped = 0;
  for (const run of candidates) {
    if (runs.has(run.runId)) continue;
    if (run.endedAt >= (options.endedBefore ?? -Infinity) && !exceedsBudget(totals, options)) break;
    // If another writer changed a candidate, refresh sizes on the host's next pass.
    const endedBefore = Math.min(keepSince, run.endedAt + 1);
    if (!await log.dropFinishedRun({ runId: run.runId, endedBefore })) break;
    totals.runBytes -= run.runBytes;
    totals.entryBytes -= run.entryBytes;
    dropped++;
    await yieldToEventLoop();
  }
  return { dropped };
}

function sizeRetentionLog(eventLog: EventLog & Partial<StoredRunRetentionLog>): StoredRunRetentionLog {
  if (!eventLog.measureStoredRuns || !eventLog.dropFinishedRun) {
    throw new Error('dropStoredRuns: this event log does not support byte limits, so nothing was removed.');
  }
  return { measureStoredRuns: eventLog.measureStoredRuns.bind(eventLog), dropFinishedRun: eventLog.dropFinishedRun.bind(eventLog) };
}

/** Lets other work run between two removals; a synchronous SQLite log would otherwise hold the event loop throughout. */
const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

/**
 * Builds `RunLifecycle.dropStoredRuns`. A run counts as finished only when its newest stored event is
 * its `'end'`, so a running, interrupted or approval-waiting run is never a candidate. A run still in
 * memory is skipped too: it can be resumed or streamed. The limit is held to the retention window
 * for the same reason.
 * @complexity SQLite size mode scans retained rows and sorts eligible runs; age mode uses indexed terminal lookups.
 */
export function createDropStoredRunsMethod({ eventLog, runs, terminalRetentionMs }: {
  eventLog: EventLog & Partial<StoredRunRetentionLog>; runs: ReadonlyMap<string, RunRecord>; terminalRetentionMs: number;
}) {
  return async function dropStoredRuns(options: DropStoredRunsOptions): Promise<DropStoredRunsResult> {
    const { endedBefore, maxBytesPerTable, maxTotalBytes } = options;
    if (endedBefore !== undefined && !Number.isFinite(endedBefore)) throw new RangeError('dropStoredRuns: endedBefore must be a time in epoch milliseconds.');
    validateSizeLimit(maxBytesPerTable);
    validateSizeLimit(maxTotalBytes);
    const keepSince = Date.now() - terminalRetentionMs;
    if (maxBytesPerTable !== undefined || maxTotalBytes !== undefined) {
      return dropUnderPressure({ log: sizeRetentionLog(eventLog), runs, keepSince }, options);
    }
    if (endedBefore === undefined) return { dropped: 0 };
    return dropByAge({ eventLog, runs, limit: Math.min(endedBefore, keepSince) });
  };
}

async function dropByAge({ eventLog, runs, limit }: {
  eventLog: EventLog & Partial<StoredRunRetentionLog>; runs: ReadonlyMap<string, RunRecord>; limit: number;
}): Promise<DropStoredRunsResult> {
  if (eventLog.listRunIdsToRestore === undefined) {
    throw new Error('dropStoredRuns: this event log cannot tell which runs have finished (it has no listRunIdsToRestore), so nothing was removed.');
  }
  // Every id first: a run that starts between the two reads is then in neither list or only the second.
  const all = await eventLog.listRunIds({});
  const kept = new Set(await eventLog.listRunIdsToRestore({ endedBefore: limit }));
  let dropped = 0;
  for (const runId of all) {
    // Checked again right before each removal, because runs come and go while this one waits.
    if (kept.has(runId) || runs.has(runId)) continue;
    if (eventLog.dropFinishedRun) {
      if (!await eventLog.dropFinishedRun({ runId, endedBefore: limit })) continue;
    } else {
      await eventLog.drop({ runId });
    }
    dropped++;
    await yieldToEventLoop();
  }
  return { dropped };
}
