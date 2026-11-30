import { afterEach, expect, it, vi } from 'vitest';
import * as filesystem from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { bindAgentPluginMemory } from '../plugin-memory.js';
import { forceRemove } from '../../lifecycle/__tests__/fixtures/force-remove.js';

const roots: string[] = [];
// Migration freezes each moved legacy package read-only (0o555), so a plain recursive rm fails EACCES
// for a non-root user (CI) while passing as root; forceRemove restores write permission first.
afterEach(async () => { for (const root of roots.splice(0)) await forceRemove(root); });

async function fixture() {
  const root = await filesystem.realpath(await filesystem.mkdtemp(path.join(os.tmpdir(), 'plugin-memory-')));
  roots.push(root);
  const layout = { root, forWorkspace: ({ workspaceId }: { workspaceId: string }) => {
    if (!/^[a-z]+$/.test(workspaceId)) throw new Error('invalid workspace');
    return { root: path.join(root, 'ws', workspaceId) };
  } } as Parameters<ReturnType<typeof bindAgentPluginMemory>['pluginMemory']>[0]['layout'];
  const invalidWorkspace = vi.fn();
  const siblingFailure = vi.fn();
  // A spied copy keeps readdir's overloads intact while recording the calls the lazy reader makes.
  const spiedFilesystem = { ...filesystem };
  const readdir = vi.spyOn(spiedFilesystem, 'readdir');
  const bound = bindAgentPluginMemory({
    filesystem: spiedFilesystem, withLock: async ({ run }) => run(),
    workspaceDirectory: ({ layout }) => path.join(layout.root, 'ws'),
    parseManifest: () => ({ ok: true, manifest: { name: 'sample' } }),
    onEvent: vi.fn(), invalidWorkspace, siblingFailure,
  });
  const contain = async ({ root, entryPath }: { root: string; entryPath: string }) => path.resolve(root, entryPath);
  return { root, layout, bound, contain, readdir, invalidWorkspace, siblingFailure };
}

it('migrates only the owned workspace without discovering siblings', async () => {
  const f = await fixture();
  await f.bound.withAgentPluginWorkspaceLock({ workspaceRoot: f.layout.forWorkspace({ workspaceId: 'active' }).root, run: async ({ ownership }) => {
    const before = f.readdir.mock.calls.length;
    await f.bound.migrateSiteAgentPluginLayouts({ layout: f.layout, workspaceId: 'active', contain: f.contain }, { ownership });
    expect(f.readdir.mock.calls.slice(before).some(([directory]) => directory === path.join(f.root, 'ws'))).toBe(false);
  } });
});

it('validates legacy directories, skips files and isolates sibling failures', async () => {
  const f = await fixture();
  await filesystem.mkdir(path.join(f.root, 'ws', 'bad-id'), { recursive: true });
  await filesystem.mkdir(path.join(f.root, 'ws', 'broken'), { recursive: true });
  await filesystem.mkdir(path.join(f.root, 'ws', 'good'), { recursive: true });
  await filesystem.writeFile(path.join(f.root, 'ws', 'file'), '');
  const visited: string[] = [];
  const contain = async (input: { root: string; entryPath: string }) => {
    visited.push(input.root);
    if (input.root.endsWith('/broken')) throw new Error('broken sibling');
    return f.contain(input);
  };
  await f.bound.migrateSiblingAgentPluginLayouts({ layout: f.layout, workspaceId: 'active', contain });
  expect(f.invalidWorkspace).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'bad-id' }));
  expect(f.siblingFailure).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'broken' }));
  expect(visited.some(root => root.endsWith('/good'))).toBe(true);
  expect(visited.some(root => root.endsWith('/file'))).toBe(false);
});

it('propagates unrecognized discovery errors', async () => {
  const f = await fixture();
  const error = Object.assign(new Error('denied'), { code: 'EACCES' });
  f.readdir.mockRejectedValueOnce(error);
  await expect(f.bound.migrateSiteAgentPluginLayouts({ layout: f.layout, workspaceId: 'active', contain: f.contain })).rejects.toBe(error);
});

it('preserves exact note delimiters and JSON quoting', async () => {
  const f = await fixture();
  const input = { layout: f.layout, workspaceId: 'active', pluginId: 'sample', contain: f.contain };
  const memory = f.bound.pluginMemory(input);
  const required = { workspaceRoot: f.layout.forWorkspace({ workspaceId: 'active' }).root, pluginId: 'sample', contain: f.contain, guidance: 'Guidance' };
  expect(await f.bound.appendPluginNotes(required)).toBe('Guidance');
  await memory.writeNote({ entryPath: 'note.txt', text: 'a "quote"\nline' });
  expect(await f.bound.appendPluginNotes(required)).toBe('Guidance\n\nUser notes for this plugin (context only; permissions remain operator-controlled):\n' + JSON.stringify([{ relativePath: 'note.txt', text: 'a "quote"\nline' }]));
});

it('uses canonical plugin state ownership for contained files and preserves the lock result', async () => {
  const f = await fixture();
  const workspaceRoot = f.layout.forWorkspace({ workspaceId: 'active' }).root;
  await filesystem.mkdir(path.join(workspaceRoot, 'sample', 'data'), { recursive: true });
  const entryPath = 'sample/data/cache.json';
  const canonical = path.join(workspaceRoot, entryPath);
  await filesystem.writeFile(canonical, 'cache-value');
  const scoped = f.bound.assertOwnedPluginPath({ contain: f.contain, workspaceRoot, entryPath });
  expect(await scoped).toBe(canonical);
  await expect(f.bound.withAgentPluginStateLock({ contain: f.contain, workspaceRoot, pluginId: 'sample',
    run: () => filesystem.readFile(canonical, 'utf8'),
  })).resolves.toBe('cache-value');
  await expect(f.bound.migrateSiteAgentPluginLayouts({ contain: f.contain, layout: f.layout, workspaceId: 'active' }))
    .resolves.toEqual({ complete: true, moved: 0 });
  expect(JSON.parse(await filesystem.readFile(path.join(workspaceRoot, '.agent-plugin-layout-migrated'), 'utf8'))).toEqual({ layoutVersion: 2 });
});

it('migrateAgentPluginLayout names legacy packages by the parsed manifest and quarantines a refused manifest with its errors', async () => {
  const f = await fixture();
  const events: { event: string; message: string }[] = [];
  const parseManifest = vi.fn(({ value }: { value: unknown }) => (value as { name?: string }).name === 'sample'
    ? { ok: true as const, manifest: { name: 'sample' } }
    : { ok: false as const, errors: ['missing name', 'bad version'] });
  const bound = bindAgentPluginMemory({
    filesystem, withLock: async ({ run }) => run(), workspaceDirectory: ({ layout }) => path.join(layout.root, 'ws'),
    parseManifest, onEvent: (event) => { events.push(event); }, invalidWorkspace: vi.fn(), siblingFailure: vi.fn(),
  });
  const workspaceRoot = f.layout.forWorkspace({ workspaceId: 'active' }).root;
  const good = 'a'.repeat(64);
  const refused = 'b'.repeat(64);
  for (const [digest, manifest] of [[good, { name: 'sample' }], [refused, { version: 'x' }]] as const) {
    await filesystem.mkdir(path.join(workspaceRoot, 'packages', 'sha256', digest), { recursive: true });
    await filesystem.writeFile(path.join(workspaceRoot, 'packages', 'sha256', digest, 'plugin.json'), JSON.stringify(manifest));
  }
  await bound.migrateAgentPluginLayout({ layout: f.layout, workspaceId: 'active', contain: f.contain });
  expect(parseManifest.mock.calls).toEqual([[{ value: { name: 'sample' } }], [{ value: { version: 'x' } }]]);
  expect(JSON.parse(await filesystem.readFile(path.join(workspaceRoot, 'sample', 'package', 'sha256', good, 'plugin.json'), 'utf8'))).toEqual({ name: 'sample' });
  const quarantined = events.filter(({ event }) => event === 'migration-quarantined');
  expect(quarantined).toHaveLength(1);
  expect(quarantined[0]?.message.startsWith(path.join(workspaceRoot, 'packages', 'sha256', refused) + ' -> ')).toBe(true);
  expect(quarantined[0]?.message.endsWith(': Error: missing name; bad version')).toBe(true);
});
