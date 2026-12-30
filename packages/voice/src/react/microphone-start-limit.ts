/**
 * @file How long a hold waits for the microphone to open. A browser or driver that never answers
 * would otherwise leave the control on "Requesting microphone…" forever.
 *
 * Time spent on the browser's own permission question is not counted: where the Permissions API
 * reports the microphone as `"prompt"`, the clock waits for that answer and then starts in full.
 * Where the API is missing or rejects the `"microphone"` name, nothing here can tell a question
 * apart from a stuck device, so the limit counts from the start of the hold.
 */
import { orFallback } from "@jini-ai/core/errors/idioms";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createConsoleLogger } from "@jini-ai/core/primitives";

/** Default wait for the microphone to open. */
export const MICROPHONE_START_TIMEOUT_MS = 15_000;

// A longer delay overflows the browser timer and fires at once.
const MAX_BROWSER_TIMER_MS = 2 ** 31 - 1;

/** `Infinity` turns the limit off, keeping the unbounded wait available to a host that needs it. */
export function checkedStartTimeout({ startTimeoutMs }: { startTimeoutMs: number }): number {
  if (Number.isNaN(startTimeoutMs) || startTimeoutMs <= 0) {
    throw new RangeError(`startTimeoutMs must be a positive number of milliseconds, not ${startTimeoutMs}.`);
  }
  return startTimeoutMs === Infinity ? startTimeoutMs : Math.min(startTimeoutMs, MAX_BROWSER_TIMER_MS);
}

const logger = createConsoleLogger({ prefix: "[voice]" });

function logUnreadable({ error, step }: { error: unknown; step: string }): void {
  logger.warn({ message: `Could not ${step}` }, { meta: { failureClass: describeErrorForLog({ err: error }) } });
}

// Some browsers reject the name. That is the documented "cannot tell" case above.
function microphonePermission(): Promise<PermissionStatus | undefined> {
  return orFallback<PermissionStatus | undefined>({
    work: () => globalThis.navigator?.permissions?.query({ name: "microphone" as PermissionName }),
    fallback: undefined,
    step: "read the microphone permission",
  }, { observe: logUnreadable });
}

/** Starts the clock. Call the returned function once the microphone opened or the hold ended. */
export function startMicrophoneLimit({ ms, onExpire }: { ms: number; onExpire: () => void }): () => void {
  if (ms === Infinity) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let permission: PermissionStatus | undefined;
  let stopped = false;

  function stop(): void {
    stopped = true;
    clearTimeout(timer);
    permission?.removeEventListener("change", count);
  }
  function count(): void {
    clearTimeout(timer);
    if (permission?.state === "prompt") return;
    timer = setTimeout(() => {
      stop();
      onExpire();
    }, ms);
  }

  count();
  void microphonePermission().then((found) => {
    if (stopped || found?.state !== "prompt") return;
    permission = found;
    found.addEventListener("change", count);
    count();
  });
  return stop;
}
