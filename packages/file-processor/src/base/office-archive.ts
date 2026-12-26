import yauzl from 'yauzl';
import JSZip from 'jszip';
import { FileProcessingError, type FileOperationOptions, type FileReadLimits } from './contracts.js';
import { requireWithin, resolveLimits } from './limits.js';

type Zip = Awaited<ReturnType<typeof yauzl.fromBufferPromise>>;
type Entry = Parameters<Zip['openReadStreamPromise']>[0];
const mainParts = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };
type OfficeInput = { bytes: Uint8Array; limits?: Partial<FileReadLimits>; format?: keyof typeof mainParts; xlsxByteBudget?: boolean | undefined };

function deny(message: string): never {
  throw new FileProcessingError({ code: 'denied', message });
}

function checkEntry(entry: Entry, names: Set<string>): void {
  if ((entry.generalPurposeBitFlag & 0x41) !== 0) {
    deny('Password-protected Office documents are not supported.');
  }
  // Reject aliases before any ZIP library can normalize or overwrite them.
  const path = entry.fileName.replace(/\/$/, '');
  if (/[\\:\x00-\x1f\x7f]|%(?:2e|2f|5c)/iu.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
    deny('The Office archive contains an unsafe path.');
  }
  const key = path.toLowerCase();
  if (names.has(key)) deny('The Office archive contains duplicate parts.');
  names.add(key);
}

async function verifyStream({ zip, entry }: { zip: Zip; entry: Entry }, { signal }: FileOperationOptions): Promise<Buffer> {
  const stream = await zip.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  let bytes = 0;
  // This verifies actual inflate size, not just the attacker-controlled central directory.
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    bytes += chunk.byteLength;
    requireWithin({ count: bytes, max: entry.uncompressedSize, message: 'An Office archive entry expanded past its declared size.' });
    chunks.push(chunk);
  }
  if (bytes !== entry.uncompressedSize) deny('An Office part ended before its declared size.');
  return Buffer.concat(chunks);
}

function checkExpansionRatio({ entry, expanded, inputBytes, ratio }: { entry: Entry; expanded: number; inputBytes: number; ratio: number }): void {
  requireWithin({ count: entry.uncompressedSize, max: entry.compressedSize * ratio, message: `An Office part exceeds the ${ratio}:1 expansion ratio.` });
  // Overlapping compressed ranges can defeat a per-entry ratio alone.
  requireWithin({ count: expanded, max: inputBytes * ratio, message: `The Office archive exceeds the ${ratio}:1 expansion ratio.` });
}

async function scan(zip: Zip, input: OfficeInput, limits: FileReadLimits, options: FileOperationOptions): Promise<Buffer> {
  requireWithin({ count: zip.entryCount, max: 2048, message: 'The Office archive has too many parts.' });
  const names = new Set<string>();
  const clean = new JSZip();
  let expanded = 0;
  const enforceRatio = input.format !== 'xlsx' || !input.xlsxByteBudget;
  // Repeated cells and XML escapes compress well even in small workbooks.
  const ratio = input.format === 'xlsx' ? 500 : 100;
  for await (const entry of zip.eachEntry()) {
    checkEntry(entry, names);
    expanded += entry.uncompressedSize;
    requireWithin({ count: expanded, max: limits.maxExpandedBytes, message: 'The Office archive exceeds the expanded byte limit.' });
    // Explicit XLSX byte budgets still bound total verified expansion even for overlapping ranges.
    if (enforceRatio) checkExpansionRatio({ entry, expanded, inputBytes: input.bytes.length, ratio });
    const data = await verifyStream({ zip, entry }, options);
    clean.file(entry.fileName, data, { createFolders: false });
  }
  if (input.format) {
    for (const path of ['[Content_Types].xml', '_rels/.rels', mainParts[input.format]]) {
      if (!clean.file(path)) deny(`The ${input.format} archive is missing ${path}.`);
    }
  }
  // Downstream parsers must see exactly the checked entries even with conflicting local headers.
  return clean.generateAsync({ type: 'nodebuffer' });
}

function archiveErrorMessage(cause: unknown): string {
  const detail = String(cause);
  // The inflater also enforces declared sizes, and may fail before our stream loop sees a mismatch.
  if (/not enough bytes|too many bytes|uncompressed size mismatch/i.test(detail)) {
    return 'An Office part does not match its declared size.';
  }
  if (/end of central directory/i.test(detail)) return 'The Office ZIP end of central directory is incomplete.';
  return 'The Office ZIP directory or compressed data is corrupt.';
}

export type OfficeArchiveMetadata = { entryCount: number; expandedBytes: number };

async function inspectDirectory(zip: Zip, limits: { maxEntries: number; maxExpandedBytes: number }, signal?: AbortSignal): Promise<OfficeArchiveMetadata> {
  requireWithin({ count: zip.entryCount, max: limits.maxEntries, message: 'The Office archive has too many parts.' });
  let expandedBytes = 0;
  for await (const entry of zip.eachEntry()) {
    signal?.throwIfAborted();
    expandedBytes += entry.uncompressedSize;
    requireWithin({ count: expandedBytes, max: limits.maxExpandedBytes, message: 'The Office archive exceeds the expanded byte limit.' });
  }
  signal?.throwIfAborted();
  return { entryCount: zip.entryCount, expandedBytes };
}

export async function inspectOfficeArchive(
  { bytes, maxEntries, maxExpandedBytes }: { bytes: Uint8Array; maxEntries: number; maxExpandedBytes: number },
  { signal }: FileOperationOptions = {},
): Promise<OfficeArchiveMetadata> {
  signal?.throwIfAborted();
  resolveLimits({ maxExpandedBytes });
  // Validate the caller's entry cap before relying on it to bound the scan.
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) deny('The entry limit must be a positive integer.');
  return withArchive(bytes, signal, zip => inspectDirectory(zip, { maxEntries, maxExpandedBytes }, signal));
}

/** Return a verified copy for parsing. Supply format to enforce its required package parts. */
export async function guardOfficeArchive(input: OfficeInput, options: FileOperationOptions = {}): Promise<Buffer> {
  const limits = resolveLimits(input.limits ?? {});
  options.signal?.throwIfAborted();
  requireWithin({ count: input.bytes.byteLength, max: limits.maxInputBytes, message: 'The Office file exceeds the input byte limit.' });
  return withArchive(Buffer.from(input.bytes), options.signal, zip => scan(zip, input, limits, options));
}

async function withArchive<T>(bytes: Uint8Array, signal: AbortSignal | undefined, read: (zip: Zip) => Promise<T>): Promise<T> {
  try {
    const zip = await yauzl.fromBufferPromise(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
    try {
      return await read(zip);
    } finally {
      zip.close();
    }
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof FileProcessingError) throw cause;
    // yauzl rejects some traversal attempts before yielding an entry.
    if (/invalid relative path|absolute path|invalid characters in fileName/.test(String(cause))) deny('The Office archive contains an unsafe path.');
    const message = archiveErrorMessage(cause);
    throw new FileProcessingError({ code: 'denied', message, cause });
  }
}
