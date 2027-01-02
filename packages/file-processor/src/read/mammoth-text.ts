import { Worker } from 'node:worker_threads';

/** Largest Word file read as text, and the largest text it may produce, in bytes. */
export const WORD_TEXT_LIMITS = { maxInputBytes: 64 * 1024 * 1024, maxTextBytes: 128 * 1024 * 1024 } as const;
const TIME_LIMIT_MS = 12_000;
const HEAP_LIMIT_MB = 96;

/** A Word parse that was stopped rather than failed. `limit` is false when the parser ended without an answer. */
export class WordWorkerRefusal extends Error {
  readonly limit: boolean;
  constructor({ message, limit }: { message: string; limit: boolean }, options?: ErrorOptions) {
    super(message, options);
    this.name = 'WordWorkerRefusal';
    this.limit = limit;
  }
}

function workerFailure(cause: Error & { code?: string }, label: string): Error {
  // An exhausted V8 heap is a resource refusal, even when the OLE byte count is small.
  return cause.code === 'ERR_WORKER_OUT_OF_MEMORY'
    ? new WordWorkerRefusal({ message: `${label} extraction exceeded its memory limit.`, limit: true }, { cause }) : cause;
}

/**
 * Run one Word parser in a worker with a deadline and its own heap, and return the text it posts.
 * A null reply means the worker avoided sending an oversized string.
 */
export async function runWordWorker(
  { worker: path, workerData, label }: { worker: URL; workerData: Record<string, unknown>; label: string },
  signal?: AbortSignal,
): Promise<string> {
  // Cyclic allocation chains can stall synchronous OLE parsers. Bound their lifetime and heap.
  const worker = new Worker(path, { workerData, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: HEAP_LIMIT_MB } });
  const stop = () => { void worker.terminate(); };
  signal?.addEventListener('abort', stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = await new Promise<string | null>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new WordWorkerRefusal({ message: `${label} extraction exceeded its time limit.`, limit: true }));
        stop();
      }, TIME_LIMIT_MS);
      worker.once('message', resolve);
      worker.once('error', (cause: Error) => reject(workerFailure(cause, label)));
      worker.once('exit', () => reject(new WordWorkerRefusal({ message: `${label} extraction stopped before returning text.`, limit: false })));
    });
    signal?.throwIfAborted();
    if (text === null) throw new WordWorkerRefusal({ message: `${label} text exceeds the output byte limit.`, limit: true });
    return text;
  } catch (cause) {
    // Stopping the worker on cancellation ends it early; report the caller's reason, not that.
    signal?.throwIfAborted();
    throw cause;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    stop();
  }
}

/** Mammoth's raw text of a verified DOCX, read in {@link runWordWorker}. */
export function mammothText(
  { bytes, maximum, maxCharacters }: { bytes: Buffer; maximum: number; maxCharacters?: number | undefined }, signal?: AbortSignal,
): Promise<string> {
  const worker = new URL(import.meta.url.endsWith('.ts') ? './mammoth-text-worker.ts' : './mammoth-text-worker.js', import.meta.url);
  return runWordWorker({ worker, workerData: { bytes, maximum, maxCharacters }, label: 'Word' }, signal);
}
