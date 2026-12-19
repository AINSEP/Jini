import type { RunHandlers } from "../transport.js";

/** Report one error and supply the host's empty-transcript copy only after a started run. */
export function guardTerminalOutcome(
  { handlers, intentionalStop, copy }: { handlers: RunHandlers; intentionalStop: () => boolean; copy: { noReply: string } },
  _optional: Record<string, never> = {},
): RunHandlers {
  let errored = false;
  let sawEvent = false;
  let finished = false;
  const report = (error: Error): void => {
    if (errored || finished || intentionalStop()) return;
    errored = true;
    handlers.onError(error);
  };
  return {
    ...handlers,
    onEvent(event): void {
      if (finished) return;
      sawEvent = true;
      handlers.onEvent(event);
    },
    onError: report,
    onDone(final): void {
      if (finished) return;
      if (!errored && !sawEvent && final.length === 0) report(new Error(copy.noReply));
      finished = true;
      handlers.onDone(final);
    },
  };
}

/** An ordinary AG-UI finish succeeds unless the result records failure or cancellation. */
export function segmentResult(value: unknown) {
  const result = value as { reason?: unknown; status?: unknown } | undefined;
  const reason = result?.status ?? result?.reason;
  if (reason === "failed" || reason === "error") return "failed";
  if (reason === "cancelled" || reason === "canceled") return "canceled";
  return "succeeded";
}
