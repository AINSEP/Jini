import { BrokerRefusal, publicRefusal } from './model-broker-errors.js';

export interface Lifetime {
  readonly signal: AbortSignal;
  run<T>(operation: () => Promise<T>): Promise<T>;
  abort(error: BrokerRefusal): void;
  expireIn(ms: number): void;
  monitor(check: () => Promise<void>, periodMs: number): void;
  close(): void;
}

export function untilAbort<T>({ signal, operation }: { signal: AbortSignal; operation: () => Promise<T> }): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason);
    const cleanup = (): void => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    // Also handle operations that reject after cancellation so no host rejection escapes unobserved.
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    }).then(
      value => { cleanup(); resolve(value); },
      error => { cleanup(); reject(error); },
    );
  });
}

function poll({ check, periodMs, fail }: {
  check: () => Promise<void>; periodMs: number; fail: (error: BrokerRefusal) => void;
}): NodeJS.Timeout {
  let running = false;
  return setInterval(() => {
    if (running) return;
    running = true;
    void check().catch(error => {
      fail(publicRefusal({ error, fallback: 'denied' }));
    }).finally(() => { running = false; });
  }, periodMs);
}

export function createLifetime({ client, deadlineMs }: { client: AbortSignal; deadlineMs: number }): Lifetime {
  const controller = new AbortController();
  const { signal } = controller;
  let expiry: NodeJS.Timeout | undefined;
  let interval: NodeJS.Timeout | undefined;
  const abort = (error: BrokerRefusal): void => controller.abort(error);
  const disconnect = (): void => abort(new BrokerRefusal({ reason: 'disconnect' }));
  const deadline = setTimeout(() => abort(new BrokerRefusal({ reason: 'deadline' })), deadlineMs);
  const close = (): void => {
    clearTimeout(deadline);
    clearTimeout(expiry);
    clearInterval(interval);
    client.removeEventListener('abort', disconnect);
    signal.removeEventListener('abort', close);
  };
  signal.addEventListener('abort', close, { once: true });
  if (client.aborted) disconnect();
  else client.addEventListener('abort', disconnect, { once: true });
  return {
    signal, abort, close,
    run: operation => untilAbort({ signal, operation }),
    expireIn(ms) {
      // The total deadline wins if this grant lives longer. Clamp the timer to Node's range.
      expiry = setTimeout(() => abort(new BrokerRefusal({ reason: 'denied' })), Math.min(ms, deadlineMs));
    },
    monitor(check, periodMs) { interval = poll({ check, periodMs, fail: abort }); },
  };
}
