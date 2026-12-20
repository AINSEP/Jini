import { open, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';

type ZipEntry = {
  fileName: string;
  uncompressedSize: number;
  compressionMethod: number;
  externalFileAttributes: number;
  isEncrypted(): boolean;
};
type ZipFile = {
  entryCount: number;
  eachEntry(): AsyncIterable<ZipEntry>;
  openReadStreamPromise(entry: ZipEntry): Promise<Readable>;
  close(): void;
};

/** Host-supplied ZIP decoder with positioned range reads and lazy central-directory iteration. */
export interface LazyZipDecoder {
  RandomAccessReader: abstract new () => { _readStreamForRange(start: number, end: number): Readable };
  fromRandomAccessReaderPromise(
    reader: InstanceType<LazyZipDecoder['RandomAccessReader']>,
    size: number,
    options: { lazyEntries: true; autoClose: false; strictFileNames: true; validateEntrySizes: true },
  ): Promise<ZipFile>;
}

export type LazyZipLimits = Partial<Record<'archiveBytes' | 'entries' | 'entryBytes' | 'expandedBytes', number>>;
export type LazyZipEntry = Omit<ZipEntry, 'isEncrypted'> & { encrypted: boolean; stream(): Promise<Readable> };
export type LazyZipArchive = {
  entryCount: number;
  /** Consume the central directory once. Entry streams can also be opened after iteration, until close. */
  entries(): AsyncIterable<LazyZipEntry>;
  close(): Promise<void>;
};

export class ZipLimitError extends RangeError {}
export class ZipSourceReadError extends Error {}

export type LazyZipOptions = {
  limits?: LazyZipLimits;
  /** Already-checked byte length of a borrowed handle. The reader still applies archiveBytes. */
  checkedByteLength?: number;
};

/** Open a path or borrow a caller-owned handle without buffering the archive or closing a borrowed handle. */
export async function openLazyZip(
  { source, decoder }: { source: string | FileHandle; decoder: LazyZipDecoder },
  { limits = {}, checkedByteLength }: LazyZipOptions = {},
): Promise<LazyZipArchive> {
  checkLimits(limits);
  const { file, owned } = await openZipSource(source, checkedByteLength);
  try {
    const size = checkedByteLength ?? (await file.stat()).size;
    checkLimit(size, limits.archiveBytes, 'archiveBytes');
    const zip = await openZipFile(file, decoder, size);
    const close = closeArchive(zip, owned);
    try {
      checkLimit(zip.entryCount, limits.entries, 'entries');
      return { entryCount: zip.entryCount, entries: () => listEntries(zip, limits), close };
    } catch (error) {
      // Release the directory reader even if the caller's entry limit prevents returning it.
      zip.close();
      throw error;
    }
  } catch (error) {
    await owned?.close();
    throw error;
  }
}

async function openZipSource(source: string | FileHandle, checkedByteLength: number | undefined) {
  if (typeof source !== 'string') return { file: source };
  // A length checked by the caller must refer to the exact handle the caller validated.
  if (checkedByteLength !== undefined) throw new TypeError('A checked ZIP byte length requires a borrowed file handle.');
  const file = await open(source, 'r');
  return { file, owned: file };
}

function checkLimits(limits: LazyZipLimits): void {
  for (const [name, limit] of Object.entries(limits)) {
    // Reject invalid thresholds so a NaN or negative limit never silently disables enforcement.
    if (!Number.isSafeInteger(limit) || limit < 0) throw new ZipLimitError(`Invalid ZIP limit: ${name}.`);
  }
}

function checkLimit(value: number, limit: number | undefined, name: keyof LazyZipLimits): void {
  // Size metadata participates in the expanded count before any payload is opened.
  if (!Number.isSafeInteger(value) || value < 0 || value > (limit ?? Number.MAX_SAFE_INTEGER)) {
    throw new ZipLimitError(`ZIP exceeds the ${name} limit.`);
  }
}

function openZipFile(file: FileHandle, decoder: LazyZipDecoder, size: number): Promise<ZipFile> {
  const reader = new class extends decoder.RandomAccessReader {
    override _readStreamForRange(start: number, end: number): Readable {
      return Readable.from(readRange(file, start, end, size), { objectMode: false });
    }
  }();
  return decoder.fromRandomAccessReaderPromise(reader, size, {
    lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true,
  });
}

function closeArchive(zip: ZipFile, owned: FileHandle | undefined): () => Promise<void> {
  let closed: Promise<void> | undefined;
  // Repeated cleanup shares the same close, including its outcome.
  return () => closed ??= Promise.resolve().then(async () => {
    try { zip.close(); } finally { await owned?.close(); }
  });
}

async function* listEntries(zip: ZipFile, limits: LazyZipLimits): AsyncIterable<LazyZipEntry> {
  let expanded = 0;
  for await (const entry of zip.eachEntry()) {
    const { fileName, uncompressedSize, compressionMethod, externalFileAttributes } = entry;
    checkLimit(uncompressedSize, limits.entryBytes, 'entryBytes');
    expanded += uncompressedSize;
    checkLimit(expanded, limits.expandedBytes, 'expandedBytes');
    yield {
      fileName, uncompressedSize, compressionMethod, externalFileAttributes, encrypted: entry.isEncrypted(),
      stream: () => zip.openReadStreamPromise(entry),
    };
  }
}

async function* readRange(file: FileHandle, start: number, end: number, size: number): AsyncIterable<Buffer> {
  // A decoder range must stay within the validated prefix, even if the file grows later.
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > size) {
    throw new ZipSourceReadError('ZIP read is outside the validated archive range.');
  }
  for (let offset = start; offset < end;) {
    const buffer = Buffer.allocUnsafe(Math.min(end - offset, 64 * 1024));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset).catch(cause => {
      throw new ZipSourceReadError('Could not read the ZIP source.', { cause });
    });
    // A short file is a source error, not valid end of this requested ZIP range.
    if (bytesRead === 0) throw new ZipSourceReadError('ZIP source ended during a range read.');
    offset += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}
