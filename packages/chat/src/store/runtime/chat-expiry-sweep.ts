import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { ChatHistoryMaintenance } from "../ports.js";
import { ChatStoreError } from "../errors.js";

/**
 * @file Retention for chat history: deletes every conversation whose `expires_at` has passed.
 *
 * This is the one chat operation that legitimately spans owners (`tenant-scope.ts`'s doc), so it
 * lives here, on the raw chat kernel, and never in a scoped store. Only guest chats carry an
 * host-assigned `expires_at`; a NULL one never expires. Messages, agent sessions and tool
 * approvals go with each conversation through `ON DELETE CASCADE`.
 */

/** How often {@link startChatExpirySweep} re-runs after its boot pass: hourly. */
export const CHAT_EXPIRY_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Deletes every conversation that expired at or before `now`.
 *
 * @param store the chat kernel, or the open `chat.db` handle whose kernel to use.
 * @returns how many conversations were deleted.
 * @complexity One bounded DELETE per 500 expired parents, plus the final partial/empty batch.
 */
export async function sweepExpiredChats(
  { maintenance }: { maintenance: ChatHistoryMaintenance },
  { now = Date.now() }: { now?: number } = {},
): Promise<number> {
  let total = 0;
  let deleted: number;
  try {
    do {
      deleted = await maintenance.sweepExpired({ now }, { limit: 500 });
      total += deleted;
    } while (deleted === 500);
  } catch (error) {
    // Preserve the host timer's existing onError collaborator and retry behavior.
    if (error instanceof ChatStoreError && error.cause !== undefined) throw error.cause;
    throw error;
  }
  return total;
}

/**
 * Runs {@link sweepExpiredChats} once now and then every `intervalMs`, until the returned stop
 * function is called. The timer is `unref`'d so it never keeps the process alive. A failed pass is
 * reported through `onError` and the next pass still runs. A tick that fires while a pass is still
 * running is skipped, so passes never overlap.
 *
 * History compaction: when `maintenance.compactFinishedRuns` is present (the default of
 * `createChatMaintenanceForKernel`, unless the host passed `historyCompaction: false`), the first
 * pass also compacts finished chats after its sweep. It runs once per process: a failure is
 * reported through `onError` and retried on the next pass, and a finished compaction is not
 * repeated. Each row over 4,096 characters is read once, one row at a time.
 *
 * @returns `stop`: clears the timer, stops a compaction in flight before its next row, and
 *   resolves once the pass in flight (if any) has finished, so the store can be closed right after
 *   it. Safe to call more than once.
 */
export function startChatExpirySweep(
  { maintenance }: { maintenance: ChatHistoryMaintenance },
  options: {
    readonly intervalMs?: number;
    readonly now?: () => number;
    readonly onError?: (error: unknown) => void;
  } = {}
): () => Promise<void> {
  const { intervalMs = CHAT_EXPIRY_SWEEP_INTERVAL_MS, now = Date.now } = options;
  const onError = options.onError ?? warnWith({ message: '[chat-expiry-sweep] sweep failed:' });
  let active: Promise<void> | undefined;
  const compaction = compactOnce({
    maintenance,
    onError: options.onError ?? warnWith({ message: '[chat-expiry-sweep] history compaction failed:' }),
  });
  const pass = (): void => {
    if (active !== undefined) return;
    active = sweepExpiredChats({ maintenance }, { now: now() })
      .then(() => undefined, onError)
      .then(compaction.run)
      .finally(() => {
        active = undefined;
      });
  };
  pass();
  const timer = setInterval(pass, intervalMs);
  timer.unref();
  return async () => {
    clearInterval(timer);
    compaction.stop();
    await active;
  };
}

function warnWith({ message }: { message: string }) {
  return (error: unknown) => { createConsoleLogger({ prefix: '' }).warn({ message }, { error }); };
}

/** The once-per-process history compaction of {@link startChatExpirySweep}: absent maintenance
 * support makes `run` a no-op; a failure leaves it pending for the next pass. */
function compactOnce({ maintenance, onError }: { maintenance: ChatHistoryMaintenance; onError: (error: unknown) => void }) {
  const stopping = new AbortController();
  let done = maintenance.compactFinishedRuns === undefined;
  return {
    run: async (): Promise<void> => {
      if (done || stopping.signal.aborted) return;
      try {
        await maintenance.compactFinishedRuns?.({}, { signal: stopping.signal });
        // A pass cut short by stop() did not finish; the process is stopping anyway.
        done = !stopping.signal.aborted;
      } catch (error) {
        onError(error);
      }
    },
    stop: () => stopping.abort(),
  };
}
