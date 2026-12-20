import { MissingDocumentEngineError } from '../base/optional-engine.js';
import { FileProcessingError, type FileOperationOptions, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';

import type { WriteBudget } from '../base/write-budget.js';
export { writeBudget } from '../base/write-budget.js';

export type InputBlock = string | Uint8Array | readonly string[];
const encoder = new TextEncoder();
const maxTableCells = 10_000;

function byteLength(part: string | Uint8Array): number {
  return typeof part === 'string' ? encoder.encode(part).byteLength : part.byteLength;
}

export function checkInputs({ inputs, budget }: { inputs: Iterable<InputBlock>; budget: WriteBudget }): void {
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
      bytes += byteLength(part);
      requireWithin({ count: bytes, max: budget.maxInputBytes, message: 'The source content exceeds the input byte limit.' });
    }
  }
}

export async function writeBounded(
  { mime, format, budget, encode }: { mime: string; format: string; budget: WriteBudget; encode: () => Promise<Uint8Array> },
  { signal }: FileOperationOptions = {},
): Promise<WrittenFile> {
  signal?.throwIfAborted();
  let bytes: Uint8Array;
  try {
    bytes = await encode();
  } catch (error) {
    signal?.throwIfAborted();
    // Keep install instructions visible through the encoder boundary.
    if (error instanceof FileProcessingError || error instanceof MissingDocumentEngineError) throw error;
    throw new FileProcessingError({ code: 'denied', cause: error, message: `The ${format} could not be encoded. Check that the source text, images or pages are valid.` });
  }
  signal?.throwIfAborted();
  requireWithin({ count: bytes.byteLength, max: budget.maxOutputBytes, message: `The encoded ${format} exceeds the output byte limit.` });
  return { mime, bytes };
}

export type EmbeddedImage = { readonly bytes: Uint8Array; readonly type: 'png' | 'jpeg' };
