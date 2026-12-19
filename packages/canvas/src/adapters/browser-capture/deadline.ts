import { ToolInputError } from '@jini-ai/core';

export interface CaptureDeadline {
  readonly signal: AbortSignal;
  check(): void;
  wait<T>(task: Promise<T>): Promise<T>;
  dispose(): void;
}

function waitFor<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    // Observe the original settlement even when cancellation won, because the rasterizer cannot be interrupted.
    void task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

export interface CaptureDeadlineOptions {
  readonly signal?: AbortSignal;
  /** Inspect, layout and other non-raster work keeps its own action-oriented timeout text. */
  readonly timeoutMessage?: string;
}

export function captureDeadline(timeoutMs: number, { signal: parentSignal, timeoutMessage }: CaptureDeadlineOptions = {}): CaptureDeadline {
  const controller = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
  const expiresAt = performance.now() + timeoutMs;
  const expire = (): void => controller.abort(new ToolInputError({
    message: timeoutMessage ?? 'The document took too long to capture. Capture a smaller region.',
  }));
  const timer = setTimeout(expire, timeoutMs);
  return {
    signal,
    check(): void {
      // Raster work can briefly block timers. A late image is stale even if the timer has not fired.
      if (performance.now() >= expiresAt) expire();
      signal.throwIfAborted();
    },
    wait: <T>(task: Promise<T>): Promise<T> => waitFor(task, signal),
    dispose: (): void => clearTimeout(timer),
  };
}
