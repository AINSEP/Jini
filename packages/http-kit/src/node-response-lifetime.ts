import type { ServerResponse } from 'node:http';

/** A single completion signal for a response, even when Node emits both finish and close. */
export function bindNodeResponseLifetime(
  { out }: { out: ServerResponse },
  { onDone }: { onDone?: () => void } = {},
): { signal: AbortSignal; dispose(): void } {
  // A client that hangs up aborts `request.signal`, which is how a handler or stream notices.
  // Observe response close: request close can fire when a POST body finishes while its response is still streaming. A normally finished response does not abort the signal.
  const abort = new AbortController();
  const dispose = (): void => {
    out.off('finish', finish);
    out.off('close', close);
  };
  const finish = (): void => {
    dispose();
    onDone?.();
  };
  const close = (): void => {
    const interrupted = !out.writableFinished;
    finish();
    if (interrupted) abort.abort();
  };
  out.once('finish', finish);
  out.once('close', close);
  if (out.destroyed) close();
  return { signal: abort.signal, dispose };
}
