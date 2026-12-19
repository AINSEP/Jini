import { FileProcessingError, type FileWriteLimits } from './contracts.js';

export type WriteBudget = Required<FileWriteLimits>;

const defaults: WriteBudget = {
  maxInputBytes: 16 * 1024 * 1024,
  maxOutputBytes: 24 * 1024 * 1024,
  maxPages: 100,
  maxSlides: 100,
  maxBlocks: 1000,
};
export function writeBudget(limits: FileWriteLimits): WriteBudget {
  const budget = { ...defaults, ...limits };
  for (const value of Object.values(budget)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new FileProcessingError({ code: 'denied', message: 'File write limits must be positive integers.' });
    }
  }
  return budget;
}
