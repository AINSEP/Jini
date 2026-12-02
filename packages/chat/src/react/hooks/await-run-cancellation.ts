import type { ChatTransport } from '../../core/transport.js';
import { isTerminalRunStatus } from '../../core/messages.js';

/** Bounds host I/O without losing the late-acceptance cleanup attached to the underlying work. */
function boundedCancellation({ work, timeoutMs }: {
  work: (signal: AbortSignal) => Promise<void>; timeoutMs: number;
}, _options = {}): Promise<void> {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Timed out waiting for the current reply to stop. Retry Send now.'));
    }, timeoutMs);
    work(controller.signal).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function confirmStoppedRun({ transport, runId, signal }: {
  transport: ChatTransport; runId: string; signal: AbortSignal;
}, _options = {}): Promise<void> {
  let trackable = transport.requiresTerminalConfirmation?.(runId) ?? false;
  while (!signal.aborted) {
    const status = await transport.fetchRunStatus(runId);
    if (isTerminalRunStatus({ status: status ?? undefined })) return;
    // Stream-only transports have no persisted status. Daemon adapters explicitly require one,
    // so an unavailable/unknown daemon response can never stand in for a terminal receipt.
    trackable ||= status !== null;
    if (status === null && !trackable) return;
    if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 50));
  }
}

/** One target per run: concurrent waits and retries share a successful stop request. */
export function createAwaitableRunCancellation({ transport, acceptance }: {
  transport: ChatTransport; acceptance: Promise<{ runId: string } | null>;
}, { timeoutMs = 15_000 }: { timeoutMs?: number } = {}) {
  let stopped: Promise<void> | undefined;
  const stop = (runId: string) => {
    stopped ??= Promise.resolve().then(() => transport.stopRun(runId)).catch(error => {
      stopped = undefined;
      throw error;
    });
    return stopped;
  };
  return () => boundedCancellation({ timeoutMs, work: async signal => {
    const accepted = await acceptance;
    if (accepted === null) return;
    // Even after the caller's deadline, a late acknowledgement still owns a run to stop.
    await stop(accepted.runId);
    if (!signal.aborted) await confirmStoppedRun({ transport, runId: accepted.runId, signal });
  } });
}

export function createRunAcceptance(_required: Record<string, never>, _options = {}) {
  let resolve!: (accepted: { runId: string } | null) => void;
  const promise = new Promise<{ runId: string } | null>(accept => { resolve = accept; });
  return { promise, resolve };
}
