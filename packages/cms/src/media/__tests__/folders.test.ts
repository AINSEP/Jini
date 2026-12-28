import { expect, it, vi } from 'vitest';
import { createMediaFolders, createMediaFolderToolRegistrations, type FolderRepo, type MediaFolder } from '../folders.js';
import { listMediaPage } from '../list-page.js';
import type { MediaRecord } from '../types.js';

function fixture() {
  const byId = new Map<string, MediaFolder>();
  const markTrash = vi.fn(async ({ id, restore }: { id: string; restore: boolean }) => {
    const folder = byId.get(id)!;
    const updated = { ...folder, trashedAt: restore ? null : '2026-12-08', revision: folder.revision + '1' };
    byId.set(id, updated);
    return updated;
  });
  const moveItem = vi.fn(async () => ({ id: 'asset', version: 2, folderId: 'one' }) as MediaRecord);
  const repo: FolderRepo = {
    list: async () => ({ items: [], breadcrumb: [], nextCursor: null }),
    listAssets: async () => [],
    getItem: async ({ scope, id }) => scope === 'library' && id === 'asset'
      ? { id, folderId: 'one', version: 2, url: '/media/asset' } : null,
    async get({ id }) { return byId.get(id) ?? null; },
    async transaction({ work }) { return work({
      get: repo.get, save: async ({ folder }) => { byId.set(folder.id, folder); return folder; },
      countChildren: async ({ id }) => id === 'one' ? 1 : 0, markTrash, moveItem,
    }); },
  };
  return { repo, byId, markTrash, moveItem, service: createMediaFolders({ repo, mintId: () => 'new', now: () => '2026-12-08' }) };
}

it('does not read media folders from a model-supplied foreign scope', async () => {
  const { repo } = fixture();
  const list = vi.fn(repo.list);
  const folders = createMediaFolders({ repo: { ...repo, list }, mintId: () => 'new', now: () => 'now' });
  const registration = createMediaFolderToolRegistrations({ folders, policy: { authorize: () => 'allow' } })
    .find(({ descriptor }) => descriptor.id === 'media.folder.list')!;
  await registration.handler({ principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call',
    signal: new AbortController().signal, input: { scope: 'foreign', parentId: null } });
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ scope: 'owner' }));
  expect(list).not.toHaveBeenCalledWith(expect.objectContaining({ scope: 'foreign' }));
});

it.each([null, { kind: 'delete' }])('names the folder change field and the actions it accepts (%j)', change => {
  const { service } = fixture();
  const registration = createMediaFolderToolRegistrations({ folders: service, policy: { authorize: () => 'allow' } })
    .find(({ descriptor }) => descriptor.id === 'media.folder.change')!;
  expect(() => registration.handler({ principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call',
    signal: new AbortController().signal, input: { id: 'one', expectedRevision: '1', change } }))
    .toThrow('Set change.kind to rename, move, trash, or restore.');
});

it('creates idempotently and refuses cycles, missing parents, and non-empty folder trash', async () => {
  const { service, byId, markTrash } = fixture();
  const scope = 'library';
  const one = await service.create({ scope, id: 'one', parentId: null, name: 'Parent' });
  expect(await service.create({ scope, id: 'one', parentId: null, name: 'Parent' })).toEqual(one);
  await service.create({ scope, id: 'two', parentId: 'one', name: 'Child' });
  await expect(service.change({ scope, id: 'one', expectedRevision: one.revision, actorId: 'actor', change: { kind: 'move', parentId: 'two' } })).rejects.toThrow(/cycle/i);
  await expect(service.create({ scope, parentId: 'outside', name: 'Invalid' })).rejects.toThrow(/parent/i);
  await expect(service.change({ scope, id: 'one', expectedRevision: one.revision, actorId: 'actor', change: { kind: 'trash' } })).rejects.toThrow(/empty/i);
  expect(byId.get('one')).toEqual(one);
  expect(markTrash).not.toHaveBeenCalled();
});

it('restores only a folder that is in Trash', async () => {
  const { service, markTrash } = fixture();
  const scope = 'library';
  const active = await service.create({ scope, id: 'empty', parentId: null, name: 'Empty' });
  const change = { scope, id: active.id, actorId: 'owner' };
  await expect(service.change({ ...change, expectedRevision: active.revision, change: { kind: 'restore' } }))
    .rejects.toThrow('Only folders in Trash can be restored.');
  expect(markTrash).not.toHaveBeenCalled();
  const trashed = await service.change({ ...change, expectedRevision: active.revision, change: { kind: 'trash' } });
  await expect(service.change({ ...change, expectedRevision: trashed.revision, change: { kind: 'restore' } }))
    .resolves.toMatchObject({ id: active.id, trashedAt: null });
  expect(markTrash).toHaveBeenLastCalledWith({ ...change, expectedRevision: trashed.revision, restore: true });
});

it('moves the existing item with its revision and validates the target within the transaction', async () => {
  const { service, moveItem } = fixture();
  const scope = 'library';
  await service.create({ scope, id: 'one', parentId: null, name: 'Parent' });
  await expect(service.moveItem({ scope, id: 'asset', folderId: 'missing', expectedRevision: '1' })).rejects.toThrow(/parent/i);
  await expect(service.moveItem({ scope, id: 'asset', folderId: 'one', expectedRevision: '1' })).resolves.toMatchObject({ id: 'asset', folderId: 'one' });
  expect(moveItem).toHaveBeenCalledExactlyOnceWith({ scope, id: 'asset', folderId: 'one', expectedRevision: '1' });
  expect(await service.getItem({ scope, id: 'asset' })).toEqual({ id: 'asset', folderId: 'one', version: 2, url: '/media/asset' });
});

it('delegates bounded folder pages to the host instead of reading the entire library', async () => {
  const rows = Array.from({ length: 501 }, (_, id) => ({ id: String(id).padStart(3, '0'), createdAt: '2026-12-08' }) as MediaRecord);
  const list = vi.fn(async () => { throw new Error('unbounded list'); });
  const listAssets = vi.fn<FolderRepo['listAssets']>(async ({ after, limit }) => rows.filter(row => !after || row.id > after.id).slice(0, limit));
  let cursor: string | null = null;
  const seen: string[] = [];
  do {
    const page = await listMediaPage({ mediaRepo: { list } as never, workspaceId: 'library', library: false,
      input: { folderId: 'one', limit: 100, ...(cursor ? { cursor } : {}) } }, { folders: { listAssets } });
    seen.push(...page.media.map(row => row.id));
    cursor = page.nextCursor;
  } while (cursor && seen.length < 600);
  expect(seen).toEqual(rows.map(row => row.id));
  expect(list).not.toHaveBeenCalled();
  expect(listAssets.mock.calls.every(([arg]) => arg.folderId === 'one' && arg.limit === 101)).toBe(true);
});

it('moves a batch in one transaction using each asset revision and the principal scope', async () => {
  const { repo, moveItem } = fixture();
  const transactionStarted = vi.fn();
  const trackedRepo: FolderRepo = {
    ...repo,
    transaction(input) {
      transactionStarted();
      return repo.transaction(input);
    },
  };
  const folders = createMediaFolders({ repo: trackedRepo, mintId: () => 'new', now: () => 'now' });
  const selected = [{ id: 'first', expectedRevision: '4' }, { id: 'second', expectedRevision: '8' }];
  const registration = createMediaFolderToolRegistrations({ folders, policy: { authorize: () => 'allow' } })
    .find(({ descriptor }) => descriptor.id === 'media.move')!;
  await registration.handler({ principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call',
    signal: new AbortController().signal, input: { folderId: null, items: selected } });
  expect(transactionStarted).toHaveBeenCalledTimes(1);
  expect(moveItem.mock.calls).toEqual(selected.map(item => [{ ...item, scope: 'owner', folderId: null }]));
  await expect(async () => folders.moveItems({ scope: 'owner', folderId: null, items: [selected[0]!, selected[0]!] }))
    .rejects.toThrow('Each media item must appear only once.');
  expect(transactionStarted).toHaveBeenCalledTimes(1);
});
