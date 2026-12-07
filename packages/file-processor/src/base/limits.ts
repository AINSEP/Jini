import { FileProcessingError, type FileReadLimits } from './contracts.js';

const defaults: FileReadLimits = {
  maxInputBytes: 10 * 1024 * 1024,
  maxOutputBytes: 48 * 1024,
  maxLines: 200,
  maxRows: 100,
  maxPages: 10,
  maxSheets: 8,
  maxColumns: 128,
  maxExpandedBytes: 32 * 1024 * 1024,
};

export function resolveLimits(overrides: Partial<FileReadLimits>): FileReadLimits {
  const limits = { ...defaults, ...overrides };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new FileProcessingError({ code: 'denied', message: 'File read limits must be positive integers.' });
    }
  }
  return limits;
}

export function requireWithin({ count, max, message }: { count: number; max: number; message: string }): void {
  if (count > max) throw new FileProcessingError({ code: 'too_large', message });
}

export function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const offset = Number(cursor);
  if (!/^(0|[1-9][0-9]*)$/.test(cursor) || !Number.isSafeInteger(offset)) {
    throw new FileProcessingError({ code: 'denied', message: 'Use the nextCursor from the preceding file page.' });
  }
  return offset;
}

export function nextPage({ offset, returned, total }: { offset: number; returned: number; total: number }): { nextCursor?: string } {
  const next = offset + returned;
  return next < total ? { nextCursor: String(next) } : {};
}
