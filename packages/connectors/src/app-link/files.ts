import { createHash, randomUUID } from 'node:crypto';
import { type FileHandle, open, link, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { parseRangeHeader } from '@jini-ai/http-kit/range';
import { z } from 'zod';
import type { PairStore } from './vault.js';
import type { client } from './http.js';

const description = z.object({
  name: z.string().min(1).max(255).regex(/^[^/\\:\0]+$/).refine(name => !['.', '..'].includes(name)),
  type: z.string().min(1).max(255),
});
const offerSchema = description.extend({
  size: z.int().nonnegative(), checksum: z.string().regex(/^[a-f0-9]{64}$/),
  address: z.string().regex(/^\/files\/[a-f0-9-]{36}$/), expiresAt: z.int(),
}).strict();
export type FileOffer = z.infer<typeof offerSchema>;
export type FileSource = z.infer<typeof description> & { path: string; expiresAt: number };
export interface FilePort {
  maxBytes: number;
  onOffer(peer: string, offer: FileOffer): void;
  onProgress(peer: string, offer: FileOffer, bytes: number): void;
}

type Transfer = { peer: string; revision: number; file: FileHandle; offer: FileOffer; busy: boolean };
type Wire = ReturnType<typeof client>;

function check(port: FilePort, size: number, expiresAt: number) {
  if (expiresAt <= Date.now()) throw new Error('File offer expired');
  if (!Number.isSafeInteger(port.maxBytes) || size > port.maxBytes) throw new Error('File exceeds size limit');
}

// Keep the originally opened file across disconnects. No path is reopened on a retry.
async function* bytes(file: FileHandle, size: number, offset = 0) {
  while (offset < size) {
    const chunk = Buffer.alloc(Math.min(65536, size - offset));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
    if (!bytesRead) throw new Error('File size changed');
    yield chunk.subarray(0, bytesRead);
    offset += bytesRead;
  }
}

async function describe(source: FileSource, file: FileHandle, port: FilePort) {
  const { size } = await file.stat();
  check(port, size, source.expiresAt);
  const hash = createHash('sha256');
  for await (const chunk of bytes(file, size)) hash.update(chunk);
  return offerSchema.parse({ ...description.parse(source), size, checksum: hash.digest('hex'),
    expiresAt: source.expiresAt, address: '/files/' + randomUUID() });
}

function rangeStart(req: IncomingMessage, res: ServerResponse, size: number) {
  const header = req.headers.range;
  const range = parseRangeHeader({ header, totalLength: size });
  if (!header) return 0;
  if (range.kind !== 'range' || range.end !== size - 1) throw new Error('Invalid range');
  res.statusCode = 206;
  res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
  return range.start;
}

async function receive(response: IncomingMessage, offset: number, offer: FileOffer, write: (chunk: Buffer) => Promise<void>) {
  const expected = 'bytes ' + offset + '-' + (offer.size - 1) + '/' + offer.size;
  const valid = offset === 0 ? response.statusCode === 200 :
    response.statusCode === 206 && response.headers['content-range'] === expected;
  if (!valid || Number(response.headers['content-length']) !== offer.size - offset) {
    response.destroy();
    throw new Error('File unavailable or size mismatch');
  }
  const stream = response[Symbol.asyncIterator]();
  for (;;) {
    const next = await stream.next().catch(() => undefined);
    if (!next || next.done) return response.complete;
    await write(next.value);
  }
}

async function download(peer: string, offer: FileOffer, path: string, port: FilePort, wire: Wire, store: PairStore) {
  check(port, offer.size, offer.expiresAt);
  const partial = join(dirname(path), '.' + randomUUID() + '.part');
  const hash = createHash('sha256');
  const file = await open(partial, 'wx', 0o600);
  let offset = 0;
  async function write(chunk: Buffer) {
    if (offset + chunk.length > offer.size) throw new Error('File size mismatch');
    await file.writeFile(chunk);
    hash.update(chunk);
    offset += chunk.length;
    port.onProgress(peer, { ...offer }, offset);
  }
  try {
    for (;;) {
      const before = offset;
      const { grant } = await store.load(peer);
      if (!grant) throw new Error('App link off');
      const response = await wire.send(peer, offer.address, {}, grant.key, offset);
      try {
        if (await receive(response, offset, offer, write)) break;
      } finally { response.destroy(); }
      if (offset === before) throw new Error('Download interrupted');
    }
    if (offset !== offer.size) throw new Error('File size mismatch');
    if (hash.digest('hex') !== offer.checksum) throw new Error('File checksum mismatch');
    await file.close();
    await link(partial, path);
  } finally {
    try { await file.close(); } finally { await unlink(partial); }
  }
}

export function files(port: FilePort | undefined, wire: Wire, store: PairStore) {
  const transfers = new Map<string, Transfer>();
  const timers = new Map<string, NodeJS.Timeout>();
  function enabled() {
    if (!port) throw new Error('File port unavailable');
    return port;
  }
  async function discard(address: string) {
    clearTimeout(timers.get(address));
    timers.delete(address);
    const transfer = transfers.get(address);
    transfers.delete(address);
    await transfer?.file.close();
  }
  function expire(offer: FileOffer) {
    const delay = Math.min(2147483647, offer.expiresAt - Date.now());
    if (delay <= 0) { void discard(offer.address); return; }
    timers.set(offer.address, setTimeout(() => expire(offer), delay).unref());
  }
  async function offer(peer: string, source: FileSource) {
    const { grant, revision } = await store.load(peer);
    if (!grant || revision === null) throw new Error('App link off');
    const file = await open(source.path, 'r');
    try {
      const item = await describe(source, file, enabled());
      transfers.set(item.address, { peer, revision, file, offer: item, busy: false });
      expire(item);
      try { await wire.post(peer, '/offer', item, grant.key); }
      catch (error) { await discard(item.address); throw error; }
      return { ...item };
    } catch (error) { await file.close(); throw error; }
  }
  async function serve(peer: string, revision: number | null, req: IncomingMessage, res: ServerResponse) {
    const transfer = transfers.get(req.url ?? '');
    if (!transfer || transfer.peer !== peer || transfer.revision !== revision || transfer.busy) throw new Error('File unavailable');
    const { file, offer } = transfer;
    check(enabled(), offer.size, offer.expiresAt);
    const start = rangeStart(req, res, offer.size);
    transfer.busy = true;
    res.setHeader('content-type', 'application/octet-stream');
    res.setHeader('content-length', offer.size - start);
    try {
      await pipeline(bytes(file, offer.size, start), res);
      await discard(offer.address);
    } finally { transfer.busy = false; }
  }
  return {
    offer, serve,
    notify(peer: string, value: unknown) {
      const item = offerSchema.parse(value);
      check(enabled(), item.size, item.expiresAt);
      enabled().onOffer(peer, item);
    },
    download: (peer: string, item: FileOffer, path: string) => download(peer, offerSchema.parse(item), path, enabled(), wire, store),
    close: () => Promise.all(Array.from(transfers.keys(), discard)),
  };
}
