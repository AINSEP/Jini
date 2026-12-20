import type { OfficeFile } from '../export.js';
import type { OfficeAbortSignal } from '../storage.js';
import { OfficeError } from './errors.js';

export function checkCancellation(signal: OfficeAbortSignal | undefined, operation: string): void {
  // Check before taking a byte snapshot or changing staged state.
  if (signal?.aborted) {
    throw new OfficeError('cancelled', `Office ${operation} was cancelled.`);
  }
}

export function copyFile(file: OfficeFile): OfficeFile {
  // Structured cloning alone retains shared backing memory for SharedArrayBuffer views.
  return { ...file, bytes: new Uint8Array(file.bytes) };
}
