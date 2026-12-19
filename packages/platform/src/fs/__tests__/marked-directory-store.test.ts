import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMarkedDirectoryStore, openDirectoryAliasIndex, type AppTrashMarker } from '../index.js';

let root: string;
let liveRoot: string;
let holdingRoot: string;
const markerName = '.trash.json';
const signal = new AbortController().signal;

function marker(id: string, entityId: string): AppTrashMarker {
  return { row: { id, entityId, entityType: 'App', title: entityId, by: 'owner', trashedAt: '2026-01-01T00:00:00Z' }, platform: 'web' };
}

function store() {
  return createMarkedDirectoryStore({
    liveRoot, holdingRoot, marker: markerName,
    decode(value, id) {
      const parsed = value as AppTrashMarker | null;
      return parsed?.row?.id === id && parsed.row.entityType === 'App' && typeof parsed.platform === 'string'
        ? parsed : undefined;
    },
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'marked-directory-'));
  liveRoot = path.join(root, 'live');
  holdingRoot = path.join(root, 'holding');
  await Promise.all([mkdir(liveRoot), mkdir(holdingRoot)]);
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it('keeps legacy aliases and colocated markers through a failed move, retry and restore', async () => {
  const indexFile = path.join(root, '.app-slugs.json');
  const aliases = { 'app-old': 'site', 'app-new': 'site-2' };
  await writeFile(indexFile, JSON.stringify(aliases));
  const index = openDirectoryAliasIndex({ file: indexFile, isId: id => /^app-[a-z]+$/.test(id) });
  const old = marker('trash-old', 'app-old');
  const next = marker('trash-new', 'app-new');
  const parked = path.join(holdingRoot, old.row.id);
  const live = path.join(liveRoot, next.row.entityId);
  await Promise.all([mkdir(parked), mkdir(live)]);
  await Promise.all([
    writeFile(path.join(parked, markerName), JSON.stringify(old)),
    writeFile(path.join(parked, 'app.json'), 'old face'),
    writeFile(path.join(live, 'app.json'), 'new face'),
  ]);

  const move = { id: next.row.id, entityId: next.row.entityId, metadata: next, signal };
  const occupied = path.join(holdingRoot, next.row.id);
  await expect(store().moveIn({ ...move, async withCommit(commit) {
    // A competing process occupies the target after admission but before the rename.
    await mkdir(occupied);
    await commit();
  } })).rejects.toThrow('Directory move changed');
  expect(JSON.parse(await readFile(path.join(live, markerName), 'utf8'))).toEqual(next);
  await rm(occupied, { recursive: true });
  expect(await store().list()).toEqual([{ id: old.row.id, metadata: old }]);

  const withCommit = async (commit: () => Promise<void>) => { await commit(); throw new Error('preview cleanup failed'); };
  expect(await store().moveIn({ ...move, withCommit })).toBe('moved');
  expect(await store().moveIn({ ...move, withCommit })).toBe('already-moved');
  expect(await store().list()).toEqual([{ id: next.row.id, metadata: next }, { id: old.row.id, metadata: old }]);

  for (const entry of [old, next]) {
    expect(await store().restore({ id: entry.row.id, entityId: entry.row.entityId, signal })).toBe('restored');
  }
  expect(await readFile(path.join(liveRoot, old.row.entityId, 'app.json'), 'utf8')).toBe('old face');
  expect(await readFile(path.join(liveRoot, next.row.entityId, 'app.json'), 'utf8')).toBe('new face');
  expect(await index.read()).toEqual(aliases);
  expect(await index.reserve([{ id: 'app-third', base: 'site' }])).toEqual({ ...aliases, 'app-third': 'site-3' });
});

it('ignores linked records and reports malformed JSON in genuine marker files', async () => {
  const live = path.join(liveRoot, 'app-link');
  await mkdir(live);
  await writeFile(path.join(live, markerName), JSON.stringify(marker('trash-link', 'app-link')));
  await symlink(live, path.join(holdingRoot, 'trash-link'), 'junction');
  expect(await store().list()).toEqual([]);
  const genuine = path.join(holdingRoot, 'trash-real');
  await mkdir(genuine);
  await writeFile(path.join(genuine, markerName), '{');
  await expect(store().list()).rejects.toThrow(SyntaxError);
});

it('serializes new alias reservations and preserves malformed legacy bytes', async () => {
  const file = path.join(root, '.app-slugs.json');
  const options = { file, isId: (id: string) => /^app-[a-z]+$/.test(id) };
  const first = openDirectoryAliasIndex(options);
  const second = openDirectoryAliasIndex(options);
  expect(await first.read()).toEqual({});
  await Promise.all([
    first.reserve([{ id: 'app-first', base: 'site' }]),
    second.reserve([{ id: 'app-second', base: 'site' }]),
  ]);
  const reserved = await first.read();
  expect(Object.keys(reserved).sort()).toEqual(['app-first', 'app-second']);
  expect(Object.values(reserved).sort()).toEqual(['site', 'site-2']);
  await writeFile(file, '{');
  await expect(first.reserve([{ id: 'app-third', base: 'site' }])).rejects.toThrow(SyntaxError);
  expect(await readFile(file, 'utf8')).toBe('{');
});
