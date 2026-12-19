import { FileProcessingError, type ExtractedContent, type FileExtractor, type FileOperationOptions, type FileReadLimits } from '../base/contracts.js';
import { pageText } from '../base/content.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
import { guardOfficeArchive, inspectOfficeArchive } from '../base/office-archive.js';
import { isolatedWordText } from './legacy-word.js';
import { cleanDocxHtml } from './docx-html.js';
import { convertRichDocx } from './docx-rich.js';

/** Check declared ZIP sizes without decompressing Word parts. Readers still verify payloads. */
export const preflightDocxArchive = inspectOfficeArchive;

type WordInput = { bytes: Uint8Array; format: 'doc' | 'docx'; limits?: Partial<FileReadLimits> };

/** Read the entire body or refuse it. No page boundary or silent truncation. */
export async function readWordText(
  { bytes, format, limits, docxText = 'mammoth' }: WordInput & { docxText?: 'mammoth' | 'word-extractor' },
  { signal }: FileOperationOptions = {},
): Promise<string> {
  const budget = resolveLimits(limits ?? {});
  signal?.throwIfAborted();
  requireWithin({ count: bytes.length, max: budget.maxInputBytes, message: 'The Word file exceeds the input byte limit.' });
  try {
    const prepared = prepareWordBytes({ bytes, format, limits: budget }, { signal });
    // Keep the legacy worker startup synchronous so its deadline starts immediately.
    const buffer = Buffer.isBuffer(prepared) ? prepared : await prepared;
    signal?.throwIfAborted();
    return await isolatedWordText({ bytes: buffer, maximum: budget.maxOutputBytes, parser: wordParser(format, docxText) }, signal);
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', message: `Could not decode the ${format} Word document body.`, cause });
  }
}

function prepareWordBytes(
  { bytes, format, limits }: WordInput,
  options: FileOperationOptions,
): Buffer | Promise<Buffer> {
  // OLE has a separate header guard in the isolated parser launcher.
  if (format === 'doc') return Buffer.from(bytes);
  return guardOfficeArchive({ bytes, format, ...(limits && { limits }) }, options);
}

function wordParser(format: WordInput['format'], docxText: 'mammoth' | 'word-extractor') {
  return format === 'docx' && docxText === 'mammoth' ? 'mammoth' : format;
}

/** Import a bounded, sanitized HTML fragment for an editor. Linked media and embedded style maps are disabled. */
export async function readDocxHtml({ bytes, limits }: Omit<WordInput, 'format'>, { signal }: FileOperationOptions = {}): Promise<string> {
  const budget = resolveLimits(limits ?? {});
  const buffer = await guardOfficeArchive({ bytes, limits: budget, format: 'docx' }, { signal });
  try {
    const { source, generatedStyles } = await convertRichDocx({ buffer, maxOutputBytes: budget.maxOutputBytes }, { signal });
    signal?.throwIfAborted();
    requireWithin({ count: Buffer.byteLength(source), max: budget.maxOutputBytes, message: 'Word HTML exceeds the output byte limit.' });
    const result = cleanDocxHtml({ source, generatedStyles, externalLinks: true });
    requireWithin({ count: Buffer.byteLength(result), max: budget.maxOutputBytes, message: 'Word HTML exceeds the output byte limit.' });
    return result;
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', message: 'Could not convert the Word document to HTML.', cause });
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
