/** Shared options, errors and deadline handling for native URL screenshots. */
export interface RenderViewport {
  width: number;
  height: number;
  deviceScaleFactor?: number;
}

/** JavaScript preference for the hidden native capture window. */
export interface RenderResourcePolicy {
  javascript?: boolean;
}

export interface RenderOptions {
  viewport?: RenderViewport;
  timeoutMs?: number;
  signal?: AbortSignal;
  resourcePolicy?: RenderResourcePolicy;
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
    // No `if (settled) return` guard here (unlike the other three settling
    // sites below): every other path that can settle first (`onAbort`, both
    // `promise.then` handlers) calls `clearTimeout(timer)` as part of
    // settling, and a cleared `setTimeout` is guaranteed by the platform to
    // never invoke its callback — so this callback can only ever run while
    // `settled` is still `false`. Guarding it anyway would be dead code.
    const timer =
      timeoutMs == null
        ? null
          : setTimeout(() => {
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            reject(new RenderServiceError({ message: `render timed out after ${timeoutMs}ms`, code: 'timeout' }));
          }, timeoutMs);

    // No `if (settled) return` guard here either: every settling path (the
    // timer above and both `promise.then` handlers) removes this listener as
    // it settles, settling never happens synchronously inside an `abort`
    // dispatch, and the listener is `once` — so it can only run unsettled.
    const onAbort = () => {
      settled = true;
      if (timer != null) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new RenderServiceError({ message: 'render aborted', code: 'aborted' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        if (timer != null) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        if (timer != null) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
