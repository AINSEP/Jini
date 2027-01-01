import type { Fingerprint, ManifestFile } from '../store.js';
import { createProjectPaths } from './filesystem.js';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { projectLimits } from '../paths.js';
import { createProjectStore, type StoreCheckpoint } from './filesystem.js';
import { openFileTreeProject } from './filesystem.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
const bytes = (value: string) => new TextEncoder().encode(value);
test.each<StoreCheckpoint>(['objects', 'manifest', 'journal', 'delete', 'write', 'prune', 'clear'])(
  'reopen after crash at %s converges to the selected complete tree', async crashStep => {
    const base = await fs.mkdtemp(join(tmpdir(), 'vibe-recovery-')); roots.push(base);
    const root = join(base, 'app'), stateDir = join(base, 'state');
    await fs.mkdir(join(root, 'old'), { recursive: true }); await fs.mkdir(stateDir);
    await fs.writeFile(join(root, 'old/gone.txt'), 'old');
    await fs.writeFile(join(root, 'kept.txt'), 'before');
    const limits = projectLimits({}), paths = createProjectPaths({ root, limits, policy: { allows: () => true } });
    const input = { root, stateDir, paths, limits };
    const store = createProjectStore(input);
    const initial = await store.locked(async () => {
      const scanned = await store.scan({ current: null });
      const entries: readonly ManifestFile[] = scanned.entries;
      const observed: Readonly<Record<string, Fingerprint>> = scanned.observed;
      expect(entries.map(entry => entry.path).sort()).toEqual(['kept.txt', 'old/gone.txt']);
      for (const entry of entries) expect(observed[entry.path]?.size).toBe(entry.size);
      const revisionId = await store.prepare({ files: scanned.files });
      return store.select({ current: null, revisionId, captured: scanned.observed });
    });
    let crashed = false;
    const broken = createProjectStore(input, { checkpoint: ({ step }) => {
      if (step === crashStep && !crashed) { crashed = true; throw new Error(`process died at ${step}`); }
    } });
    await expect(broken.locked(async () => {
      const revisionId = await broken.prepare({ files: new Map([['new/file.txt', bytes('new')], ['kept.txt', bytes('after')]]) });
      await broken.select({ current: initial, revisionId });
    })).rejects.toThrow(`process died at ${crashStep}`);
    const reopened = createProjectStore(input);
    const recovered = await reopened.locked(() => reopened.recover());
    expect(recovered?.pending).toBeNull();
    const committed = !['objects', 'manifest'].includes(crashStep);
    expect(await fs.readFile(join(root, 'kept.txt'), 'utf8')).toBe(committed ? 'after' : 'before');
    if (committed) {
      expect(await fs.readFile(join(root, 'new/file.txt'), 'utf8')).toBe('new');
      await expect(fs.stat(join(root, 'old'))).rejects.toMatchObject({ code: 'ENOENT' });
    } else expect(await fs.readFile(join(root, 'old/gone.txt'), 'utf8')).toBe('old');
    const second = await reopened.locked(() => reopened.recover());
    expect(second).toEqual(recovered);
  },
);
test('corrupt current metadata is never treated as a new empty project', async () => {
  const base = await fs.mkdtemp(join(tmpdir(), 'vibe-corrupt-')); roots.push(base);
  const root = join(base, 'app'), stateDir = join(base, 'state');
  await fs.mkdir(root); await fs.mkdir(stateDir); await fs.writeFile(join(root, 'safe.txt'), 'safe');
  await fs.writeFile(join(stateDir, 'current.json'), 'null');
  const limits = projectLimits({}), paths = createProjectPaths({ root, limits, policy: { allows: () => true } });
  const store = createProjectStore({ root, stateDir, paths, limits });
  await expect(store.locked(() => store.recover())).rejects.toMatchObject({ code: 'CORRUPT' });
  expect(await fs.readFile(join(root, 'safe.txt'), 'utf8')).toBe('safe');
});
test('a corrupted selected object refuses reopen without overwriting working files', async () => {
  const base = await fs.mkdtemp(join(tmpdir(), 'vibe-object-')); roots.push(base);
  const input = { root: join(base, 'app'), stateDir: join(base, 'state'), policy: { allows: () => true } };
  await fs.mkdir(input.root); await fs.writeFile(join(input.root, 'safe.txt'), 'safe');
  await openFileTreeProject(input);
  const object = (await fs.readdir(join(input.stateDir, 'objects')))[0]!;
  await fs.writeFile(join(input.stateDir, 'objects', object), 'broken');
  await expect(openFileTreeProject(input)).rejects.toMatchObject({ code: 'CORRUPT' });
  expect(await fs.readFile(join(input.root, 'safe.txt'), 'utf8')).toBe('safe');
});

test('a directory blocking a journaled file removal stops replay until the obstruction is gone', async () => {
  const base = await fs.mkdtemp(join(tmpdir(), 'vibe-blocked-delete-')); roots.push(base);
  const root = await fs.realpath(base).then(canonical => join(canonical, 'app'));
  const stateDir = join(base, 'state');
  const gone = join(root, 'gone.txt'), kept = join(root, 'kept.txt');
  await fs.mkdir(root); await fs.mkdir(stateDir);
  await fs.writeFile(gone, 'old'); await fs.writeFile(kept, 'before');
  const limits = projectLimits({}), paths = createProjectPaths({ root, limits, policy: { allows: () => true } });
  const input = { root, stateDir, paths, limits };
  const store = createProjectStore(input);
  const committed = await store.locked(async () => {
    const scanned = await store.scan({ current: null });
    const revisionId = await store.prepare({ files: scanned.files });
    return store.select({ current: null, revisionId, captured: scanned.observed });
  });
  const interrupted = createProjectStore(input, { checkpoint: async ({ step }) => {
    if (step === 'journal') {
      await fs.rm(gone);
      await fs.mkdir(gone);
      await fs.writeFile(join(gone, 'external.txt'), 'externally owned');
      throw new Error('interrupted after journal');
    }
  } });
  await expect(interrupted.locked(async () => {
    const revisionId = await interrupted.prepare({ files: new Map([['kept.txt', bytes('after')]]) });
    return interrupted.select({ current: committed, revisionId });
  })).rejects.toThrow('interrupted after journal');
  await expect(store.locked(() => store.recover())).rejects.toMatchObject({ code: 'ERR_FS_EISDIR' });
  expect(await fs.readFile(join(gone, 'external.txt'), 'utf8')).toBe('externally owned');
  expect(await fs.readFile(kept, 'utf8')).toBe('before');
  expect((await store.readCurrent())?.pending).toEqual({ from: committed.revision });

  // A collector without local history must preserve both endpoints even for an older journal.
  await store.locked(async () => {
    const { priorRevisions: _priorRevisions, ...legacyJournal } = (await store.readCurrent())!;
    await fs.writeFile(join(stateDir, 'current.json'), JSON.stringify(legacyJournal));
    await store.collect({ revisions: new Set() });
  });

  await fs.rm(gone, { recursive: true });
  expect((await store.locked(() => store.recover()))?.pending).toBeNull();
  expect(await fs.readFile(kept, 'utf8')).toBe('after');
  await expect(fs.stat(gone)).rejects.toMatchObject({ code: 'ENOENT' });
});
