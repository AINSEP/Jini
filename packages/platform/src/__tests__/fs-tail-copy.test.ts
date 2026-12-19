import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { atomicCopyFile, pathContains, readLogTail } from '../fs.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, stat: vi.fn(actual.stat) };
});

afterEach(async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(stat).mockReset().mockImplementation(actual.stat);
});

async function inTempDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'engine-fs-tail-copy-'));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe('atomicCopyFile same resolved path', () => {
  it('reports the multibyte byte size and leaves the content untouched', async () => {
    await inTempDirectory(async (directory) => {
      const file = join(directory, 'multibyte.txt');
      const content = 'héllo→';
      await writeFile(file, content);
      expect(Buffer.byteLength(content)).toBeGreaterThan(content.length);

      const result = await atomicCopyFile({
        sourcePath: file,
        destinationPath: join(directory, 'nested', '..', 'multibyte.txt'),
      });

      expect(result).toEqual({ bytesCopied: Buffer.byteLength(content), replaced: true });
      expect(await readFile(file, 'utf8')).toBe(content);
      expect(await readdir(directory)).toEqual(['multibyte.txt']);
    });
  });

  it('refuses a directory at the resolved same path with the exact message', async () => {
    await inTempDirectory(async (directory) => {
      const folder = join(directory, 'folder');
      await mkdir(folder);

      let caught: unknown;
      try {
        await atomicCopyFile({ sourcePath: folder, destinationPath: join(directory, 'other', '..', 'folder') });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe(`destination is not a file: ${resolve(folder)}`);
    });
  });
});

describe('atomicCopyFile destination stat failure', () => {
  it('propagates a non-ENOENT failure unchanged without staging a file', async () => {
    await inTempDirectory(async (directory) => {
      const source = join(directory, 'source');
      const destination = join(directory, 'destination');
      await writeFile(source, 'payload');
      const failure = Object.assign(new Error('stat denied'), { code: 'EACCES' });
      vi.mocked(stat).mockRejectedValueOnce(failure);

      let caught: unknown;
      try {
        await atomicCopyFile({ sourcePath: source, destinationPath: destination });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBe(failure);
      const entries = await readdir(directory);
      expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([]);
      expect(entries).toEqual(['source']);
    });
  });
});

describe('readLogTail', () => {
  it('keeps file order across CRLF and LF while dropping only empty lines', async () => {
    await inTempDirectory(async (directory) => {
      const filePath = join(directory, 'mixed.log');
      await writeFile(filePath, 'first\r\nsecond\n\n   \nthird\r\n');

      expect(await readLogTail({ filePath })).toEqual(['first', 'second', '   ', 'third']);
    });
  });

  it('returns only the last maxLines records when an explicit limit is given', async () => {
    await inTempDirectory(async (directory) => {
      const filePath = join(directory, 'explicit.log');
      await writeFile(filePath, 'one\ntwo\nthree\nfour\n');

      expect(await readLogTail({ filePath }, { maxLines: 2 })).toEqual(['three', 'four']);
    });
  });

  it('defaults to the last 80 records of a longer log', async () => {
    await inTempDirectory(async (directory) => {
      const filePath = join(directory, 'long.log');
      const records = Array.from({ length: 85 }, (_, index) => `record-${index + 1}`);
      await writeFile(filePath, records.join('\n'));

      expect(await readLogTail({ filePath })).toEqual(records.slice(-80));
    });
  });

  it('returns an empty list when the file is missing', async () => {
    await inTempDirectory(async (directory) => {
      expect(await readLogTail({ filePath: join(directory, 'absent.log') })).toEqual([]);
    });
  });
});


describe('pathContains', () => {
  it('accepts equality and children whose names start with two dots', () => {
    expect(pathContains({ root: 'downloads', target: 'downloads' })).toBe(true);
    expect(pathContains({ root: 'downloads', target: 'downloads/..cache/file' })).toBe(true);
  });

  it('rejects the parent directory and targets outside the root', () => {
    expect(pathContains({ root: 'downloads', target: 'downloads/..' })).toBe(false);
    expect(pathContains({ root: 'downloads', target: 'downloads/../other/file' })).toBe(false);
  });
});
