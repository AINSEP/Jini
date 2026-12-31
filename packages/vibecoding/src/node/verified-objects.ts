import * as fs from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { ProjectError, type ProjectLimits } from '../core/project.js';
import { corrupt } from './store-validation.js';
import type { ManifestFile } from './store-types.js';

const READ_CHUNK_BYTES = 64 * 1024;
/** Read at most maxBytes + 1 so an oversized file is detected without an unbounded buffer.
 * Memory grows with the file, not with maxBytes: a host may set limits far above available memory.
 */
export async function readBounded({ handle, maxBytes }: { handle: fs.FileHandle; maxBytes: number }): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let count = 0;
  while (count <= maxBytes) {
    const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, maxBytes + 1 - count));
    const result = await handle.read(chunk, 0, chunk.length, null);
    if (!result.bytesRead) break;
    chunks.push(chunk.subarray(0, result.bytesRead));
    count += result.bytesRead;
  }
  return Buffer.concat(chunks, count);
}

function stamp(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
}

/** Cache at most one tree's worth of verified bytes per project. Recheck the backing
 * file even on hits, and keep the cached array private from callers. */
export function verifiedObjects({ maxFiles, maxTreeBytes }: ProjectLimits) {
  const entries = new Map<string, { stamp: string; bytes: Uint8Array }>();
  let total = 0;
  function forget(hash: string) {
    const held = entries.get(hash);
    if (held && entries.delete(hash)) total -= held.bytes.byteLength;
  }
  function remember(hash: string, bytes: Uint8Array, identity: string) {
    if (bytes.byteLength > maxTreeBytes || maxFiles < 1) return;
    // Parallel reads can finish for the same hash before either sees a cache hit.
    forget(hash);
    while (entries.size >= maxFiles || total + bytes.byteLength > maxTreeBytes) {
      const first = entries.keys().next().value;
      if (!first) return;
      forget(first);
    }
    entries.set(hash, { stamp: identity, bytes: new Uint8Array(bytes) });
    total += bytes.byteLength;
  }
  return async (path: string, file: ManifestFile, digest: (input: { bytes: Uint8Array }) => string) => {
    try {
      const hit = entries.get(file.hash);
      if (hit) {
        if (hit.bytes.byteLength === file.size && stamp(await fs.stat(path, { bigint: true })) === hit.stamp) {
          return new Uint8Array(hit.bytes);
        }
        if (entries.get(file.hash) === hit) forget(file.hash);
      }
      return await loadObject(path, file, digest, remember);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new ProjectError({ code: 'CORRUPT', message: 'referenced object is missing', cause });
      }
      throw cause;
    }
  };
}

async function loadObject(path: string, file: ManifestFile, digest: (input: { bytes: Uint8Array }) => string,
  remember: (hash: string, bytes: Uint8Array, identity: string) => void) {
  const handle = await fs.open(path, 'r');
  try {
    const before = stamp(await handle.stat({ bigint: true }));
    const content = await readBounded({ handle, maxBytes: file.size });
    if (content.byteLength !== file.size || digest({ bytes: content }) !== file.hash) corrupt('object digest/size mismatch');
    if (before === stamp(await handle.stat({ bigint: true }))) remember(file.hash, content, before);
    return content;
  } finally { await handle.close(); }
}
