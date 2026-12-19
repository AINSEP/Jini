import { createReadStream } from 'node:fs';
import { addAbortSignal } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { ReleaseInstallError } from './errors.js';

export type TarEntry = {
  name: string;
  kind: 'file' | 'directory';
  stream(): Promise<AsyncIterable<Buffer>>;
};

const blockSize = 512;
const damaged = () => new ReleaseInstallError('invalid_archive', 'The release archive is not safe to unpack: it is damaged or malformed.');

function field(header: Buffer, start: number, end: number) {
  return header.toString('utf8', start, end).split('\0', 1)[0] ?? '';
}

function octal(header: Buffer, start: number, end: number) {
  const text = field(header, start, end).trim();
  const value = Number.parseInt(text, 8);
  if (!/^[0-7]+$/.test(text) || !Number.isSafeInteger(value)) throw damaged();
  return value;
}

function headerSize(header: Buffer) {
  let checksum = 0;
  for (const [index, byte] of header.entries()) checksum += index >= 148 && index < 156 ? 32 : byte;
  if (checksum !== octal(header, 148, 156)) throw damaged();
  return octal(header, 124, 136);
}

function headerName(header: Buffer) {
  const prefix = header.toString('ascii', 257, 263) === 'ustar\0' ? field(header, 345, 500) : '';
  const name = field(header, 0, 100);
  return prefix ? prefix + '/' + name : name;
}

function entryKind(type: number | undefined): TarEntry['kind'] {
  if (type === 0 || type === 48) return 'file';
  if (type === 53) return 'directory';
  throw new ReleaseInstallError('invalid_archive', 'The release archive is not safe to unpack: it holds a link or an unsupported entry.');
}

/** Read a tar stream a block or file chunk at a time, retaining only the current gzip chunk. */
function reader(chunks: AsyncIterator<Buffer>) {
  let pending: Buffer = Buffer.alloc(0);
  async function* read(size: number): AsyncGenerator<Buffer> {
    while (size > 0) {
      if (pending.length === 0) {
        const next = await chunks.next();
        if (next.done) throw damaged();
        pending = next.value;
      }
      const count = Math.min(size, pending.length);
      yield pending.subarray(0, count);
      pending = pending.subarray(count);
      size -= count;
    }
  }
  async function take(size: number) {
    const parts: Buffer[] = [];
    for await (const part of read(size)) parts.push(part);
    return Buffer.concat(parts, size);
  }
  return {
    read,
    take,
    block: () => take(blockSize),
    async finish() {
      if (!zero(await take(blockSize))) throw damaged();
      let padding = pending.length;
      if (!zero(pending)) throw damaged();
      for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
        padding += next.value.length;
        if (padding > 64 * 1024 || !zero(next.value)) throw damaged();
      }
    },
  };
}

const zero = (buffer: Buffer) => buffer.every(byte => byte === 0);

async function skipPadding(input: ReturnType<typeof reader>, size: number) {
  const padding = (blockSize - size % blockSize) % blockSize;
  for await (const part of input.read(padding)) {
    if (!zero(part)) throw damaged();
  }
}

async function longName(input: ReturnType<typeof reader>, header: Buffer) {
  const size = headerSize(header);
  if (size < 2 || size > 4096 || headerName(header) !== '././@LongLink') throw damaged();
  const bytes = await input.take(size);
  if (bytes.indexOf(0) !== size - 1) throw damaged();
  await skipPadding(input, size);
  return bytes.toString('utf8', 0, size - 1);
}

async function readEntry(input: ReturnType<typeof reader>, header: Buffer) {
  const name = header[156] === 76 ? await longName(input, header) : undefined;
  const file = name === undefined ? header : await input.block();
  const size = headerSize(file);
  const kind = entryKind(file[156]);
  if (kind === 'directory' && size !== 0) throw damaged();
  return { name: name ?? headerName(file), size, kind };
}

/** Read regular files and directories from tar.gz; accept GNU long names but refuse links and other metadata entries. */
export async function* tarEntries(path: string, signal: AbortSignal): AsyncGenerator<TarEntry> {
  signal.throwIfAborted();
  const source = createReadStream(path);
  const gzip = addAbortSignal(signal, createGunzip());
  source.on('error', error => { gzip.destroy(error); });
  source.pipe(gzip);
  const input = reader((gzip as AsyncIterable<Buffer>)[Symbol.asyncIterator]());
  try {
    for (let header = await input.block(); !zero(header); header = await input.block()) {
      const { name, kind, size } = await readEntry(input, header);
      yield { name, kind, stream: () => Promise.resolve(input.read(size)) };
      await skipPadding(input, size);
    }
    await input.finish();
  } finally {
    source.destroy();
    gzip.destroy();
  }
}
