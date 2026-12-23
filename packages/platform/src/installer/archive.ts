import { open } from 'node:fs/promises';
import { tarEntries } from './tar.js';
import { zipEntries } from './zip.js';

export type ArchiveEntry = {
  name: string;
  kind: 'file' | 'directory';
  stream(): Promise<AsyncIterable<Buffer>>;
};

export type ArchiveSource = {
  path: string;
  signal: AbortSignal;
  /** Lets a format with an index refuse an oversized archive before reading it. The caller still counts entries. */
  maxEntries: number;
};

/** ZIP files start with `PK`; anything else is read as tar.gz. The bytes are already pinned by their SHA-256. */
async function isZip(path: string): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const head = Buffer.alloc(2);
    await file.read(head, 0, 2, 0);
    return head.toString('latin1') === 'PK';
  } finally {
    await file.close();
  }
}

export async function* archiveEntries(source: ArchiveSource): AsyncGenerator<ArchiveEntry> {
  yield* (await isZip(source.path)) ? zipEntries(source) : tarEntries(source.path, source.signal);
}
