import { FileProcessingError, type FileOperationOptions, type FileWriteLimits, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';

type Budget = Required<FileWriteLimits>;
export type InputBlock = string | Uint8Array | readonly string[];

const defaults: Budget = {
  maxInputBytes: 16 * 1024 * 1024,
  maxOutputBytes: 24 * 1024 * 1024,
  maxPages: 100,
  maxSlides: 100,
  maxBlocks: 1000,
};
const maxTableCells = 10_000;

export function writeBudget(limits: FileWriteLimits): Budget {
  const budget = { ...defaults, ...limits };
  for (const value of Object.values(budget)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new FileProcessingError({ code: 'denied', message: 'File write limits must be positive integers.' });
    }
  }
  return budget;
}

export function checkInputs({ inputs, budget }: { inputs: Iterable<InputBlock>; budget: Budget }): void {
  let count = 0;
  let cells = 0;
  let bytes = 0;
  for (const input of inputs) {
    count++;
    requireWithin({ count, max: budget.maxBlocks, message: 'The document contains too many text or image blocks.' });
    // A table row consumes one block, but every cell still contributes to its byte cost.
    const isTableRow = typeof input !== 'string' && !('byteLength' in input);
    // Empty cells cost no text bytes but still allocate Word elements during encoding.
    if (isTableRow) {
      cells += input.length;
      requireWithin({ count: cells, max: maxTableCells, message: 'The Word document contains too many table cells.' });
    }
    for (const part of isTableRow ? input : [input]) {
      bytes += Buffer.byteLength(part);
      requireWithin({ count: bytes, max: budget.maxInputBytes, message: 'The source content exceeds the input byte limit.' });
    }
  }
}

export async function writeBounded(
  { mime, format, budget, encode }: { mime: string; format: string; budget: Budget; encode: () => Promise<Uint8Array> },
  { signal }: FileOperationOptions = {},
): Promise<WrittenFile> {
  signal?.throwIfAborted();
  let bytes: Uint8Array;
  try {
    bytes = await encode();
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof FileProcessingError) throw error;
    throw new FileProcessingError({ code: 'denied', cause: error, message: `The ${format} could not be encoded. Check that the source text, images or pages are valid.` });
  }
  signal?.throwIfAborted();
  requireWithin({ count: bytes.byteLength, max: budget.maxOutputBytes, message: `The encoded ${format} exceeds the output byte limit.` });
  return { mime, bytes };
}

export type EmbeddedImage = { readonly bytes: Uint8Array; readonly type: 'png' | 'jpeg' };
