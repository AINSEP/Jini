import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { NativeEvidence } from '../core/native-turn-capture.js';
import { captureBinaryContent } from '../core/turn-content.js';

/** Read immediate evidence only after the host has paired a successful native result. */
export async function readNativeWriteEvidence({ root, path: relativePath, maxBytes, signal, includeBinary }: {
  root: string; path: string; maxBytes: number; signal?: AbortSignal; includeBinary?: boolean;
}): Promise<NativeEvidence> {
  signal?.throwIfAborted();
  try {
    const bytes = await readStableBytes(root, relativePath, maxBytes);
    const after = decodeEvidence(bytes);
    if (after !== undefined) return { kind: 'verified', path: relativePath, after };
    if (includeBinary) return { kind: 'verified', path: relativePath, after: null, afterBinary: await captureBinaryContent(bytes) };
    return { kind: 'untracked' };
  } catch {
    return { kind: 'untracked' };
  } finally {
    signal?.throwIfAborted();
  }
}

async function readStableBytes(root: string, relative: string, maxBytes: number) {
  // Native IDs must already use a canonical relative spelling to prevent alias attribution.
  if (!relative || path.isAbsolute(relative) || relative.includes('\\') ||
      relative.split('/').some(part => part === '' || part === '.' || part === '..')) throw new Error('Invalid evidence path');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('Invalid evidence limit');
  const rootPath = await realpath(root);
  const target = path.join(rootPath, relative);
  const expected = await inspect(rootPath, target);
  if (expected.size > BigInt(maxBytes)) throw new Error('Evidence exceeds byte limit');
  return readStableDescriptor({ rootPath, target, expected });
}

async function inspect(rootPath: string, target: string) {
  const stat = await lstat(target, { bigint: true });
  // An unlinked regular file with a stable inode is required for verified evidence.
  if (!stat.isFile() || stat.ino === 0n || stat.nlink !== 1n) throw new Error('Unverifiable evidence file');
  if (await realpath(rootPath) !== rootPath || await realpath(target) !== target) throw new Error('Linked evidence path');
  return stat;
}

function matches(stat: BigIntStats, expected: BigIntStats): boolean {
  return stat.isFile() && stat.dev === expected.dev && stat.ino === expected.ino && stat.nlink === expected.nlink &&
    stat.size === expected.size && stat.mtimeNs === expected.mtimeNs && stat.ctimeNs === expected.ctimeNs;
}

async function readStableDescriptor({ rootPath, target, expected }: { rootPath: string; target: string; expected: BigIntStats }) {
  // Platforms without descriptor no-follow support cannot establish this evidence.
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) throw new Error('No safe evidence open flags');
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!matches(await file.stat({ bigint: true }), expected)) throw new Error('Evidence changed before read');
    const bytes = Buffer.alloc(Number(expected.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    // Revalidate the descriptor and path after reading, including same-length rewrites.
    if (offset !== Number(expected.size) || !matches(await file.stat({ bigint: true }), expected) ||
        !matches(await inspect(rootPath, target), expected)) throw new Error('Evidence changed during read');
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

function decodeEvidence(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
