import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { FsFilePathError } from '@jini-ai/core/filesystem';
import type { ProjectLimits } from '../../../core/project.js';
import { projectLimits } from '../../paths.js';
import type { ProjectStore } from '../../store.js';
import { createProjectPaths, createProjectStore } from '../filesystem.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

async function fixture({ limits: overrides }: { limits?: Partial<ProjectLimits> }) {
  const temporary = await fs.mkdtemp(join(tmpdir(), 'jini-store-gap-')); roots.push(temporary);
  const base = await fs.realpath(temporary), root = join(base, 'app'), stateDir = join(base, 'state');
  await fs.mkdir(join(root, 'old'), { recursive: true }); await fs.mkdir(stateDir);
  await fs.writeFile(join(root, 'old/safe.txt'), 'safe');
  const limits = projectLimits({ ...(overrides ? { limits: overrides } : {}) });
  const paths = createProjectPaths({ root, limits, policy: { allows: () => true } });
  const input = { root, stateDir, limits, paths };
  return { ...input, store: createProjectStore(input) };
}

async function capture({ store }: { store: ProjectStore }) {
  return store.locked(async () => {
    const scanned = await store.scan({ current: null });
    const revisionId = await store.prepare({ files: scanned.files });
    return store.select({ current: null, revisionId, captured: scanned.observed });
  });
}

it('refuses a truncated reader listing instead of capturing a partial tree', async () => {
  const f = await fixture({});
  const current = await capture({ store: f.store });
  const pointer = await fs.readFile(join(f.stateDir, 'current.json'), 'utf8');
  const paths: typeof f.paths = { ...f.paths, reader: { ...f.paths.reader,
    list: required => ({ ...f.paths.reader.list(required), truncated: true }),
  } };
  const bounded = createProjectStore({ ...f, paths });
  await expect(bounded.scan({ current })).rejects.toMatchObject({ code: 'LIMIT', message: 'tree traversal exceeded limits' });
  expect(await fs.readFile(join(f.stateDir, 'current.json'), 'utf8')).toBe(pointer);
  expect(await fs.readFile(join(f.root, 'old/safe.txt'), 'utf8')).toBe('safe');
  expect([...(await f.store.scan({ current })).files].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]))
    .toEqual([['old/safe.txt', 'safe']]);
});

it.each([
  { limits: { maxTreeBytes: 4 }, reason: 'aggregate bytes' },
  { limits: { maxFiles: 1 }, reason: 'file count' },
])('refuses a complete scan exceeding $reason without publishing a partial capture', async ({ limits }) => {
  const f = await fixture({ limits });
  const current = await capture({ store: f.store });
  const pointer = await fs.readFile(join(f.stateDir, 'current.json'), 'utf8');
  await fs.writeFile(join(f.root, 'extra.txt'), 'x');
  // A complete listing isolates aggregate limits from the separate traversal-truncation guard.
  let names = ['old/safe.txt', 'extra.txt'];
  const paths: typeof f.paths = { ...f.paths, reader: { ...f.paths.reader,
    list: required => ({ ...f.paths.reader.list(required), files: names, truncated: false }),
  } };
  const bounded = createProjectStore({ ...f, paths });
  await expect(bounded.scan({ current })).rejects.toMatchObject({ code: 'LIMIT', message: 'tree exceeds project limits' });
  expect(await fs.readFile(join(f.stateDir, 'current.json'), 'utf8')).toBe(pointer);
  expect(await fs.readFile(join(f.root, 'old/safe.txt'), 'utf8')).toBe('safe');
  expect(await fs.readFile(join(f.root, 'extra.txt'), 'utf8')).toBe('x');
  await fs.rm(join(f.root, 'extra.txt'));
  names = ['old/safe.txt'];
  expect([...(await bounded.scan({ current })).files].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]))
    .toEqual([['old/safe.txt', 'safe']]);
});

it('refuses a file changed during its byte read and retries with the editor bytes', async () => {
  const f = await fixture({});
  const current = await capture({ store: f.store });
  const pointer = await fs.readFile(join(f.stateDir, 'current.json'), 'utf8');
  const filePath = join(f.root, 'old/safe.txt');
  await fs.writeFile(filePath, 'editor before scan');
  let changeDuringRead = true;
  const paths: typeof f.paths = { ...f.paths, reader: { ...f.paths.reader,
    readBytes: async required => {
      const bytes = await f.paths.reader.readBytes(required);
      if (changeDuringRead && required.relativePath === 'old/safe.txt') {
        changeDuringRead = false;
        await fs.writeFile(filePath, 'editor changed this during capture');
      }
      return bytes;
    },
  } };
  const racing = createProjectStore({ ...f, paths });
  await expect(racing.scan({ current })).rejects.toMatchObject({
    code: 'CONFLICT', message: 'file changed while capturing: old/safe.txt',
  });
  expect(await fs.readFile(join(f.stateDir, 'current.json'), 'utf8')).toBe(pointer);
  expect(await fs.readFile(filePath, 'utf8')).toBe('editor changed this during capture');
  expect([...(await racing.scan({ current })).files].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)])).toEqual([
    ['old/safe.txt', 'editor changed this during capture'],
  ]);
});

it('a path refusal during managed deletion retains the journal and original bytes until recovery', async () => {
  const f = await fixture({});
  const current = await capture({ store: f.store });
  const revisionId = await f.store.locked(() => f.store.prepare({ files: new Map([['next.txt', Buffer.from('next')]]) }));
  const failure = new FsFilePathError({ message: 'guarded removal refused' });
  const paths: typeof f.paths = { ...f.paths, reader: { ...f.paths.reader,
    resolve: required => {
      if (required.relativePath === 'old/safe.txt') throw failure;
      return f.paths.reader.resolve(required);
    },
  } };
  const guarded = createProjectStore({ ...f, paths });
  await expect(guarded.locked(() => guarded.select({ current, revisionId }))).rejects.toBe(failure);
  expect((await f.store.readCurrent())?.pending).toEqual({ from: current.revision });
  expect(await fs.readFile(join(f.root, 'old/safe.txt'), 'utf8')).toBe('safe');
  await expect(fs.stat(join(f.root, 'next.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  const recovered = await f.store.locked(() => f.store.recover());
  expect(recovered).toMatchObject({ revision: revisionId, generation: current.generation + 1, pending: null });
  expect(await fs.readFile(join(f.root, 'next.txt'), 'utf8')).toBe('next');
  await expect(fs.stat(join(f.root, 'old'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('a path refusal while pruning keeps the committed journal retryable instead of swallowing it', async () => {
  const f = await fixture({});
  const current = await capture({ store: f.store });
  const revisionId = await f.store.locked(() => f.store.prepare({ files: new Map([['next.txt', Buffer.from('next')]]) }));
  const failure = new FsFilePathError({ message: 'guarded prune refused' });
  let deletionFinished = false;
  const paths: typeof f.paths = { ...f.paths, reader: { ...f.paths.reader,
    resolve: required => {
      if (deletionFinished && required.relativePath === 'old') throw failure;
      return f.paths.reader.resolve(required);
    },
  } };
  const guarded = createProjectStore({ ...f, paths }, { checkpoint: ({ step }) => {
    if (step === 'delete') deletionFinished = true;
  } });
  await expect(guarded.locked(() => guarded.select({ current, revisionId }))).rejects.toBe(failure);
  expect((await f.store.readCurrent())?.pending).toEqual({ from: current.revision });
  expect(await fs.readdir(join(f.root, 'old'))).toEqual([]);
  expect(await fs.readFile(join(f.root, 'next.txt'), 'utf8')).toBe('next');
  const recovered = await f.store.locked(() => f.store.recover());
  expect(recovered).toMatchObject({ revision: revisionId, generation: current.generation + 1, pending: null });
  expect(await fs.readFile(join(f.root, 'next.txt'), 'utf8')).toBe('next');
  await expect(fs.stat(join(f.root, 'old'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await f.store.locked(() => f.store.recover())).toEqual(recovered);
});

it('recovers the first journaled selection from an empty base without inventing an older revision', async () => {
  const f = await fixture({});
  await fs.rm(join(f.root, 'old'), { recursive: true });
  const revisionId = await f.store.locked(() => f.store.prepare({ files: new Map([['first.txt', Buffer.from('first')]]) }));
  const interrupted = createProjectStore(f, { checkpoint: ({ step }) => {
    if (step === 'journal') throw new Error('stopped at first journal');
  } });
  await expect(interrupted.locked(() => interrupted.select({ current: null, revisionId }))).rejects.toThrow('stopped at first journal');
  expect(await f.store.readCurrent()).toEqual({ version: 1, root: f.root, revision: revisionId,
    generation: 1, pending: { from: null }, observed: {} });
  expect(await fs.readdir(f.root)).toEqual([]);
  const recovered = await f.store.locked(() => f.store.recover());
  expect(recovered).toMatchObject({ revision: revisionId, generation: 1, pending: null });
  expect(await fs.readFile(join(f.root, 'first.txt'), 'utf8')).toBe('first');
  expect(await f.store.locked(() => f.store.recover())).toEqual(recovered);
});
