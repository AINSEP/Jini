import type { Worker } from 'node:worker_threads';
import type { CanvasSignal } from '../../ports.js';
import type { CanvasPathOpsPort } from '../../vector/ports.js';
import { launch, PaperPathError, type Reply, type Request } from './worker.js';

function failed(cause?: unknown): PaperPathError {
  return new PaperPathError('canvas.port.failed', 'Paper could not complete path geometry. Install paper@1.0.0-rc.2 and check the Node runtime.', { cause });
}

function waitForResult(worker: Worker, signal: CanvasSignal | undefined, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout>;
  let abort: () => void;
  const reply = new Promise<Reply>((resolve, reject) => {
    abort = () => reject(signal?.reason);
    worker.once('message', resolve);
    worker.once('error', cause => reject(failed(cause)));
    // Even a clean exit without a reply leaves the operation incomplete.
    worker.once('exit', () => reject(failed()));
    timer = setTimeout(() => reject(new PaperPathError('canvas.vector.timeout',
      `Path calculation exceeded ${timeoutMs} ms. Simplify the paths.`)), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
  });
  return reply.finally(async () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    await worker.terminate();
  });
}

async function run(request: Request, signal: CanvasSignal | undefined, timeoutMs: number) {
  signal?.throwIfAborted();
  let worker: Worker;
  try {
    worker = launch(request);
  } catch (cause) {
    throw failed(cause);
  }
  const reply = await waitForResult(worker, signal, timeoutMs);
  signal?.throwIfAborted();
  // Worker errors cross the boundary as plain data so their codes survive cloning.
  if ('code' in reply) throw new PaperPathError(reply.code, reply.message);
  return reply;
}

/** Headless path geometry with a fresh, disposable worker per operation. */
export function createPaperPathOps(optional: { readonly timeoutMs?: number } = {}): CanvasPathOpsPort {
  const timeoutMs = optional.timeoutMs ?? 2_000;
  // Node silently clamps out-of-range timers to 1 ms.
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new PaperPathError('canvas.input.field', 'timeoutMs must be an integer from 1 to 2147483647.');
  }
  return {
    normalize: (required, options) => run({ kind: 'normalize', input: required }, options?.signal, timeoutMs),
    combine: (required, options) => run({ kind: 'combine', input: required }, options?.signal, timeoutMs),
  };
}
