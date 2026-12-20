import { statSync, type BigIntStats, type PathLike, type StatOptions, type Stats } from 'node:fs';
import { expect, it, vi } from 'vitest';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';
import type { PluginHostPort } from '@jini-ai/core/contracts/headless/plugin-host';
import { AgentPluginInstallError } from '../../core/install-errors.js';
import { createAgentPluginUpload, installUploadedAgentPlugin, previewUploadedAgentPlugin } from '../install-upload.js';
import { uploadFixture } from './upload-test-support.js';

const previous: InstalledAgentPlugin = { pluginId: 'demo', packageRoot: '/packages/demo/old', archiveDigest: 'a'.repeat(64),
  version: '1.0.0', files: [], skills: [] };

it('identical uploaded bytes return the installed revision without publication or activation writes', async () => {
  const first = uploadFixture();
  const f = uploadFixture({ initial: [first.candidate] });
  expect(await installUploadedAgentPlugin(f.input, f.options)).toEqual({ plugin: first.candidate, alreadyInstalled: true });
  expect(f.publish).not.toHaveBeenCalled();
  expect(f.lifecycle.setAgentPluginActivation).not.toHaveBeenCalled();
  expect(f.lifecycle.stageForRemoval).not.toHaveBeenCalled();
  expect(f.installed()).toEqual([first.candidate]);
});

it('an update naming a different plugin refuses before creating its lifecycle owner', async () => {
  const f = uploadFixture();
  await expect(installUploadedAgentPlugin({ ...f.input, update: { pluginId: 'other', expectedOldDigest: previous.archiveDigest } }, f.options))
    .rejects.toMatchObject({ name: 'AgentPluginUpdateError', code: 'PLUGIN_ID_MISMATCH',
      message: 'This package is a different plugin. Choose a package for the plugin you are updating.' });
  expect(f.createLifecycle).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
});

it('update identity admission uses the agent-plugin family and forwards provisioning and settings to the owner', async () => {
  const f = uploadFixture();
  const admissions: unknown[] = [];
  const pluginHost: PluginHostPort = {
    getPlugin: async () => null, findProviders: async () => [], getHostCapability: () => undefined,
    withInstallIdentity: async ({ candidate, run }) => { admissions.push(candidate); return run(); },
  };
  const mcpProvisioning = { provision: vi.fn(), remove: vi.fn(), setEnabled: vi.fn(), notifyRosterChanged: vi.fn() };
  const snapshotSettings = async () => ({ theme: 'night' });
  f.createLifecycle.mockImplementation((_input, options) => ({ updateAgentPlugin: async input => {
    if (!options.identityAdmission) throw new Error('missing identity admission');
    return options.identityAdmission({ id: 'publisher/demo', localId: 'demo', run: () => f.updateAgentPlugin(input) });
  } }));
  const update = { pluginId: 'demo', expectedOldDigest: previous.archiveDigest };
  const upload = createAgentPluginUpload(f.options);
  expect(await upload.installUploadedAgentPlugin({ ...f.input, update }, { pluginHost, mcpProvisioning, snapshotSettings }))
    .toEqual({ plugin: f.candidate, alreadyInstalled: false, enabled: true, warnings: [] });
  expect(f.createLifecycle.mock.calls[0]?.[0]).toEqual({ layout: f.layout });
  expect(f.createLifecycle.mock.calls[0]?.[1].mcpProvisioning).toBe(mcpProvisioning);
  expect(admissions).toEqual([{ id: 'publisher/demo', localId: 'demo', family: 'agent-plugin' }]);
  expect(f.updateAgentPlugin.mock.calls).toEqual([[{ ...f.input, ...update, layout: f.layout,
    archiveReader: f.options.archiveReader, snapshotSettings }]]);
  expect(f.publish).not.toHaveBeenCalled();
});

it.each([
  ['not requested', false, false, 'inactive', 'PLUGIN_ID_TAKEN', 'This plugin ID is already installed. Choose Replace existing version to upgrade it.'],
  ['bundled', true, true, 'inactive', 'PLUGIN_BUNDLED', 'A bundled plugin owns this ID and cannot be replaced by an uploaded plugin.'],
  ['active', true, false, 'active', 'PLUGIN_ENABLED', 'Switch off the installed plugin before replacing its version.'],
  ['undetermined', true, false, 'undetermined', 'PLUGIN_ENABLED', 'Switch off the installed plugin before replacing its version.'],
] as const)('replacement is refused when %s in preview and install', async (_label, replace, bundled, verdict, code, message) => {
  const f = uploadFixture({ initial: [previous] });
  vi.mocked(f.lifecycle.isAgentPluginRecordedAsBundled).mockResolvedValue(bundled);
  vi.mocked(f.lifecycle.resolveAgentPluginActivation).mockResolvedValue(verdict === 'undetermined'
    ? { verdict, reason: 'malformed-entry' } : { verdict });
  const input = { ...f.input, replace };
  for (const operation of [previewUploadedAgentPlugin, installUploadedAgentPlugin]) {
    await expect(operation(input, f.options)).rejects.toMatchObject({ name: 'AgentPluginUploadError', code, message });
  }
  expect(f.installed()).toEqual([previous]);
  expect(f.lifecycle.stageForRemoval).not.toHaveBeenCalled();
  expect(f.lifecycle.setAgentPluginActivation).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
});

it('preview and install refuse a semver downgrade even when replacement is explicitly allowed', async () => {
  const f = uploadFixture({ initial: [{ ...previous, version: '3.0.0' }] });
  for (const operation of [previewUploadedAgentPlugin, installUploadedAgentPlugin]) {
    await expect(operation({ ...f.input, replace: true }, f.options)).rejects.toMatchObject({
      code: 'PLUGIN_DOWNGRADE_REFUSED', message: 'Plugin downgrades are refused.',
    });
  }
  expect(f.installed()).toEqual([{ ...previous, version: '3.0.0' }]);
  expect(f.publish).not.toHaveBeenCalled();
});

it('the upload factory previews versionless replacements without inventing version fields or publishing', async () => {
  const f = uploadFixture({ initial: [{ ...previous, version: undefined }], version: '' });
  const preview = await createAgentPluginUpload(f.options).previewUploadedAgentPlugin({ ...f.input, replace: true });
  expect(preview).toStrictEqual({ pluginId: 'demo', digest: f.candidate.archiveDigest, skills: ['write'],
    warning: 'Trust: local / unverified publisher. Uploaded Agent Plugin code is not trusted to run. Skills can guide the assistant.' });
  expect(f.publish).not.toHaveBeenCalled();
  expect(f.lifecycle.setAgentPluginActivation).not.toHaveBeenCalled();
  expect(f.installed()).toEqual([{ ...previous, version: undefined }]);
});

it('preview reports only differing installed release versions and never stages packages', async () => {
  const f = uploadFixture({ initial: [previous, { ...previous, pluginId: 'unrelated', version: '9.0.0' }] });
  expect(await previewUploadedAgentPlugin({ ...f.input, replace: true }, f.options)).toEqual({
    pluginId: 'demo', version: '2.0.0', digest: f.candidate.archiveDigest, skills: ['write'], upgradeFrom: ['1.0.0'],
    warning: 'Trust: local / unverified publisher. Uploaded Agent Plugin code is not trusted to run. Skills can guide the assistant.',
  });
  expect(f.lifecycle.stageForRemoval).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
});

it.each(['ENOENT', 'EACCES'] as const)('missing partial publications permit restoration, while other inspection faults remain visible (%s)', async code => {
  const f = uploadFixture({ initial: [previous] });
  const failure = new Error('publication failed');
  const statFailure = Object.assign(new Error('cannot inspect partial package'), { code });
  const events: string[] = [];
  f.publish.mockRejectedValueOnce(failure);
  const lstat: typeof f.options.lstat = async () => { events.push('stat'); throw statFailure; };
  vi.mocked(f.lifecycle.restoreStagedTrees).mockImplementation(async ({ cause }) => { events.push('restore'); return cause; });
  await expect(installUploadedAgentPlugin({ ...f.input, replace: true }, { ...f.options, lstat }))
    .rejects.toBe(code === 'ENOENT' ? failure : statFailure);
  expect(events).toEqual(code === 'ENOENT' ? ['stat', 'restore'] : ['stat']);
  expect(f.lifecycle.removeFrozenPackageTree).not.toHaveBeenCalled();
  expect(f.installed()).toEqual([previous]);
});

it('a versionless installed revision can be replaced without inventing an upgrade version or rewriting activation', async () => {
  const old = { ...previous, version: undefined };
  const f = uploadFixture({ initial: [old] });
  expect(await installUploadedAgentPlugin({ ...f.input, replace: true }, f.options)).toStrictEqual({ plugin: f.candidate, alreadyInstalled: false });
  expect(f.installed()).toEqual([f.candidate]);
  expect(f.lifecycle.setAgentPluginActivation).not.toHaveBeenCalled();
  expect(f.lifecycle.removeFrozenPackageTree).toHaveBeenCalledExactlyOnceWith({ root: old.packageRoot + '.removed' });
});

it('a failed fresh publication leaves its provenance record but never probes or removes an existing package tree', async () => {
  const f = uploadFixture();
  const failure = new Error('new package could not publish');
  f.publish.mockRejectedValueOnce(failure);
  const inspected: string[] = [];
  const lstat: typeof f.options.lstat = async target => { inspected.push(String(target)); throw new Error('fresh uploads must not inspect installed trees'); };
  await expect(installUploadedAgentPlugin(f.input, { ...f.options, lstat })).rejects.toBe(failure);
  expect(f.lifecycle.setAgentPluginActivation).toHaveBeenCalledExactlyOnceWith({
    workspaceRoot: '/upload-tests/ws/ws', pluginId: 'demo', enabled: true, actor: 'owner',
  }, { origin: 'operator-installed' });
  expect(inspected).toEqual([]);
  expect(f.activations()).toEqual({ schemaVersion: 1, plugins: {
    demo: { enabled: true, origin: 'operator-installed', updatedBy: 'owner', updatedAt: '2026-11-29T00:00:00.000Z' },
  } });
  expect(f.lifecycle.removeFrozenPackageTree).not.toHaveBeenCalled();
  expect(f.lifecycle.restoreStagedTrees).toHaveBeenCalledExactlyOnceWith({ staged: [], cause: failure });
  expect(f.installed()).toEqual([]);
});

it.each(['empty archive', 'two package folders'] as const)('refuses an ambiguous or absent package root (%s)', async scenario => {
  const f = uploadFixture();
  const archiveReader: typeof f.options.archiveReader = { async *entries() {
    if (scenario === 'empty archive') yield { kind: 'directory', entryPath: '' };
    else for (const prefix of ['first', 'second']) yield { kind: 'file', entryPath: prefix + '/plugin.json',
      async *openReadStream() { yield Buffer.from('{"name":"demo"}'); } };
  } };
  for (const operation of [previewUploadedAgentPlugin, installUploadedAgentPlugin]) {
    await expect(operation(f.input, { ...f.options, archiveReader })).rejects.toMatchObject({
      code: 'MANIFEST_MISSING', message: 'the archive does not contain a plugin.json at its root or inside one top-level folder',
    });
  }
  expect(f.lifecycle.installAgentPlugin).not.toHaveBeenCalled();
});

it('rollback does not remove a non-directory at the failed publication destination', async () => {
  const f = uploadFixture({ initial: [previous] });
  const failure = new Error('publication failed');
  f.publish.mockRejectedValueOnce(failure);
  // Preserve lstat's overloads using real regular-file Stats for either bigint mode.
  function lstat(target: PathLike, opts?: StatOptions & { bigint?: false | undefined }): Promise<Stats>;
  function lstat(target: PathLike, opts: StatOptions & { bigint: true }): Promise<BigIntStats>;
  function lstat(target: PathLike, opts?: StatOptions): Promise<Stats | BigIntStats>;
  async function lstat(_target: PathLike, opts?: StatOptions): Promise<Stats | BigIntStats> {
    // A literal bigint value selects a non-optional statSync overload.
    return opts?.bigint
      ? statSync(new URL(import.meta.url), { ...opts, bigint: true, throwIfNoEntry: true })
      : statSync(new URL(import.meta.url), { ...opts, bigint: false, throwIfNoEntry: true });
  }
  await expect(installUploadedAgentPlugin({ ...f.input, replace: true }, { ...f.options, lstat })).rejects.toBe(failure);
  expect(f.lifecycle.removeFrozenPackageTree).not.toHaveBeenCalled();
  expect(f.lifecycle.restoreStagedTrees).toHaveBeenCalledExactlyOnceWith({
    staged: [{ original: previous.packageRoot, quarantined: previous.packageRoot + '.removed', originalMode: 0o555 }], cause: failure,
  });
});

it('a parsed but invalid manifest is refused before extraction in preview and install', async () => {
  const f = uploadFixture();
  const archiveReader: typeof f.options.archiveReader = { async *entries() {
    yield { kind: 'file', entryPath: 'plugin.json', async *openReadStream() { yield Buffer.from('[]'); } };
  } };
  for (const operation of [previewUploadedAgentPlugin, installUploadedAgentPlugin]) {
    const refusal = operation(f.input, { ...f.options, archiveReader });
    await expect(refusal).rejects.toBeInstanceOf(AgentPluginInstallError);
    await expect(refusal).rejects.toMatchObject({ code: 'MANIFEST_INVALID', message: 'plugin.json failed validation: plugin.json must be a JSON object' });
  }
  expect(f.lifecycle.installAgentPlugin).not.toHaveBeenCalled();
});

it('a wrapped package preserves directory entries and ignores only the wrapper and archiver metadata', async () => {
  const f = uploadFixture();
  const read = vi.fn(async function* (_required: Record<string, never>) {
    yield Buffer.from('{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"demo"}');
  });
  const seen: string[] = [];
  const archiveReader: typeof f.options.archiveReader = { async *entries() {
    yield { kind: 'directory', entryPath: 'wrapped/' };
    yield { kind: 'directory', entryPath: 'wrapped/skills/' };
    yield { kind: 'file', entryPath: 'wrapped/plugin.json', openReadStream: read };
    yield { kind: 'file', entryPath: '__MACOSX/._plugin.json', openReadStream: async function* () { throw new Error('metadata must not open'); } };
  } };
  vi.mocked(f.lifecycle.installAgentPlugin).mockImplementation(async (input, options = {}) => {
    expect(options).toEqual({ previewOnly: true });
    for await (const entry of input.archiveReader.entries({ archive: input.archive })) {
      seen.push(entry.entryPath);
      if (entry.kind === 'file') for await (const _chunk of entry.openReadStream({})) { /* consume file */ }
    }
    return f.candidate;
  });
  const preview = await previewUploadedAgentPlugin(f.input, { ...f.options, archiveReader });
  expect(preview.pluginId).toBe('demo');
  expect(seen).toEqual(['skills/', 'plugin.json']);
  expect(read.mock.calls).toEqual([[{}], [{}]]);
  expect(f.publish).not.toHaveBeenCalled();
});

it('provisions MCP connections after a new upload is published and enabled', async () => {
  const f = uploadFixture({ files: ['plugin.json', 'mcp.json'] });
  const provision = vi.fn(async () => {
    expect(f.installed()).toEqual([f.candidate]);
    expect(f.activations().plugins[f.candidate.pluginId]?.enabled).toBe(true);
  });
  const notifyRosterChanged = vi.fn(async () => {});
  await expect(installUploadedAgentPlugin(f.input, { ...f.options, mcpProvisioning: {
    provision, notifyRosterChanged, setEnabled: vi.fn(), remove: vi.fn(),
  } })).resolves.toEqual({ plugin: f.candidate, alreadyInstalled: false });
  expect(provision).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws', installed: f.candidate });
  expect(notifyRosterChanged).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws' });
});
