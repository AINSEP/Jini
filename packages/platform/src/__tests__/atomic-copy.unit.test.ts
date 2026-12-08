import { link, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { atomicCopyFile } from '../fs.js';

// Only publication is intercepted for fault injection; contents and cleanup use the real filesystem.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, link: vi.fn(actual.link), rename: vi.fn(actual.rename) };
});

let directory: string;
beforeEach(async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(rename).mockReset().mockImplementation(actual.rename);
  vi.mocked(link).mockReset().mockImplementation(actual.link);
  directory = await mkdtemp(join(tmpdir(), 'engine-atomic-copy-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('atomic copy replacement', () => {
  it('keeps the old destination readable until rename atomically installs the new bytes', async () => {
    const source = join(directory, 'source');
    const destination = join(directory, 'destination');
    await writeFile(source, 'new bytes');
    await writeFile(destination, 'old bytes');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockImplementationOnce(async (from, to) => {
      expect(await readFile(destination, 'utf8')).toBe('old bytes');
      await actual.rename(from, to);
    });
    await expect(atomicCopyFile({ sourcePath: source, destinationPath: destination }, { overwrite: true })).resolves.toEqual({ bytesCopied: 9, replaced: true });
    expect(await readFile(destination, 'utf8')).toBe('new bytes');
    expect((await readdir(directory)).sort()).toEqual(['destination', 'source']);
  });

  it('preserves the old destination and cleans the temporary copy when rename fails', async () => {
    const source = join(directory, 'source');
    const destination = join(directory, 'destination');
    await writeFile(source, 'new bytes');
    await writeFile(destination, 'old bytes');
    const failure = Object.assign(new Error('rename denied'), { code: 'EACCES' });
    vi.mocked(rename).mockRejectedValueOnce(failure);
    await expect(atomicCopyFile({ sourcePath: source, destinationPath: destination }, { overwrite: true })).rejects.toBe(failure);
    expect(await readFile(destination, 'utf8')).toBe('old bytes');
    expect((await readdir(directory)).sort()).toEqual(['destination', 'source']);
  });

  it('still refuses to overwrite an existing destination unless explicitly requested', async () => {
    const source = join(directory, 'source');
    const destination = join(directory, 'destination');
    await writeFile(source, 'new bytes');
    await writeFile(destination, 'old bytes');
    await expect(atomicCopyFile({ sourcePath: source, destinationPath: destination })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(destination, 'utf8')).toBe('old bytes');
    expect(rename).not.toHaveBeenCalled();
  });

  it('publishes exactly one of two competing create-only copies', async () => {
    const a = join(directory, 'a');
    const b = join(directory, 'b');
    const destination = join(directory, 'destination');
    await Promise.all([writeFile(a, 'one'), writeFile(b, 'two')]);
    const results = await Promise.allSettled([a, b].map(sourcePath => atomicCopyFile({ sourcePath, destinationPath: destination })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toEqual([expect.objectContaining({ reason: expect.objectContaining({ code: 'EEXIST' }) })]);
    expect(await readFile(destination, 'utf8')).toBe(results[0]?.status === 'fulfilled' ? 'one' : 'two');
    expect((await readdir(directory)).sort()).toEqual(['a', 'b', 'destination']);
  });

  it.each(['EPERM', 'ENOTSUP', 'EXDEV'])('uses an exclusive copy when hard linking fails with %s', async code => {
    const source = join(directory, 'source');
    const destination = join(directory, 'destination');
    await writeFile(source, 'new bytes');
    vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error('hard links unavailable'), { code }));
    await expect(atomicCopyFile({ sourcePath: source, destinationPath: destination }))
      .resolves.toEqual({ bytesCopied: 9, replaced: false });
    expect(await readFile(destination, 'utf8')).toBe('new bytes');
    expect((await readdir(directory)).sort()).toEqual(['destination', 'source']);
  });

  it('does not overwrite the file a competing writer creates before the exclusive fallback', async () => {
    const source = join(directory, 'source');
    const destination = join(directory, 'destination');
    await writeFile(source, 'new bytes');
    vi.mocked(link).mockImplementationOnce(async () => {
      await writeFile(destination, 'winning bytes', { flag: 'wx' });
      throw Object.assign(new Error('hard links unavailable'), { code: 'ENOTSUP' });
    });
    await expect(atomicCopyFile({ sourcePath: source, destinationPath: destination })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(destination, 'utf8')).toBe('winning bytes');
    expect((await readdir(directory)).sort()).toEqual(['destination', 'source']);
  });
});
