/** Shared viewport, typed errors and deadlines for native URL capture. */
export interface RenderViewport {
  width: number;
  height: number;
  deviceScaleFactor?: number;
}

export interface RenderOptions {
  viewport?: RenderViewport;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type RenderServiceErrorCode = 'timeout' | 'aborted' | 'load-failed' | 'navigation-blocked' | 'not-implemented';

export class RenderServiceError extends Error {
  readonly code: RenderServiceErrorCode;

  constructor({ message, code }: { message: string; code: RenderServiceErrorCode }) {
    super(message);
    this.name = 'RenderServiceError';
    this.code = code;
  }
}

/**
 * Races a promise against a timeout and an optional `AbortSignal`,
 * normalizing both into `RenderServiceError`. Shared by every adapter so
 * the timeout/abort contract behaves identically regardless of backend.
 */
export async function withRenderTimeout<T>({ promise }: { promise: Promise<T> }, { timeoutMs, signal }: { timeoutMs?: number | undefined; signal?: AbortSignal | undefined } = {}): Promise<T> {
  if (signal?.aborted) throw new RenderServiceError({ message: 'render aborted before starting', code: 'aborted' });
  if (timeoutMs == null && signal == null) return promise;

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    // Every other settlement clears the timer, so its callback only runs while unsettled.
    const timer =
      timeoutMs == null
        ? null
          : setTimeout(() => {
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            reject(new RenderServiceError({ message: `render timed out after ${timeoutMs}ms`, code: 'timeout' }));
          }, timeoutMs);

    // Other settlements detach this once-only listener before it can run.
    const onAbort = () => {
      settled = true;
      if (timer != null) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new RenderServiceError({ message: 'render aborted', code: 'aborted' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      settled = true;
      if (timer != null) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    promise.then(
      (value) => {
        if (settled) return;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        cleanup();
        reject(error);
      },
    );
  });
}
