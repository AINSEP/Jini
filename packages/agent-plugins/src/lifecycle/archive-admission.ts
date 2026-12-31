import { manifestPaths, manifestText } from './external-layout.js';
import type { AgentPluginArchiveEntry, AgentPluginArchiveReaderPort } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';
import { crc32 } from 'node:zlib';
import type { YauzlEntry, YauzlPort, YauzlZipFile } from './yauzl-archive-reader.js';

export type ArchiveAdmissionError = 'unsafe-entry' | 'invalid-archive' | 'missing-manifest' | 'limit-exceeded';
export interface ArchiveBudget {
  maxArchiveBytes: number;
  maxEntries: number;
  maxNameBytes: number;
  maxManifestBytes: number;
  maxEntryBytes: number;
  maxTotalEntryBytes: number;
}

export class AgentPluginArchiveAdmissionError extends Error {
  constructor(readonly code: ArchiveAdmissionError, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AgentPluginArchiveAdmissionError';
  }
}

export interface ValidatedPluginArchive {
  readRootManifest(signal?: AbortSignal): Promise<string>;
  entries(signal?: AbortSignal): AsyncIterable<AgentPluginArchiveEntry>;
  /** Pair a defensive copy of the input with a reader bound to this validated index. */
  installSource(): { archive: Uint8Array; archiveReader: AgentPluginArchiveReaderPort };
  close(): void;
}

export interface ValidatingArchiveReader {
  open(input: { archive: Uint8Array; signal?: AbortSignal }): Promise<ValidatedPluginArchive>;
}

interface ExtraField { id: number; data: Buffer }
interface RawEntry extends Omit<YauzlEntry, 'fileName'> {
  fileNameRaw: Buffer;
  generalPurposeBitFlag: number;
  compressionMethod: number;
  extraFields: readonly ExtraField[];
}

interface LocalHeader {
  fileName: Buffer;
  extraField: Buffer;
  generalPurposeBitFlag: number;
  compressionMethod: number;
}

interface DestroyableStream extends AsyncIterable<Uint8Array> { destroy(): void }
interface RawZip extends Omit<YauzlZipFile, 'eachEntry' | 'openReadStreamPromise'> {
  eachEntry(): AsyncIterable<RawEntry>;
  readLocalFileHeaderPromise(entry: RawEntry): Promise<LocalHeader>;
  openReadStreamPromise(entry: RawEntry): Promise<DestroyableStream>;
}

interface AdmittedEntry {
  raw: RawEntry;
  name: string;
  directory: boolean;
  executable: boolean;
}

const utf8Flag = 0x800;
const unicodeName = 0x7075;
const asiUnix = 0x756e;

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
// ZIP APPNOTE defaults to IBM CP437 when the language encoding bit is clear.
const cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const dosDevice = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu;

function fail(code: ArchiveAdmissionError, message: string): never {
  throw new AgentPluginArchiveAdmissionError(code, message);
}

function typed(error: unknown, signal?: AbortSignal): never {
  signal?.throwIfAborted();
  if (error instanceof AgentPluginArchiveAdmissionError) throw error;
  throw new AgentPluginArchiveAdmissionError('invalid-archive', 'ZIP parsing or decoding failed', { cause: error });
}

function decodeName(raw: Buffer, flags: number): string {
  return flags & utf8Flag ? utf8.decode(raw) : Array.from(raw, byte =>
    byte < 128 ? String.fromCharCode(byte) : cp437[byte - 128]).join('');
}

function unicodeMatches(data: Buffer, raw: Buffer, name: string): boolean {
  return data.length >= 5 && data[0] === 1 && data.readUInt32LE(1) === crc32(raw) && utf8.decode(data.subarray(5)) === name;
}

function checkExtraMetadata(fields: readonly ExtraField[], raw: Buffer, name: string): void {
  // ASi Unix attributes can carry separate file kinds and link targets.
  if (fields.some(field => field.id === asiUnix)) fail('unsafe-entry', 'ZIP contains unsupported link metadata');
  const names = fields.filter(field => field.id === unicodeName);
  // An alternate name is usable only when it independently confirms the original name.
  if (names.length > 1 || names.some(({ data }) => !unicodeMatches(data, raw, name))) {
    fail('unsafe-entry', 'ZIP contains conflicting filename metadata');
  }
}

function localFields(buffer: Buffer): ExtraField[] {
  const fields: ExtraField[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const id = buffer.readUInt16LE(offset);
    const length = buffer.readUInt16LE(offset + 2);
    const start = offset + 4;
    offset = start + length;
    if (offset > buffer.length) fail('invalid-archive', 'Invalid ZIP extra field length');
    fields.push({ id, data: buffer.subarray(start, offset) });
  }
  return fields;
}

function unsafeComponent(part: string): boolean {
  return !part || part === '.' || part === '..' || /[. ]$/u.test(part) || dosDevice.test(part);
}

function checkPath(name: string, directory: boolean): void {
  const path = directory ? name.slice(0, -1) : name;
  // Classify the original decoded spelling before any slash or Unicode normalization.
  if (/[\\:<>"|?*\u0000-\u001f\u007f-\u009f\uFEFF]/u.test(path) || path.split('/').some(unsafeComponent)) {
    fail('unsafe-entry', 'ZIP contains an unsafe path');
  }
}

function fileType(raw: RawEntry, directory: boolean): number {
  const unix = [3, 19].includes(raw.versionMadeBy >>> 8);
  const mode = unix ? raw.externalFileAttributes >>> 16 : 0;
  const reparsePoint = !unix && Boolean(raw.externalFileAttributes & 0x400);
  if (reparsePoint) fail('unsafe-entry', 'ZIP contains a reparse point');
  const kind = mode & 0xf000;
  const expected = directory ? 0x4000 : 0x8000;
  // A trailing slash and the external file type must agree when both are supplied.
  if ((kind !== 0 && kind !== expected) || (!directory && (raw.externalFileAttributes & 0x10))) {
    fail('unsafe-entry', 'ZIP contains a link, special entry, or conflicting type');
  }
  return mode;
}

function checkRawMetadata(raw: RawEntry): void {
  // Raw names prove spelling, and external attributes are needed to rule out links.
  const numeric = [raw.generalPurposeBitFlag, raw.versionMadeBy, raw.externalFileAttributes];
  if (!Buffer.isBuffer(raw.fileNameRaw) || !numeric.every(Number.isInteger) || !Array.isArray(raw.extraFields)) {
    fail('invalid-archive', 'ZIP parser did not provide original entry metadata');
  }
}

async function admit(zip: RawZip, raw: RawEntry, maxNameBytes: number): Promise<AdmittedEntry> {
  checkRawMetadata(raw);
  const local = await zip.readLocalFileHeaderPromise(raw);
  if (Math.max(raw.fileNameRaw.length, local.fileName.length) > maxNameBytes) fail('limit-exceeded', 'ZIP filename is too long');
  if (!raw.fileNameRaw.equals(local.fileName) || raw.generalPurposeBitFlag !== local.generalPurposeBitFlag) {
    fail('unsafe-entry', 'ZIP local and central filenames disagree');
  }
  checkCompression(raw, local);
  const name = decodeName(raw.fileNameRaw, raw.generalPurposeBitFlag);
  const directory = name.endsWith('/');
  checkPath(name, directory);
  checkExtraMetadata(raw.extraFields, raw.fileNameRaw, name);
  checkExtraMetadata(localFields(local.extraField), raw.fileNameRaw, name);
  const mode = fileType(raw, directory);
  return { raw, name, directory, executable: Boolean(mode & 0o111) };
}

function checkCompression(raw: RawEntry, local: LocalHeader): void {
  // Reject encrypted entries and methods the reader cannot stream during admission.
  if (raw.generalPurposeBitFlag & 1 || raw.compressionMethod !== local.compressionMethod || ![0, 8].includes(raw.compressionMethod)) {
    fail('invalid-archive', 'Unsupported ZIP compression or encryption metadata');
  }
}

interface PathState { name: string; kind: 'file' | 'implicit' | 'directory' }

function rememberPath(paths: Map<string, PathState>, next: PathState): void {
  const key = next.name.normalize('NFKC').toLowerCase();
  const prior = paths.get(key);
  // Implicit parents may later get an explicit directory row, using the same spelling.
  if (prior && (prior.name !== next.name || prior.kind === 'file' || next.kind === 'file')) {
    fail('unsafe-entry', 'ZIP contains ambiguous paths');
  }
  if (prior?.kind === 'directory' && next.kind === 'directory') fail('unsafe-entry', 'ZIP contains duplicate directories');
  if (!prior || next.kind !== 'implicit') paths.set(key, next);
}

function checkAliases(paths: Map<string, PathState>, entry: AdmittedEntry): void {
  const name = entry.directory ? entry.name.slice(0, -1) : entry.name;
  // Reject compatibility characters that introduce unsafe components after canonicalization.
  const canonical = name.normalize('NFKC');
  checkPath(canonical, false);
  if (canonical.split('/').length !== name.split('/').length) fail('unsafe-entry', 'ZIP contains an ambiguous separator');
  const manifestName = manifestPaths.find(name => name === canonical.toLowerCase());
  if (manifestName && (entry.name !== manifestName || entry.directory)) {
    fail('unsafe-entry', 'ZIP contains an ambiguous root manifest');
  }
  const parts = name.split('/');
  parts.pop();
  let prefix = '';
  for (const part of parts) {
    prefix = prefix ? `${prefix}/${part}` : part;
    rememberPath(paths, { name: prefix, kind: 'implicit' });
  }
  rememberPath(paths, { name, kind: entry.directory ? 'directory' : 'file' });
}

function entryBudget(entry: AdmittedEntry, budget: ArchiveBudget): number {
  return manifestPaths.includes(entry.name) ? Math.min(budget.maxManifestBytes, budget.maxEntryBytes) : budget.maxEntryBytes;
}

function declaredSize(entry: AdmittedEntry, budget: ArchiveBudget): number {
  const size = entry.raw.uncompressedSize;
  if (!Number.isSafeInteger(size) || size < 0 || (entry.directory && size !== 0)) fail('invalid-archive', 'Invalid ZIP entry size');
  if (size > entryBudget(entry, budget)) fail('limit-exceeded', 'ZIP entry exceeds its expansion budget');
  return size;
}

async function indexZip(zip: RawZip, budget: ArchiveBudget, signal?: AbortSignal) {
  const index: AdmittedEntry[] = [];
  const paths = new Map<string, PathState>();
  let total = 0;
  for await (const raw of zip.eachEntry()) {
    signal?.throwIfAborted();
    if (index.length >= budget.maxEntries) fail('limit-exceeded', 'ZIP has too many entries');
    const entry = await admit(zip, raw, budget.maxNameBytes);
    checkAliases(paths, entry);
    total += declaredSize(entry, budget);
    if (total > budget.maxTotalEntryBytes) fail('limit-exceeded', 'ZIP exceeds its total expansion budget');
    index.push(entry);
  }
  const manifest = manifestPaths.map(name => index.find(entry => entry.name === name)).find(Boolean);
  if (!manifest) fail('missing-manifest', 'ZIP must contain a regular root plugin.json');
  return { index, manifest };
}

function manageResources(zip: RawZip, initialSignal?: AbortSignal) {
  const streams = new Set<DestroyableStream>();
  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    initialSignal?.removeEventListener('abort', close);
    for (const stream of streams) stream.destroy();
    zip.close();
  }
  function check(signal?: AbortSignal): void {
    initialSignal?.throwIfAborted();
    signal?.throwIfAborted();
    if (closed) fail('invalid-archive', 'ZIP handle is closed');
  }
  initialSignal?.addEventListener('abort', close, { once: true });
  return { streams, close, check };
}

function streamContents(zip: RawZip, resources: ReturnType<typeof manageResources>, budget: ArchiveBudget) {
  let total = 0;
  return async function* stream(entry: AdmittedEntry, signal?: AbortSignal): AsyncIterable<Uint8Array> {
    let source: DestroyableStream | undefined;
    try {
      resources.check(signal);
      signal?.addEventListener('abort', resources.close, { once: true });
      source = await zip.openReadStreamPromise(entry.raw);
      resources.streams.add(source);
      resources.check(signal);
      let size = 0;
      for await (const chunk of source) {
        resources.check(signal);
        size += chunk.byteLength;
        total += chunk.byteLength;
        if (size > entryBudget(entry, budget) || total > budget.maxTotalEntryBytes) {
          fail('limit-exceeded', 'ZIP streamed bytes exceed the expansion budget');
        }
        yield chunk;
      }
      if (size !== entry.raw.uncompressedSize) fail('invalid-archive', 'ZIP entry size differs from its declaration');
    } catch (error) {
      resources.close();
      return typed(error, signal);
    } finally {
      signal?.removeEventListener('abort', resources.close);
      if (source) {
        resources.streams.delete(source);
        source.destroy();
      }
    }
  };
}

async function collectManifest(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function toEntry(entry: AdmittedEntry, openReadStream: () => AsyncIterable<Uint8Array>): AgentPluginArchiveEntry {
  if (entry.directory) return { kind: 'directory', entryPath: entry.name };
  return { kind: 'file', entryPath: entry.name, executable: entry.executable, declaredSize: entry.raw.uncompressedSize, openReadStream };
}

function createHandle(bytes: Buffer, zip: RawZip, budget: ArchiveBudget, resources: ReturnType<typeof manageResources>,
  { index, manifest }: Awaited<ReturnType<typeof indexZip>>): ValidatedPluginArchive {
  const stream = streamContents(zip, resources, budget);
  let manifestBytes: Promise<Buffer> | undefined;

  function root(signal?: AbortSignal): Promise<Buffer> {
    resources.check(signal);
    return manifestBytes ??= collectManifest(stream(manifest, signal));
  }

  async function readRootManifest(signal?: AbortSignal): Promise<string> {
    signal?.addEventListener('abort', resources.close, { once: true });
    try {
      const data = await root(signal);
      resources.check(signal);
      const text = utf8.decode(data);
      // Validate syntax here so callers can distinguish it from archive filename admission.
      try { JSON.parse(text); }
      catch (cause) { throw new AgentPluginArchiveAdmissionError('invalid-archive', 'Root plugin.json contains invalid JSON', { cause }); }
      return manifestText(manifest.name, text);
    } catch (error) {
      resources.close();
      return typed(error, signal);
    } finally {
      signal?.removeEventListener('abort', resources.close);
    }
  }

  async function* manifestStream(signal?: AbortSignal) {
    const data = await root(signal);
    resources.check(signal);
    // The caller may mutate a yielded chunk. The cached preflight bytes remain private.
    yield Buffer.from(data);
  }

  async function* entries(signal?: AbortSignal) {
    signal?.addEventListener('abort', resources.close, { once: true });
    try {
      for (const entry of index) {
        resources.check(signal);
        yield toEntry(entry, () => entry === manifest ? manifestStream(signal) : stream(entry, signal));
      }
    } catch (error) {
      resources.close();
      return typed(error, signal);
    } finally {
      signal?.removeEventListener('abort', resources.close);
    }
  }

  return {
    readRootManifest, entries, close: resources.close,
    installSource() {
      resources.check();
      return {
        archive: Buffer.from(bytes),
        archiveReader: {
          entries({ archive }) {
            // Prevent a digest check over substituted bytes from authorizing this index.
            if (!bytes.equals(archive)) {
              resources.close();
              fail('invalid-archive', 'ZIP installation bytes do not match the admitted archive');
            }
            return entries();
          },
        },
      };
    },
  };
}

export function validatingArchiveReader(yauzl: YauzlPort, options: ArchiveBudget): ValidatingArchiveReader {
  const budget = { ...options };
  for (const key of ['maxArchiveBytes', 'maxEntries', 'maxNameBytes', 'maxManifestBytes', 'maxEntryBytes', 'maxTotalEntryBytes'] as const) {
    if (!Number.isSafeInteger(budget[key]) || budget[key] < 0) fail('limit-exceeded', 'ZIP budgets must be nonnegative safe integers');
  }
  return {
    async open({ archive, signal }) {
      signal?.throwIfAborted();
      if (archive.byteLength > budget.maxArchiveBytes) fail('limit-exceeded', 'ZIP exceeds its input byte budget');
      const bytes = Buffer.from(archive);
      let resources: ReturnType<typeof manageResources> | undefined;
      try {
        const settings = { lazyEntries: true, decodeStrings: false, validateEntrySizes: true };
        const zip = await yauzl.fromBufferPromise(bytes, settings) as unknown as RawZip;
        resources = manageResources(zip, signal);
        resources.check();
        const index = await indexZip(zip, budget, signal);
        resources.check();
        return createHandle(bytes, zip, budget, resources, index);
      } catch (error) {
        resources?.close();
        return typed(error, signal);
      }
    },
  };
}
