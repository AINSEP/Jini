import { convertVerifiedDocxEquations } from './docx-equations.js';
import { FileProcessingError, type ExtractedContent, type FileExtractor, type FileOperationOptions, type FileReadLimits } from '../base/contracts.js';
import { pageText } from '../base/content.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
import { guardOfficeArchive, inspectOfficeArchive } from '../base/office-archive.js';
import { isolatedWordText } from './legacy-word.js';
import { cleanDocxHtml, type DocxHtmlStructureLimits } from './docx-html.js';
import { loadEngine, MissingDocumentEngineError } from '../base/optional-engine.js';

/** Check declared ZIP sizes without decompressing Word parts. Readers still verify payloads. */
export const preflightDocxArchive = inspectOfficeArchive;

type WordInput = { bytes: Uint8Array; format: 'doc' | 'docx'; limits?: Partial<FileReadLimits> };

/** Read the entire body or refuse it. No page boundary or silent truncation. */
export async function readWordText(
  { bytes, format, limits, docxText = 'mammoth', maxCharacters }: WordInput & { docxText?: 'mammoth' | 'word-extractor'; maxCharacters?: number },
  { signal }: FileOperationOptions = {},
): Promise<string> {
  const budget = resolveLimits(limits ?? {});
  signal?.throwIfAborted();
  validateCharacterLimit(maxCharacters);
  requireWithin({ count: bytes.length, max: budget.maxInputBytes, message: 'The Word file exceeds the input byte limit.' });
  try {
    const prepared = prepareWordBytes({ bytes, format, limits: budget }, { signal });
    // Keep the legacy worker startup synchronous so its deadline starts immediately.
    const buffer = Buffer.isBuffer(prepared) ? prepared : await prepared;
    signal?.throwIfAborted();
    return await isolatedWordText({ bytes: buffer, maximum: budget.maxOutputBytes, maxCharacters, parser: wordParser(format, docxText) }, signal);
  } catch (cause) {
    signal?.throwIfAborted();
    throw wordReadError(format, cause);
  }
}

function wordReadError(format: WordInput['format'], cause: unknown): Error {
  // Keep install instructions and typed parser limits visible through the worker boundary.
  if (cause instanceof FileProcessingError || cause instanceof MissingDocumentEngineError) return cause;
  return new FileProcessingError({ code: 'denied', message: `Could not decode the ${format} Word document body.`, cause });
}

function validateCharacterLimit(limit: number | undefined): void {
  // An invalid character limit could otherwise silently disable the worker check.
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new FileProcessingError({ code: 'denied', message: 'The Word character limit must be a positive integer.' });
  }
}

function prepareWordBytes(
  { bytes, format, limits }: WordInput,
  options: FileOperationOptions,
): Buffer | Promise<Buffer> {
  // OLE has a separate header guard in the isolated parser launcher.
  if (format === 'doc') return Buffer.from(bytes);
  return guardOfficeArchive({ bytes, format, ...(limits && { limits }) }, options).then(checked => {
    // The archive guard writes uncompressed entries. Most documents need no second ZIP read.
    return checked.includes('oMath') ? convertVerifiedDocxEquations({ bytes: checked }) : checked;
  });
}

function wordParser(format: WordInput['format'], docxText: 'mammoth' | 'word-extractor') {
  return format === 'docx' && docxText === 'mammoth' ? 'mammoth' : format;
}

export interface DocxHtmlReadOptions extends DocxHtmlStructureLimits {
  /** Let the editor decode images declared as PNG, JPEG, GIF, or WebP. Signature checks are the default. */
  readonly rasterValidation?: 'signature' | 'declared-type';
  readonly maxRunStyles?: number;
  readonly preservePageBreaks?: boolean;
  /** Optional editor limit measured in UTF-16 code units. */
  readonly maxHtmlCharacters?: number;
}

function checkHtmlLimits(options: DocxHtmlReadOptions): void {
  const { maxNodes, maxSiblings, maxTableCells, maxRunStyles, maxHtmlCharacters } = options;
  for (const limit of [maxNodes, maxSiblings, maxTableCells, maxRunStyles, maxHtmlCharacters]) {
    // Only supplied limits override the defaults. Invalid caps must never disable the budget.
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
      throw new FileProcessingError({ code: 'denied', message: 'Word HTML limits must be positive integers.' });
    }
  }
}

function checkHtmlSize(html: string, limits: { maxHtmlCharacters: number; maxOutputBytes: number }): void {
  requireWithin({ count: html.length, max: limits.maxHtmlCharacters, message: 'Word HTML exceeds the character limit.' });
  requireWithin({ count: Buffer.byteLength(html), max: limits.maxOutputBytes, message: 'Word HTML exceeds the output byte limit.' });
}

/** Import a bounded, sanitized HTML fragment for an editor. Linked media and embedded style maps are disabled. */
export async function readDocxHtml(
  { bytes, limits, html = {} }: Omit<WordInput, 'format'> & { html?: DocxHtmlReadOptions },
  { signal }: FileOperationOptions = {},
): Promise<string> {
  checkHtmlLimits(html);
  const { rasterValidation = 'signature', maxRunStyles = 256 } = html;
  const maxHtmlCharacters = html.maxHtmlCharacters ?? Number.MAX_SAFE_INTEGER;
  const preservePageBreaks = Boolean(html.preservePageBreaks);
  const budget = resolveLimits(limits ?? {});
  const buffer = await prepareWordBytes({ bytes, limits: budget, format: 'docx' }, { signal });
  const { convertRichDocx } = await loadEngine(() => import('./docx-rich.js'), 'mammoth');
  try {
    const { source, generatedStyles } = await convertRichDocx({ buffer, maxOutputBytes: budget.maxOutputBytes, rasterValidation, maxRunStyles, preservePageBreaks }, { signal });
    requireWithin({ count: Buffer.byteLength(source), max: budget.maxOutputBytes, message: 'Word HTML exceeds the output byte limit.' });
    const result = cleanDocxHtml({ source, generatedStyles, externalLinks: true, rasterValidation, structure: html, paged: preservePageBreaks });
    checkHtmlSize(result, { maxHtmlCharacters, maxOutputBytes: budget.maxOutputBytes });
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

export { convertVerifiedDocxEquations };
