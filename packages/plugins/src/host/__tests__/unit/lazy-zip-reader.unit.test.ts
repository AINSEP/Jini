import { appendFile, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { type Readable } from 'node:stream';
import { expect, it } from 'vitest';
import * as decoder from 'yauzl';
import { openLazyZip, ZipLimitError, ZipSourceReadError, type LazyZipDecoder } from '../../node/archive-reader.js';

const require = createRequire(import.meta.url);
const { ZipFile } = require('yazl') as {
  ZipFile: new () => { addBuffer(data: Buffer, name: string): void; end(): void; outputStream: Readable };
};

async function withZip(run: (path: string, bytes: Buffer) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'zip-reader-'));
  try {
    const zip = new ZipFile();
    zip.addBuffer(Buffer.from('one'), 'first.txt');
    zip.addBuffer(Buffer.from('other'), 'second.txt');
    zip.end();
    const bytes = await buffer(zip.outputStream);
    const path = join(dir, 'test.zip');
    await writeFile(path, bytes);
    await run(path, bytes);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

it('enumerates metadata without opening payloads and reads individual streams on demand', () => withZip(async path => {
  const archive = await openLazyZip({ source: path, decoder });
  try {
    expect(archive.entryCount).toBe(2);
    const entries = [];
    for await (const entry of archive.entries()) entries.push(entry);
    expect(entries.map(({ fileName, uncompressedSize, encrypted }) => [fileName, uncompressedSize, encrypted]))
      .toEqual([['first.txt', 3, false], ['second.txt', 5, false]]);
    expect((await buffer(await entries[1]!.stream())).toString()).toBe('other');
    expect((await buffer(await entries[0]!.stream())).toString()).toBe('one');
  } finally { await archive.close(); }
  await archive.close();
}));

it('reads the caller handle even when its original path has been replaced, and never closes it', () => withZip(async (path, bytes) => {
  const file = await open(path, 'r');
  try {
    await rm(path);
    await writeFile(path, 'not a ZIP');
    const archive = await openLazyZip({ source: file, decoder });
    try {
      for await (const entry of archive.entries()) {
        expect((await buffer(await entry.stream())).toString()).toBe('one');
        break;
      }
    } finally { await archive.close(); }
    expect((await file.stat()).size).toBe(bytes.length);
    await expect(openLazyZip({ source: file, decoder }, { limits: { entries: 1 } })).rejects.toThrow(ZipLimitError);
    expect((await file.stat()).size).toBe(bytes.length);
    await expect(openLazyZip({ source: path, decoder })).rejects.toThrow();
  } finally { await file.close(); }
}));

it('uses the checked length of a borrowed handle and rejects reads beyond that range after growth', () => withZip(async (path, bytes) => {
  const file = await open(path, 'r');
  try {
    await appendFile(path, 'outside checked ZIP');
    let readRange: ((start: number, end: number) => Readable) | undefined;
    const zipDecoder: LazyZipDecoder = decoder;
    const capturingDecoder: LazyZipDecoder = {
      RandomAccessReader: decoder.RandomAccessReader,
      fromRandomAccessReaderPromise(reader, size, options) {
        expect(size).toBe(bytes.length);
        readRange = (start, end) => reader._readStreamForRange(start, end);
        return zipDecoder.fromRandomAccessReaderPromise(reader, size, options);
      },
    };
    const archive = await openLazyZip({ source: file, decoder: capturingDecoder }, {
      checkedByteLength: bytes.length, limits: { archiveBytes: bytes.length },
    });
    try {
      await appendFile(path, 'more bytes');
      expect(archive.entryCount).toBe(2);
      await expect(buffer(readRange!(bytes.length, bytes.length + 1))).rejects.toThrow(ZipSourceReadError);
    } finally { await archive.close(); }
    expect((await file.stat()).size).toBeGreaterThan(bytes.length);
    await expect(openLazyZip({ source: path, decoder }, { checkedByteLength: bytes.length })).rejects.toThrow(TypeError);
  } finally { await file.close(); }
}));

it('applies the archive, entry and expanded limits before reading payloads', () => withZip(async (path, bytes) => {
  await expect(openLazyZip({ source: path, decoder }, { limits: { archiveBytes: bytes.length - 1 } }))
    .rejects.toThrow('archiveBytes');
  for (const limits of [{ entryBytes: 4 }, { expandedBytes: 7 }]) {
    const archive = await openLazyZip({ source: path, decoder }, { limits });
    const iter = archive.entries()[Symbol.asyncIterator]();
    try {
      expect((await iter.next()).value?.fileName).toBe('first.txt');
      await expect(iter.next()).rejects.toThrow(ZipLimitError);
    } finally { await archive.close(); }
  }
}));

it('can list metadata even when the selected member has a corrupt local header', () => withZip(async (path, bytes) => {
  bytes.writeUInt32LE(0, 0);
  await writeFile(path, bytes);
  const archive = await openLazyZip({ source: path, decoder });
  try {
    const names = [];
    for await (const entry of archive.entries()) {
      names.push(entry.fileName);
      if (entry.fileName === 'first.txt') await expect(entry.stream()).rejects.toThrow(/local file header/i);
    }
    expect(names).toEqual(['first.txt', 'second.txt']);
  } finally { await archive.close(); }
}));
