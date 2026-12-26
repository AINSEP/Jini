import { FileProcessingError, type AttachmentReader, type FileAttachment, type FileOperationOptions } from '../base/contracts.js';
import { checkAttachmentName, combineDenyRules } from '../base/guards.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
import type { IsolatedFileResult } from './extract.js';
import { runWorker, type Spawn } from './process.js';
import { createQueue } from './queue.js';

export { IsolatedFileReaderError } from './queue.js';
export type { IsolatedFileResult } from './extract.js';

type ApprovedFile = FileAttachment & { readonly size: number; readonly mime: string };

export interface IsolatedFileReaderOptions {
  openApprovedBytes(handle: string, options: { maxBytes: number }): ApprovedFile | Promise<ApprovedFile>;
  readonly maxConcurrent?: number;
  /** Waiting requests beyond this limit fail with BUSY. Defaults to 64. */
  readonly maxQueued?: number;
  readonly timeoutMs?: number;
  readonly maxOldSpaceMb?: number;
  readonly spawn?: Spawn;
}

export interface IsolatedFileReader extends AttachmentReader {
  read(request: { handle: string }, options?: FileOperationOptions): Promise<IsolatedFileResult>;
}

function validate(value: number, name: string) {
  // Node silently converts overflowing timer delays to one millisecond.
  if (!Number.isSafeInteger(value) || value < 1 || value > 0x7fffffff) {
    throw new RangeError(`${name} must be a positive 32-bit integer.`);
  }
}

export function createIsolatedFileReader({
  openApprovedBytes, maxConcurrent = 2, maxQueued = 64, timeoutMs = 30_000, maxOldSpaceMb = 256, spawn,
}: IsolatedFileReaderOptions): IsolatedFileReader {
  validate(maxConcurrent, 'maxConcurrent');
  validate(maxQueued, 'maxQueued');
  validate(timeoutMs, 'timeoutMs');
  validate(maxOldSpaceMb, 'maxOldSpaceMb');
  const enqueue = createQueue(maxConcurrent, timeoutMs, maxQueued);
  const { maxInputBytes } = resolveLimits({});

  async function open(handle: string, maxBytes: number, signal: AbortSignal) {
    const { bytes, size, mime, name } = await openApprovedBytes(handle, { maxBytes });
    // The host may finish opening after cancellation. Never launch a late worker.
    signal.throwIfAborted();
    // Reject host paths before IPC, even when supplied as display names.
    const refusal = checkAttachmentName({ name, denyRules: combineDenyRules() });
    if (refusal) throw new FileProcessingError(refusal);
    requireWithin({ count: bytes.byteLength, max: maxBytes, message: 'The file exceeds the input byte limit.' });
    requireWithin({ count: size, max: maxBytes, message: 'The file exceeds the input byte limit.' });
    // Copy only the approved view. A pooled Buffer may share storage with unrelated host data.
    return { bytes: new Uint8Array(bytes), mime, name };
  }

  return {
    resolveAttachment: ({ id, maxBytes }, options) =>
      enqueue(signal => open(id, Math.min(maxBytes, maxInputBytes), signal), options?.signal),
    read: ({ handle }, options) => enqueue(async signal => {
      const file = await open(handle, maxInputBytes, signal);
      signal.throwIfAborted();
      return runWorker(file, signal, maxOldSpaceMb, spawn);
    }, options?.signal),
  };
}
