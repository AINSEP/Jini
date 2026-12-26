const messages = {
  BUSY: 'The file extraction queue is full.',
  TIMEOUT: 'File extraction exceeded the time limit.',
  ABORTED: 'File extraction was cancelled.',
  CRASHED: 'The file extraction process failed.',
  OOM: 'The file extraction process ran out of memory.',
};

export class IsolatedFileReaderError extends Error {
  readonly code: keyof typeof messages;
  constructor(code: keyof typeof messages) {
    super(messages[code]);
    this.code = code;
    this.name = 'IsolatedFileReaderError';
  }
}

type Job<T> = (signal: AbortSignal) => Promise<T>;

export function createQueue(maxConcurrent: number, timeoutMs: number, maxQueued: number) {
  const waiting = new Set<() => void>();
  let active = 0;

  function drain() {
    // Set iteration preserves arrival order while allowing queued cancellations to unlink immediately.
    for (const start of waiting) {
      if (active >= maxConcurrent) break;
      waiting.delete(start);
      active++;
      start();
    }
  }

  return function enqueue<T>(job: Job<T>, signal?: AbortSignal): Promise<T> {
    // A cancelled request must never call the host, even when capacity is available.
    if (signal?.aborted) return Promise.reject(new IsolatedFileReaderError('ABORTED'));
    if (active >= maxConcurrent && waiting.size >= maxQueued) {
      return Promise.reject(new IsolatedFileReaderError('BUSY'));
    }
    const controller = new AbortController();
    const expire = () => controller.abort(new IsolatedFileReaderError('TIMEOUT'));
    let timer: NodeJS.Timeout | undefined;
    let start: () => void;
    const cancel = () => {
      // Shared aborts can also free a slot. Unlink now, before any promise cleanup drains the queue.
      waiting.delete(start);
      controller.abort(new IsolatedFileReaderError('ABORTED'));
    };
    return new Promise<T>((resolve, reject) => {
      start = () => {
        // Charge host opening and parser time, but not time waiting for a free slot.
        timer = setTimeout(expire, timeoutMs);
        job(controller.signal).then(resolve, reject);
      };
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
      signal?.addEventListener('abort', cancel, { once: true });
      waiting.add(start);
      drain();
    }).finally(() => {
      signal?.removeEventListener('abort', cancel);
      // Only started jobs own a slot.
      if (timer !== undefined) {
        clearTimeout(timer);
        active--;
        drain();
      }
    });
  };
}
