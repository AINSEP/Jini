import mammoth from 'mammoth';
import { FileProcessingError, type ExtractedContent, type FileExtractor, type FileOperationOptions, type FileReadLimits } from '../base/contracts.js';
import { pageText } from '../base/content.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
import { guardOfficeArchive } from './archive.js';
import { legacyText } from './legacy-word.js';

type WordInput = { bytes: Uint8Array; format: 'doc' | 'docx'; limits?: Partial<FileReadLimits> };

/** Read the entire body or refuse it. No page boundary or silent truncation. */
export async function readWordText({ bytes, format, limits }: WordInput, { signal }: FileOperationOptions = {}): Promise<string> {
  const budget = resolveLimits(limits ?? {});
  signal?.throwIfAborted();
  requireWithin({ count: bytes.length, max: budget.maxInputBytes, message: 'The Word file exceeds the input byte limit.' });
  try {
    if (format === 'doc') return await legacyText(Buffer.from(bytes), budget.maxOutputBytes, signal);
    const buffer = await guardOfficeArchive({ bytes, limits: budget, format }, { signal });
    // Raw text never renders HTML. The parser's default disallows external file access.
    const { value } = await mammoth.extractRawText({ buffer });
    signal?.throwIfAborted();
    requireWithin({ count: Buffer.byteLength(value), max: budget.maxOutputBytes, message: 'Word text exceeds the output byte limit.' });
    return value;
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', message: `Could not decode the ${format} Word document body.`, cause });
  }
}

export const docxExtractor: FileExtractor = {
  types: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/x-cfb', 'application/msword'],
  async extract({ bytes, limits }, { signal, cursor = 0 } = {}): Promise<ExtractedContent> {
    // The output cap applies per page here. Bound the intermediate body by the expansion budget.
    const format = bytes[0] === 0xd0 ? 'doc' : 'docx';
    const text = await readWordText({ bytes, format, limits: { ...limits, maxOutputBytes: limits.maxExpandedBytes } }, { signal });
    return pageText({ text, offset: cursor, limits });
  },
};
