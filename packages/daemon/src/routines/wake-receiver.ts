import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";

/** The `process`-like parent channel (`process.on('message')`/`process.off('message')`). */
export interface RoutineWakeChannel {
  on: (event: "message", listener: (message: unknown) => void) => unknown;
  off: (event: "message", listener: (message: unknown) => void) => unknown;
}

type RoutineWakeReceiverLogEntry = Readonly<{ event: "routine-wake-reconcile-failed"; error: string }>;

/**
 * Listens on `channel` for the exact reconcile message and routes it to `reconcile`. A rejection
 * or synchronous throw is logged, never rethrown: an uncaught error in a `message` listener would
 * crash the running host over a hint it can safely miss.
 * @param channel the parent channel; undefined when the child was not spawned with `ipc`.
 * @returns a dispose that removes the listener (a no-op when nothing was installed).
 * @complexity O(1) per message.
 */
export function installRoutineWakeReceiver(
  { channel, reconcile, eligible, matches, log }: {
    channel: RoutineWakeChannel | undefined;
    reconcile: (input: { reason: "wake" }, optional: Record<string, never>) => Promise<unknown>;
    eligible: boolean;
    matches: (required: { value: unknown }) => boolean;
    /** The running host's diagnostic logger, injected (required) so a failure lands where the host logs. */
    log?: (entry: RoutineWakeReceiverLogEntry) => void;
  },
  { onError }: { onError?: (required: { error: unknown }) => void } = {},
): () => void {
  if (!eligible || channel === undefined) return () => {};
  const onMessage = (message: unknown): void => {
    if (!matches({ value: message })) return;
    const fail = (error: unknown): void => {
      try {
        if (onError) onError({ error });
        else log?.({ event: "routine-wake-reconcile-failed", error: describeErrorForLog({ err: error }) });
      } catch { /* A hint must never crash the running host through its reporting callback. */ }
    };
    try {
      void reconcile({ reason: "wake" }, {}).catch(fail);
    } catch (error) {
      fail(error);
    }
  };
  channel.on("message", onMessage);
  return () => { channel.off("message", onMessage); };
}
