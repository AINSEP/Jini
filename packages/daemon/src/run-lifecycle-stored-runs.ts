/** @file Removes the stored events of long-finished runs, only when a host asks for it. */
import type { EventLog } from './event-log.js';
import type { RunRecord } from './run-lifecycle-registry.js';

export interface DropStoredRunsResult {
  /** How many runs' stored events were removed. */
  readonly dropped: number;
}

/** Lets other work run between two removals; a synchronous SQLite log would otherwise hold the event loop throughout. */
const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

/**
 * Builds `RunLifecycle.dropStoredRuns`. A run counts as finished only when its newest stored event is
 * its `'end'`, so a running, interrupted or approval-waiting run is never a candidate. A run still in
 * memory is skipped too: it can be resumed or streamed. The limit is held to the retention window
 * for the same reason.
 * @complexity One indexed lookup per stored run, then one `drop()` per removed run.
 */
export function createDropStoredRunsMethod({ eventLog, runs, terminalRetentionMs }: { eventLog: EventLog; runs: ReadonlyMap<string, RunRecord>; terminalRetentionMs: number }) {
  return async function dropStoredRuns({ endedBefore }: { readonly endedBefore: number }): Promise<DropStoredRunsResult> {
    if (!Number.isFinite(endedBefore)) throw new RangeError(`dropStoredRuns: endedBefore must be a time in epoch milliseconds (got ${endedBefore}).`);
    if (eventLog.listRunIdsToRestore === undefined) {
      throw new Error('dropStoredRuns: this event log cannot tell which runs have finished (it has no listRunIdsToRestore), so nothing was removed.');
    }
    const limit = Math.min(endedBefore, Date.now() - terminalRetentionMs);
    // Every id first: a run that starts between the two reads is then in neither list or only the second.
    const all = await eventLog.listRunIds({});
    const kept = new Set(await eventLog.listRunIdsToRestore({ endedBefore: limit }));
    let dropped = 0;
    for (const runId of all) {
      // Checked again right before each removal, because runs come and go while this one waits.
      if (kept.has(runId) || runs.has(runId)) continue;
      await eventLog.drop({ runId });
      dropped += 1;
      await yieldToEventLoop();
    }
    return { dropped };
  };
}
