import assert from 'node:assert/strict';
import * as filesystem from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { createPluginMemoryBindings, migrateSiblingAgentPluginLayouts, migrateSiteAgentPluginLayouts } from '../memory.js';
import { migratePluginLayout, withWorkspaceMigrationLock } from '@jini-ai/agent-plugins/persistent-state';
import { createAgentPluginSiteLayout } from '../../lifecycle/layout.js';
import { createAgentPluginLayout } from "../../lifecycle/layout.js";
import { parseAgentPluginManifest } from "../../lifecycle/manifest.js";
// Migration freezes each moved legacy package read-only (0o555): a plain recursive rm fails EACCES for a
// non-root user (CI) while passing as root, so every root that may hold a migrated package uses forceRemove.
import { forceRemove } from "../../lifecycle/__tests__/fixtures/force-remove.js";

test('sibling migration locks finish before the active workspace lock is acquired', async () => {
  const root = await filesystem.mkdtemp(path.join(tmpdir(), 'plugin-migration-'));
  const order: string[] = []; let held = false;
  const effects = { filesystem, contain: async ({ root, entryPath }: { root: string; entryPath: string }) => path.resolve(root, entryPath),
    withLock: async <T>({ lockPath, run }: { lockPath: string; run(): Promise<T> }): Promise<T> => {
      assert.equal(held, false, 'workspace locks must not nest'); held = true; order.push(lockPath);
      try { return await run(); } finally { held = false; }
    } };
  const layout = createAgentPluginSiteLayout({ siteDir: root, rootOverride: root, diagnostics: { rootOverride: () => new Error('root'), workspaceId: () => new Error('workspace'), pluginId: () => new Error('plugin'), pluginDataId: () => new Error('data'), memoryKind: () => new Error('memory') } });
  const required = { ...effects, layout, workspaceId: 'active',
    migrateAgentPluginLayout: ({ workspaceId }: { workspaceId: string }, options = {}) => migratePluginLayout({ ...effects, workspaceRoot: layout.forWorkspace({ workspaceId }).root, parsePluginId: () => 'demo', onEvent: () => { assert.equal(held, true, 'migration effects require the workspace lock'); } }, options),
    warnInvalidWorkspace: ({ error }: { error: unknown }) => { throw error; }, warnMigration: ({ error }: { error: unknown }) => { throw error; } };
  try {
    await filesystem.mkdir(path.join(root, 'ws', 'active'), { recursive: true });
    await filesystem.mkdir(path.join(root, 'ws', 'sibling'), { recursive: true });
    await migrateSiblingAgentPluginLayouts(required);
    await withWorkspaceMigrationLock({ ...effects, workspaceRoot: layout.forWorkspace({ workspaceId: 'active' }).root,
      run: ({ ownership }) => migrateSiteAgentPluginLayouts(required, { ownership }) });
    assert.equal(order.length, 2);
    assert.ok(order[0]!.includes(`${path.sep}sibling${path.sep}`));
    assert.ok(order[1]!.includes(`${path.sep}active${path.sep}`));
  } finally { await forceRemove(root); }
});

test('site memory bindings preserve exact note context and use the active workspace migration result', async () => {
  const root = await filesystem.realpath(await filesystem.mkdtemp(path.join(tmpdir(), 'jini-site-memory-')));
  const layout = { ...createAgentPluginLayout({ root }), workspacesDir: path.join(root, 'ws') };
  const contain = async ({ root, entryPath }: { root: string; entryPath: string }) => path.resolve(root, entryPath);
  const locks: string[] = [];
  const bindings = createPluginMemoryBindings({
    filesystem, withLock: async ({ lockPath, run }) => { locks.push(lockPath); return run(); },
    parseManifest: parseAgentPluginManifest, onEvent: () => {},
    warnInvalidWorkspace: ({ error }) => { throw error; },
    warnMigration: ({ error }) => { throw error; },
  });
  const activeRoot = layout.forWorkspace({ workspaceId: 'active' }).root;
  try {
    const legacyDigest = 'c'.repeat(64);
    const legacyPath = path.join(activeRoot, 'packages', 'sha256', legacyDigest);
    await filesystem.mkdir(legacyPath, { recursive: true });
    await filesystem.mkdir(layout.forWorkspace({ workspaceId: 'sibling' }).root, { recursive: true });
    await filesystem.writeFile(path.join(legacyPath, 'plugin.json'), JSON.stringify({
      '$schema': 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'notes', version: '1.0.0',
    }));
    assert.deepEqual(await bindings.migrateSiteAgentPluginLayouts({ layout, workspaceId: 'active', contain }), { complete: true, moved: 1 });
    assert.equal(await filesystem.readFile(path.join(activeRoot, 'notes', 'package', 'sha256', legacyDigest, 'plugin.json'), 'utf8'),
      '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"notes","version":"1.0.0"}');
    assert.deepEqual(JSON.parse(await filesystem.readFile(path.join(root, 'ws', 'sibling', '.agent-plugin-layout-migrated'), 'utf8')), { layoutVersion: 2 });
    const request = { contain, workspaceRoot: activeRoot, pluginId: 'notes', guidance: 'Stock guidance' };
    assert.equal(await bindings.appendPluginNotes(request), 'Stock guidance');
    const memory = bindings.pluginMemory({ layout, workspaceId: 'active', contain, pluginId: 'notes' });
    await memory.learned.write({ entryPath: 'remote.md', text: 'Learned content' });
    await memory.writeNote({ entryPath: 'context.md', text: 'Use "brown".\nSecond line.' });
    assert.equal(await bindings.appendPluginNotes(request), 'Stock guidance\n\nUser notes for this plugin (context only; permissions remain operator-controlled):\n' +
      '[{"relativePath":"context.md","text":"Use \\"brown\\".\\nSecond line."}]');
    assert.equal(locks.some(lock => lock.startsWith(path.join(root, 'ws', 'sibling') + path.sep)), true);
  } finally { await forceRemove(root); }
});

test('workspace discovery skips files and invalid ids, reports failed siblings and continues', async () => {
  const root = await filesystem.mkdtemp(path.join(tmpdir(), 'jini-sibling-memory-'));
  const layout = { ...createAgentPluginLayout({ root }), workspacesDir: path.join(root, 'ws') };
  const good = layout.forWorkspace({ workspaceId: 'good' }).root;
  const invalid: string[] = [];
  const failures: unknown[] = [];
  const migrated: string[] = [];
  const fault = new Error('sibling migration fault');
  try {
    for (const id of ['bad!id', 'broken', 'good', 'active']) await filesystem.mkdir(path.join(root, 'ws', id), { recursive: true });
    await filesystem.writeFile(path.join(root, 'ws', 'file'), '');
    await migrateSiblingAgentPluginLayouts({
      filesystem, layout, workspaceId: 'active',
      migrateAgentPluginLayout: async ({ workspaceId }) => {
        if (workspaceId === 'broken') throw fault;
        migrated.push(layout.forWorkspace({ workspaceId }).root);
        return { complete: true, moved: 1 };
      },
      warnInvalidWorkspace: ({ name }) => invalid.push(name),
      warnMigration: entry => failures.push(entry),
    });
    assert.deepEqual(invalid, ['bad!id']);
    assert.deepEqual(failures, [{ workspaceId: 'broken', error: fault }]);
    assert.deepEqual(migrated, [good]);
  } finally { await forceRemove(root); }
});

test('a site with no workspaces directory yet migrates only the active workspace', async () => {
  const root = await filesystem.realpath(await filesystem.mkdtemp(path.join(tmpdir(), 'jini-site-memory-')));
  try {
    const layout = { ...createAgentPluginLayout({ root }), workspacesDir: path.join(root, 'ws') };
    const migrated: string[] = [];
    const result = await migrateSiteAgentPluginLayouts({
      filesystem, layout, workspaceId: 'active',
      migrateAgentPluginLayout: async ({ workspaceId }) => { migrated.push(workspaceId); return { complete: true, moved: 3 }; },
      warnInvalidWorkspace: ({ error }) => { throw error; }, warnMigration: ({ error }) => { throw error; },
    });
    assert.deepEqual(migrated, ['active']);
    assert.deepEqual(result, { complete: true, moved: 3 });
  } finally { await forceRemove(root); }
});

for (const [label, failure] of [['null', null], ['a string', 'disk gone'], ['an error without a code', new Error('no code')], ['a non-ENOENT code', Object.assign(new Error('denied'), { code: 'EACCES' })]] as const) {
  test(`workspace discovery rethrows ${label} from the directory read and migrates nothing`, async () => {
    const layout = { ...createAgentPluginLayout({ root: '/site-fixture' }), workspacesDir: path.join('/site-fixture', 'ws') };
    const migrated: string[] = [];
    const readdir = async (directory: string) => { assert.equal(directory, path.join('/site-fixture', 'ws')); throw failure; };
    const outcome = await migrateSiteAgentPluginLayouts({
      filesystem: { ...filesystem, readdir: readdir as typeof filesystem.readdir }, layout, workspaceId: 'active',
      migrateAgentPluginLayout: async ({ workspaceId }) => { migrated.push(workspaceId); return { complete: true, moved: 0 }; },
      warnInvalidWorkspace: () => {}, warnMigration: () => {},
    }).then(() => 'resolved', (error: unknown) => error);
    assert.equal(outcome, failure);
    assert.deepEqual(migrated, []);
  });
}

test('bound migration quarantines a legacy package whose manifest the injected parser refuses, naming its errors', async () => {
  const root = await filesystem.realpath(await filesystem.mkdtemp(path.join(tmpdir(), 'jini-site-memory-')));
  try {
    const layout = { ...createAgentPluginLayout({ root }), workspacesDir: path.join(root, 'ws') };
    const contain = async ({ root, entryPath }: { root: string; entryPath: string }) => path.resolve(root, entryPath);
    const events: { event: string; message: string }[] = [];
    const bindings = createPluginMemoryBindings({
      filesystem, withLock: async ({ run }) => run(),
      parseManifest: () => ({ ok: false, errors: ['name is required', 'version is required'] }),
      onEvent: (event) => { events.push(event); },
      warnInvalidWorkspace: ({ error }) => { throw error; }, warnMigration: ({ error }) => { throw error; },
    });
    const legacy = path.join(layout.forWorkspace({ workspaceId: 'active' }).root, 'packages', 'sha256', 'd'.repeat(64));
    await filesystem.mkdir(legacy, { recursive: true });
    await filesystem.writeFile(path.join(legacy, 'plugin.json'), '{}');
    await bindings.migrateAgentPluginLayout({ layout, workspaceId: 'active', contain });
    const quarantined = events.filter(({ event }) => event === 'migration-quarantined');
    assert.equal(quarantined.length, 1);
    assert.ok(quarantined[0]?.message.startsWith(`${legacy} -> `));
    assert.ok(quarantined[0]?.message.endsWith(': Error: name is required; version is required'));
  } finally { await forceRemove(root); }
});

test('bound sibling migration skips the active workspace, and bound site migration under a held lock migrates only the active one without relocking', async () => {
  const root = await filesystem.realpath(await filesystem.mkdtemp(path.join(tmpdir(), 'jini-site-memory-')));
  try {
    const layout = { ...createAgentPluginLayout({ root }), workspacesDir: path.join(root, 'ws') };
    const contain = async ({ root, entryPath }: { root: string; entryPath: string }) => path.resolve(root, entryPath);
    const locks: string[] = [];
    const withLock = async <T>({ lockPath, run }: { lockPath: string; run(): Promise<T> }): Promise<T> => { locks.push(lockPath); return run(); };
    const bindings = createPluginMemoryBindings({
      filesystem, withLock, parseManifest: parseAgentPluginManifest, onEvent: () => {},
      warnInvalidWorkspace: ({ error }) => { throw error; }, warnMigration: ({ error }) => { throw error; },
    });
    const activeRoot = layout.forWorkspace({ workspaceId: 'active' }).root;
    const siblingRoot = layout.forWorkspace({ workspaceId: 'sibling' }).root;
    await filesystem.mkdir(activeRoot, { recursive: true });
    await filesystem.mkdir(siblingRoot, { recursive: true });
    const marker = (workspaceRoot: string) => filesystem.readFile(path.join(workspaceRoot, '.agent-plugin-layout-migrated'), 'utf8').then(JSON.parse, () => 'absent');

    await bindings.migrateSiblingAgentPluginLayouts({ layout, workspaceId: 'active', contain });
    assert.deepEqual(await marker(siblingRoot), { layoutVersion: 2 });
    assert.equal(await marker(activeRoot), 'absent');
    assert.equal(locks.length, 1);
    assert.ok(locks[0]!.startsWith(siblingRoot));

    const result = await withWorkspaceMigrationLock({ filesystem, withLock, workspaceRoot: activeRoot,
      run: ({ ownership }) => bindings.migrateSiteAgentPluginLayouts({ layout, workspaceId: 'active', contain }, { ownership }) });
    assert.deepEqual(result, { complete: true, moved: 0 });
    assert.deepEqual(await marker(activeRoot), { layoutVersion: 2 });
    assert.equal(locks.length, 2, 'the held ownership is reused, not reacquired');
    assert.ok(locks[1]!.startsWith(activeRoot));
  } finally { await forceRemove(root); }
});
