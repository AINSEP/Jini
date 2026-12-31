import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateReadOnlyExtraDirs } from '@jini-ai/agent-runtime';
import { afterEach, expect, it, vi } from 'vitest';
import { createSiteFolderGrants, type SiteFolderGrantHost } from '../site-folder-grants.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'read-grants-')));
  cleanup.push(() => rmSync(base, { recursive: true, force: true }));
  const site = join(base, 'site');
  const folder = join(base, 'books');
  const alias = join(base, 'alias');
  mkdirSync(site);
  mkdirSync(folder);
  mkdirSync(join(folder, 'chapter'));
  symlinkSync(join(folder, 'chapter'), alias, 'dir');
  const confirm = vi.fn<SiteFolderGrantHost['confirm']>(async () => ({ confirmed: true, respondedBy: 'human' }));
  const onFolderCheckFailure = vi.fn();
  function open(ownerId = 'owner') {
    const db = new DatabaseSync(join(base, 'grants.db'));
    cleanup.push(() => db.close());
    return createSiteFolderGrants({ db, filesystemRoot: site, ownerId, confirm, onFolderCheckFailure, filesystem: { validateReadOnlyExtraDirs },
      ownsRun: ({ runId }) => runId === 'mine' });
  }
  const ctx = { principal: { id: 'owner' }, executionId: 'one', run: { id: 'mine' },
    input: { folder: alias + sep + '..' }, signal: new AbortController().signal };
  return { site, folder, alias, confirm, ctx, open, onFolderCheckFailure, launch: { runId: 'mine', filesystemRoot: site } };
}

it('resolves links before parent traversal, persists per owner and site and removes a single grant', async () => {
  const { open, ctx, folder, launch, confirm } = setup();
  const grants = open();
  expect(await grants.tools[1]!.handler(ctx)).toEqual({ granted: true, folder, readOnly: true });
  expect(confirm.mock.calls[0]![0].spec).toMatchObject({ humanOnly: true, keepHostCopy: true, details: [{}, { value: folder }] });
  const next = open();
  expect(await next.tools[0]!.handler(ctx)).toEqual({ folders: [folder], readOnly: true });
  expect(await next.readFolderGrants(launch)).toEqual([folder]);
  expect(await next.readFolderGrants({ ...launch, runId: 'other' })).toEqual([]);
  expect(await next.readFolderGrants({ ...launch, filesystemRoot: folder })).toEqual([]);
  expect(open('other').list()).toEqual([]);
  expect(next.remove({ folder })).toBe(true);
  expect(grants.list()).toEqual([]);
});

it('requires an explicit human answer and rechecks the folder on launch', async () => {
  const { open, ctx, folder, site, launch, confirm } = setup();
  const grants = open();
  const request = grants.tools[1]!.handler;
  await request({ ...ctx, principal: { id: 'other' } });
  await request({ ...ctx, run: { id: 'mine', unattended: true } });
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce({ confirmed: true, respondedBy: 'agent' })
    .mockResolvedValueOnce({ confirmed: true }).mockResolvedValueOnce({ confirmed: false, reason: 'declined' });
  for (let i = 0; i < 3; i++) expect(await request(ctx)).toEqual({ granted: false });
  expect(grants.list()).toEqual([]);
  expect(() => grants.add({ folder: site + sep + '..' })).toThrow();
  grants.add({ folder });
  renameSync(folder, folder + '-old');
  symlinkSync(site, folder, 'dir');
  expect(await grants.readFolderGrants(launch)).toEqual([]);
  expect(grants.remove({ folder })).toBe(true);
});

it('reports an unavailable directory and keeps its stored selection removable', async () => {
  const { open, folder, launch, onFolderCheckFailure } = setup();
  const grants = open();
  grants.add({ folder });
  renameSync(folder, folder + '-moved');
  expect(await grants.readFolderGrants(launch)).toEqual([]);
  expect(onFolderCheckFailure).toHaveBeenCalledWith({
    step: 'Check a granted folder', error: expect.objectContaining({ code: 'ENOENT' }),
  });
  expect(grants.remove({ folder })).toBe(true);
});
