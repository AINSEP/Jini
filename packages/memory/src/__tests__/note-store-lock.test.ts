import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, promises as filesystem, type PathLike } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { withFileLock } from '@jini-ai/platform/fs/file-lock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNoteStore } from '../note-store.js';

const config = { validTypes: ['user'], defaultType: 'user' };
const lock = { fileLock: { withFileLock } };

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'jini-note-lock-'));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

/** A filesystem whose reads of INDEX.md wait, holding a writer between its check and its write. */
function slowIndex(wait: () => Promise<unknown>) {
  const readFile = (async (target: PathLike, ...args: unknown[]) => {
    const content = await Reflect.apply(filesystem.readFile, filesystem, [target, ...args]);
    if (String(target).endsWith('INDEX.md')) await wait();
    return content;
  }) as typeof filesystem.readFile;
  return { ...filesystem, readFile };
}

function holdLock({ pid }: { pid: number }): void {
  mkdirSync(join(dataDir, 'notes'), { recursive: true });
  writeFileSync(join(dataDir, 'notes', '.notes.lock'), JSON.stringify({
    pid, hostname: hostname(), token: 'other-writer', acquiredAt: new Date().toISOString(),
  }));
}

describe('note store folder lock', () => {
  it('does not let a replacement destroy a note another store renames meanwhile', async () => {
    const input = { type: 'user', name: 'Budget', body: 'saved plan' };
    const other = createNoteStore(config, lock);
    const original = await other.upsertEntry({ dataDir, input });
    let renamed: Promise<unknown> | undefined;
    const replacing = createNoteStore(config, { ...lock, filesystem: slowIndex(async () => {
      if (renamed) return;
      renamed = other.updateTreeNode({ dataDir, id: original.id, patch: { name: 'Plan' } });
      await Promise.race([renamed, delay(100)]);
    }) });

    await replacing.createEntry!({ dataDir, input: { ...input, body: 'new plan' } }, { replace: true });
    await renamed;

    expect(await other.readEntry({ dataDir, id: original.id })).toMatchObject({ name: 'Plan', body: 'new plan\n' });
  });

  it('keeps both notes in the index when two stores create at once', async () => {
    const first = createNoteStore(config, { ...lock, filesystem: slowIndex(() => delay(30)) });
    const second = createNoteStore(config, { ...lock, filesystem: slowIndex(() => delay(30)) });
    await first.writeIndex({ dataDir, body: '# Notes\n\n' });

    await Promise.all([
      first.createEntry!({ dataDir, input: { type: 'user', name: 'Alpha' } }),
      second.createEntry!({ dataDir, input: { type: 'user', name: 'Beta' } }),
    ]);

    expect((await first.listActiveEntries({ dataDir })).map(entry => entry.id).sort()).toEqual(['user_alpha', 'user_beta']);
  });

  it('keeps the note if ownership changes during path resolution', async () => {
    const original = createNoteStore(config);
    const { id } = await original.upsertEntry({ dataDir, input: { type: 'user', name: 'Alpha' } });
    let indexRead = false;
    let lost = false;
    const store = createNoteStore(config, {
      filesystem: {
        ...slowIndex(async () => { indexRead = true; }),
        realpath: (async (target: PathLike) => {
          if (indexRead) lost = true;
          return filesystem.realpath(target);
        }) as typeof filesystem.realpath,
      },
      fileLock: {
        withFileLock: async ({ lockPath, run }) => run({
          lockPath, async assertHeld() { if (lost) throw new Error('ownership changed'); },
        }),
      },
    });
    await expect(store.deleteEntry({ dataDir, id })).rejects.toThrow('ownership changed');
    expect(await original.listActiveEntries({ dataDir })).toMatchObject([{ id }]);
  });

  it('takes over the lock of a process that no longer exists and leaves no lock file', async () => {
    holdLock({ pid: spawnSync(process.execPath, ['-e', '']).pid! });
    const store = createNoteStore(config, lock);

    await store.upsertEntry({ dataDir, input: { type: 'user', name: 'Alpha' } });

    expect((await filesystem.readdir(store.dir({ dataDir }))).sort()).toEqual(['INDEX.md', 'user_alpha.md']);
  });

  it('fails clearly and writes nothing while a live process holds the lock', async () => {
    holdLock({ pid: process.pid });
    const store = createNoteStore(config, { fileLock: {
      withFileLock: (required, options) => withFileLock(required, { ...options, timeoutMs: 30 }),
    } });

    await expect(store.upsertEntry({ dataDir, input: { type: 'user', name: 'Alpha' } }))
      .rejects.toThrow(/another writer still holds the folder lock .* nothing was written/);
    expect(await store.listEntries({ dataDir })).toEqual([]);
  });
});
