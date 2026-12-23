import { open, type FileHandle } from 'node:fs/promises';
import { addAbortSignal, Readable } from 'node:stream';
import { crc32, createInflateRaw } from 'node:zlib';
import type { ArchiveEntry, ArchiveSource } from './archive.js';
import { damagedArchive, unsafeArchive } from './errors.js';

const endSize = 22;
const centralSize = 46;
const localSize = 30;
const signature = { end: 0x06054b50, central: 0x02014b50, local: 0x04034b50, descriptor: 0x08074b50 };
const chunkSize = 64 * 1024;
const stored = 0;
const deflated = 8;
const encryptedFlag = 0x0001;
const descriptorFlag = 0x0008;
/** Deflate level hints, the data descriptor and UTF-8 names. Every other general-purpose flag is refused. */
const knownFlags = 0x080e;

type Sizes = { crc: number; compressed: number; size: number };
type CentralEntry = Sizes & { name: string; rawName: Buffer; kind: ArchiveEntry['kind']; flags: number; method: number; offset: number };
type ReadableEntry = CentralEntry & { start: number };

/** Read exactly `length` bytes; a file that ends early is damaged. */
async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  for (let done = 0; done < length;) {
    const { bytesRead } = await file.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) throw damagedArchive();
    done += bytesRead;
  }
  return buffer;
}

/** The end record is last, followed only by its own comment. */
async function findEnd(file: FileHandle) {
  const { size } = await file.stat();
  const tail = await readAt(file, size - Math.min(size, endSize + 0xffff), Math.min(size, endSize + 0xffff));
  for (let at = tail.length - endSize; at >= 0; at--) {
    if (tail.readUInt32LE(at) === signature.end && tail.readUInt16LE(at + 20) === tail.length - at - endSize) {
      return { record: tail.subarray(at), offset: size - tail.length + at };
    }
  }
  throw damagedArchive();
}

/** Where the central directory is. Split and ZIP64 archives fail these checks. */
async function directoryBounds(file: FileHandle, maxEntries: number) {
  const { record, offset: end } = await findEnd(file);
  const total = record.readUInt16LE(10);
  const length = record.readUInt32LE(12);
  const offset = record.readUInt32LE(16);
  const oneDisk = record.readUInt32LE(4) === 0 && record.readUInt16LE(8) === total;
  if (!oneDisk || offset + length !== end) throw damagedArchive();
  if (total > maxEntries) throw unsafeArchive('it holds too many files');
  if (length > total * (centralSize + 1024)) throw damagedArchive();
  return { total, length, offset };
}

function decodeName(raw: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw); }
  catch { throw unsafeArchive('a file name is not valid UTF-8'); }
}

/** Unix tools keep the file type in the high bits of the external attributes; others leave them zero. */
function entryKind(name: string, attributes: number): ArchiveEntry['kind'] {
  const kind = name.endsWith('/') ? 'directory' : 'file';
  const type = (attributes >>> 16) & 0o170000;
  if (type !== 0 && type !== (kind === 'file' ? 0o100000 : 0o040000)) throw unsafeArchive('it holds a link or a special file');
  return kind;
}

function checkEncoding(flags: number, method: number): void {
  if (flags & encryptedFlag) throw unsafeArchive('it holds an encrypted file');
  if (flags & ~knownFlags || (method !== stored && method !== deflated)) throw unsafeArchive('it uses an unsupported ZIP feature');
}

function checkSizes(entry: CentralEntry): void {
  const { kind, method, compressed, size, offset } = entry;
  if ([compressed, size, offset].includes(0xffffffff)) throw unsafeArchive('it uses an unsupported ZIP feature');
  if (method === stored && compressed !== size) throw damagedArchive();
  if (kind === 'directory' && (compressed !== 0 || size !== 0)) throw damagedArchive();
}

function centralEntry(directory: Buffer, at: number) {
  if (at + centralSize > directory.length || directory.readUInt32LE(at) !== signature.central) throw damagedArchive();
  const nameEnd = at + centralSize + directory.readUInt16LE(at + 28);
  const next = nameEnd + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
  if (next > directory.length || directory.readUInt16LE(at + 34) !== 0) throw damagedArchive();
  const flags = directory.readUInt16LE(at + 8);
  const method = directory.readUInt16LE(at + 10);
  checkEncoding(flags, method);
  const rawName = directory.subarray(at + centralSize, nameEnd);
  const name = decodeName(rawName);
  const entry: CentralEntry = {
    name, rawName, flags, method, kind: entryKind(name, directory.readUInt32LE(at + 38)),
    crc: directory.readUInt32LE(at + 16), compressed: directory.readUInt32LE(at + 20),
    size: directory.readUInt32LE(at + 24), offset: directory.readUInt32LE(at + 42),
  };
  checkSizes(entry);
  return { entry, next };
}

async function centralEntries(file: FileHandle, bounds: Awaited<ReturnType<typeof directoryBounds>>) {
  const directory = await readAt(file, bounds.offset, bounds.length);
  const entries: CentralEntry[] = [];
  const names = new Set<string>();
  let at = 0;
  for (let index = 0; index < bounds.total; index++) {
    const { entry, next } = centralEntry(directory, at);
    if (names.has(entry.name)) throw unsafeArchive('two files share a name');
    names.add(entry.name);
    entries.push(entry);
    at = next;
  }
  if (at !== directory.length) throw damagedArchive();
  return entries;
}

function sizesAt(buffer: Buffer, at: number): number[] {
  return [buffer.readUInt32LE(at), buffer.readUInt32LE(at + 4), buffer.readUInt32LE(at + 8)];
}

/** With a data descriptor the local header may hold zeros; otherwise it must repeat the central directory. */
function sameSizes(local: number[], entry: CentralEntry, zeroAllowed: boolean): boolean {
  return [entry.crc, entry.compressed, entry.size].every((value, index) => local[index] === value || (zeroAllowed && local[index] === 0));
}

/** Check the data descriptor after an entry's data and return its length. */
async function descriptorLength(file: FileHandle, position: number, entry: CentralEntry): Promise<number> {
  const bytes = await readAt(file, position, 16);
  const signed = bytes.readUInt32LE(0) === signature.descriptor ? 4 : 0;
  if (!sameSizes(sizesAt(bytes, signed), entry, false)) throw damagedArchive();
  return signed + 12;
}

/** Check the local header against the central entry and find where the entry's data starts and ends. */
async function localEntry(file: FileHandle, entry: CentralEntry) {
  const header = await readAt(file, entry.offset, localSize);
  const nameLength = header.readUInt16LE(26);
  const described = (entry.flags & descriptorFlag) !== 0;
  const matches = header.readUInt32LE(0) === signature.local && header.readUInt16LE(6) === entry.flags &&
    header.readUInt16LE(8) === entry.method && sameSizes(sizesAt(header, 14), entry, described);
  if (!matches || !(await readAt(file, entry.offset + localSize, nameLength)).equals(entry.rawName)) {
    throw unsafeArchive('its file headers do not match its index');
  }
  const start = entry.offset + localSize + nameLength + header.readUInt16LE(28);
  const dataEnd = start + entry.compressed;
  const end = dataEnd + (described ? await descriptorLength(file, dataEnd, entry) : 0);
  return { readable: { ...entry, start }, end };
}

/** Entries must fill the file up to the index, so nothing is hidden, shared or overlapping. */
async function layout(file: FileHandle, maxEntries: number): Promise<ReadableEntry[]> {
  const bounds = await directoryBounds(file, maxEntries);
  const entries = (await centralEntries(file, bounds)).sort((a, b) => a.offset - b.offset);
  const readable: ReadableEntry[] = [];
  let expected = 0;
  for (const entry of entries) {
    if (entry.offset !== expected) throw damagedArchive();
    const local = await localEntry(file, entry);
    readable.push(local.readable);
    expected = local.end;
  }
  if (expected !== bounds.offset) throw damagedArchive();
  return readable;
}

async function* range(file: FileHandle, start: number, length: number): AsyncGenerator<Buffer> {
  for (let done = 0; done < length; done += chunkSize) yield readAt(file, start + done, Math.min(chunkSize, length - done));
}

async function* inflate(file: FileHandle, entry: ReadableEntry, signal: AbortSignal): AsyncGenerator<Buffer> {
  const source = Readable.from(range(file, entry.start, entry.compressed));
  const output = addAbortSignal(signal, createInflateRaw());
  source.on('error', error => { output.destroy(error); });
  source.pipe(output);
  try {
    yield* output as AsyncIterable<Buffer>;
    // Bytes left over after the deflate stream would be data that no check has seen.
    if (output.bytesWritten !== entry.compressed) throw damagedArchive();
  } finally {
    source.destroy();
    output.destroy();
  }
}

/** The entry's real bytes, held to the declared size and CRC-32. */
async function* content(file: FileHandle, entry: ReadableEntry, signal: AbortSignal): AsyncGenerator<Buffer> {
  const chunks = entry.method === stored ? range(file, entry.start, entry.compressed) : inflate(file, entry, signal);
  let bytes = 0;
  let sum = 0;
  for await (const chunk of chunks) {
    bytes += chunk.length;
    if (bytes > entry.size) throw damagedArchive();
    sum = crc32(chunk, sum);
    yield chunk;
  }
  if (bytes !== entry.size || sum !== entry.crc) throw damagedArchive();
}

/**
 * Read files and directories from a ZIP with stored or deflated entries. Encrypted entries, links, special files,
 * split and ZIP64 archives, duplicate names and local headers that differ from the central directory are refused.
 * Every header is checked before the first entry is returned.
 */
export async function* zipEntries({ path, signal, maxEntries }: ArchiveSource): AsyncGenerator<ArchiveEntry> {
  signal.throwIfAborted();
  const file = await open(path, 'r');
  try {
    for (const entry of await layout(file, maxEntries)) {
      yield { name: entry.name, kind: entry.kind, stream: () => Promise.resolve(content(file, entry, signal)) };
    }
  } finally {
    await file.close();
  }
}
