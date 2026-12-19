import { extname } from 'node:path';
import { fileTypeFromBuffer } from 'file-type';
import type { DenyRules } from '@jini-ai/core/filesystem';
import { FileProcessingError, type AttachmentReader, type FileAttachment, type FileContent, type FileExtractor,
  type FileOperationOptions, type FileReader, type FileReadLimits, type FileReadRefusal, type FileReadResult,
  type FileReadRequest, type FileRefusalCode } from './contracts.js';
import { boundContent, checkOutput, decodeText, imageMetadata, pageText, redactText, svgMetadata } from './content.js';
import { looksLikeCsv, pageCsv } from './csv.js';
import { checkAttachmentName, combineDenyRules, guardedRefusal, readRootFile, type OpenGuardedRoot } from './guards.js';
import { parseCursor, requireWithin, resolveLimits } from './limits.js';

export type {
  AttachmentReader, ExtractedContent, FileAttachment, FileContent, FileExtractor, FileExporter, FileOperationOptions,
  FileReader, FileReadLimits, FileReadRequest, FileReadResult, FileReadRefusal, FileWriteLimits, FileRefusalCode, WrittenFile,
} from './contracts.js';
export { FileProcessingError } from './contracts.js';
export { readGuardedText, type GuardedTextHost, type OpenGuardedRoot } from './guards.js';
export { buildFileReadTool, fileReadToolDescriptor } from './tool.js';

type Scope = { roots: Readonly<Record<string, string | undefined>>; denyRules: DenyRules; openGuardedRoot?: OpenGuardedRoot };
type RawCsvCellObserver = (cell: { value: string; row: number | null; column: number }) => void;
type ReaderOptions = {
  /** Trusted host callback for accepted CSV pages. A null row identifies a header cell. */
  onRawCsvCell?: RawCsvCellObserver;
  denyRules?: DenyRules; openGuardedRoot?: OpenGuardedRoot; limits?: Partial<FileReadLimits>; extractors?: readonly FileExtractor[] };
type ReadOptions = FileOperationOptions & { attachments?: AttachmentReader };
type Extraction = { mime: string; content: FileContent } | FileReadRefusal;

const formatLabels: Readonly<Record<string, string>> = {
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word (.docx)',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Excel (.xlsx)',
};

const failureCopy: Record<FileRefusalCode, string> = {
  outside_root: 'Choose a file inside one of the roots allowed for this tool.',
  unknown_attachment: 'That attachment is not available in this conversation. Choose an attachment from this chat.',
  too_large: 'The file or its extracted content exceeds this app’s reading limits. Try a smaller file.',
  unsupported_type: 'This file format is not supported. Try UTF-8 text, CSV or an enabled document format.',
  denied: 'The contents could not be read. Check that the file is intact and not password protected.',
};

// Hosts can construct FileProcessingError too. Only these exact message/code pairs are public.
const approvedReadCopy: ReadonlyMap<string, FileRefusalCode> = new Map([
  ['Use the nextCursor from the preceding file page.', 'denied'],
  ['The CSV contains malformed quoted fields.', 'denied'],
  ['Password-protected Office documents are not supported.', 'denied'],
  ['The file exceeds the input byte limit.', 'too_large'],
  ['A single text line exceeds the output byte limit.', 'too_large'],
  ['A single CSV row exceeds the output byte limit.', 'too_large'],
  ['The CSV header has too many columns.', 'too_large'],
  ['The extractor returned too many rows.', 'too_large'],
  ['A table row has too many columns.', 'too_large'],
  ['The extractor returned too many pages.', 'too_large'],
  ['The extractor returned too many sheets.', 'too_large'],
  ['The extractor returned too many text lines.', 'too_large'],
  ['The extracted content exceeds the output byte limit.', 'too_large'],
  ['A PDF page exceeds the text output limit.', 'too_large'],
  ['The PDF exceeds the input byte limit.', 'too_large'],
  ['An Excel row has too many columns.', 'too_large'],
  ['These Excel rows exceed the output byte limit.', 'too_large'],
  ['An Office archive entry expanded past its declared size.', 'too_large'],
  ['The Office file exceeds the input byte limit.', 'too_large'],
  ['The Office archive has too many parts.', 'too_large'],
  ['The Office archive exceeds the expanded byte limit.', 'too_large'],
]);

function refused(code: FileRefusalCode, { candidate }: { candidate?: string } = {}): FileReadRefusal {
  const safeCode = typeof code === 'string' && Object.hasOwn(failureCopy, code) ? code : 'denied';
  const message = candidate !== undefined && approvedReadCopy.get(candidate) === safeCode ? candidate : failureCopy[safeCode];
  return { ok: false, code: safeCode, message };
}

async function readAttachment(
  { id, scope, limits }: { id: string; scope: Scope; limits: FileReadLimits }, { attachments, signal }: ReadOptions = {},
): Promise<FileAttachment | FileReadRefusal> {
  const file = await attachments?.resolveAttachment({ id, maxBytes: limits.maxInputBytes }, { signal });
  if (file === undefined) return refused('unknown_attachment');
  return checkAttachmentName({ name: file.name, denyRules: scope.denyRules }) ?? file;
}

async function readScopedPath(
  { rootPath, relativePath, scope, limits }: { rootPath: string; relativePath: string; scope: Scope; limits: FileReadLimits },
  options: FileOperationOptions = {},
): Promise<FileAttachment | FileReadRefusal> {
  const { openGuardedRoot, denyRules } = scope;
  if (openGuardedRoot === undefined) {
    return { ok: false, code: 'denied', message: 'Reading local paths requires a guarded filesystem binding from the host.' };
  }
  try {
    return await readRootFile({ rootPath, relativePath, denyRules, limits, openGuardedRoot }, options);
  } catch (error) {
    options.signal?.throwIfAborted();
    return guardedRefusal(error);
  }
}

async function sourceFile(
  { request, scope, limits }: { request: FileReadRequest; scope: Scope; limits: FileReadLimits },
  options: ReadOptions = {},
): Promise<FileAttachment | FileReadRefusal> {
  if (request.attachmentId !== undefined) return readAttachment({ id: request.attachmentId, scope, limits }, options);
  const rootPath = Object.hasOwn(scope.roots, request.root) ? scope.roots[request.root] : undefined;
  if (rootPath === undefined) return refused('outside_root');
  return readScopedPath({ rootPath, relativePath: request.path, scope, limits }, options);
}

function extractInline(
  { file, cursor, limits }: { file: FileAttachment; cursor: number; limits: FileReadLimits },
): Extraction {
  const text = decodeText(file.bytes);
  if (text === undefined) return refused('unsupported_type');
  // Primary sniffing only detects binary formats. Let the image library recognize text-based SVG.
  const svg = text.trimStart().startsWith('<') ? svgMetadata(file.bytes) : undefined;
  if (svg !== undefined) return { mime: 'image/svg+xml', content: svg };
  // A CSV hint resolves ambiguous one-column UTF-8; two matching multi-column rows need no hint.
  const csv = extname(file.name).toLowerCase() === '.csv' || file.mime === 'text/csv' || looksLikeCsv(text);
  if (csv) return { mime: 'text/csv', content: pageCsv({ text, offset: cursor, limits }) };
  return { mime: 'text/plain', content: pageText({ text, offset: cursor, limits }) };
}

async function extractFile(
  { file, limits, extractors }: { file: FileAttachment; limits: FileReadLimits; extractors: readonly FileExtractor[] },
  { cursor, sheet, signal }: FileOperationOptions & { cursor: number; sheet?: number | undefined },
): Promise<Extraction> {
  const info = await fileTypeFromBuffer(file.bytes, signal === undefined ? {} : { signal });
  if (info === undefined) return extractInline({ file, cursor, limits });
  const { mime } = info;
  if (mime.startsWith('image/')) return { mime, content: imageMetadata(file.bytes) };
  const extractor = extractors.find(candidate => candidate.types.includes(mime));
  if (extractor !== undefined) {
    const content = await extractor.extract({ bytes: file.bytes, name: file.name, limits }, { cursor, sheet, signal });
    return { mime, content };
  }
  const format = formatLabels[mime];
  return format === undefined ? refused('unsupported_type')
    : { ok: false, code: 'unsupported_type', message: `Reading ${format} files is not turned on in this app.` };
}

type ReadState = { request: FileReadRequest; limits: FileReadLimits; extractors: readonly FileExtractor[]; onRawCsvCell?: RawCsvCellObserver | undefined };

function observeRawCsvPage({ content, cursor, observe }: {
  content: FileContent; cursor: number; observe?: RawCsvCellObserver | undefined;
}): void {
  // The observer is a host binding. It only receives cells from an accepted CSV page.
  if (content.kind !== 'csv' || observe === undefined) return;
  content.header.forEach((value, column) => observe({ value, row: null, column }));
  content.rows.forEach((cells, row) => cells.forEach((value, column) => observe({ value, row: cursor + row, column })));
}

async function completeRead(
  { file, request, limits, extractors, onRawCsvCell }: ReadState & { file: FileAttachment }, { signal }: FileOperationOptions = {},
): Promise<FileReadResult> {
  // Capture size before passing bytes to an extractor that may transfer its ArrayBuffer.
  const size = file.bytes.byteLength;
  requireWithin({ count: size, max: limits.maxInputBytes, message: 'The file exceeds the input byte limit.' });
  const cursor = parseCursor(request.cursor);
  const extraction = await extractFile({ file, limits, extractors }, { cursor, sheet: request.sheet, signal });
  signal?.throwIfAborted();
  if ('ok' in extraction) return extraction;
  checkOutput({ content: extraction.content, limits });
  const content = boundContent({ content: extraction.content, limits });
  checkOutput({ content, limits });
  observeRawCsvPage({ content: extraction.content, cursor, observe: onRawCsvCell });
  signal?.throwIfAborted();
  return { ok: true, name: redactText(file.name), mime: extraction.mime, size, content };
}

async function readOne(
  { scope, ...state }: ReadState & { scope: Scope }, options: ReadOptions = {},
): Promise<FileReadResult> {
  const { signal } = options;
  signal?.throwIfAborted();
  try {
    const file = await sourceFile({ request: state.request, scope, limits: state.limits }, options);
    if ('ok' in file) return file;
    signal?.throwIfAborted();
    return await completeRead({ ...state, file }, options);
  } catch (error) {
    signal?.throwIfAborted();
    // Parser, resolver and filesystem exceptions may contain host paths or document text.
    return error instanceof FileProcessingError ? refused(error.code, { candidate: error.message }) : refused('denied');
  }
}

/** The reader owns format dispatch and limits. Only the host can supply roots, peers or attachment authority. */
export function createFileReader({ roots }: { roots: Scope['roots'] }, options: ReaderOptions = {}): FileReader {
  const { denyRules, openGuardedRoot, limits = {}, extractors = [], onRawCsvCell } = options;
  const scope: Scope = { roots: { ...roots }, denyRules: combineDenyRules(denyRules),
    ...(openGuardedRoot === undefined ? {} : { openGuardedRoot }) };
  const resolvedLimits = resolveLimits(limits);
  return { read: (request, optional = {}) => readOne({ request, scope, limits: resolvedLimits, extractors, onRawCsvCell }, optional) };
}
