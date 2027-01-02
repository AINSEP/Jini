/** @file What the log file sinks do after a failed write: wait briefly, leave no torn line, try again. */
import { statSync, truncateSync } from "node:fs";
import { settleTracker } from "@jini-ai/core/errors/idioms";

/** How long a sink leaves the disk alone after a failed write. */
export const LOG_RETRY_WAIT_MS = 1_000;

/** One sink's failed state. It is over only once a write succeeds, not when the wait ends. */
export function createWriteRetry<Failure>() {
  let failure: Failure | undefined;
  let retryAt = 0;
  return {
    isHealthy: () => failure === undefined,
    /** The last failure while the sink must still wait, else undefined: a write may be tried. */
    waiting: (): Failure | undefined => (performance.now() < retryAt ? failure : undefined),
    failed(reason: Failure): void {
      failure = reason;
      retryAt = performance.now() + LOG_RETRY_WAIT_MS;
    },
    succeeded(): void { failure = undefined; },
  };
}

/** Cuts a file back to the whole records it held before a failed append. Rotating the torn file away
 * instead would use up one older file for every failed try. If the cut fails too, the next try reads
 * the file's end and rotates. Never lengthens a file. */
export function dropTornTail({ path, size }: { path: string; size: number }, _optional: Record<string, never> = {}): void {
  // The disk is already known to be failing. The next try starts from what is on it.
  settleTracker({ end: () => { if (statSync(path).size > size) truncateSync(path, size); } });
}
