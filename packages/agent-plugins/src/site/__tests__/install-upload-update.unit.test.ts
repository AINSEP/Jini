import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { BigIntStats, PathLike, StatOptions, Stats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { test } from 'vitest';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';
import { parseAgentPluginManifest } from '../../lifecycle/manifest.js';
import { readInstalledAgentPluginIdentity } from '../../lifecycle/host-tools/index.js';
import { AgentPluginUpdateError } from '../../core/update-error.js';
import { createAgentPluginSiteLayout } from '../../lifecycle/layout.js';
import { createAgentPluginUpload, installUploadedAgentPlugin, type InstallUploadedAgentPluginOptional } from '../install-upload.js';
import type { AgentPluginsInstallToolDeps } from '../install-tool.js';

function makeDeps({ oldInstalled, previous, candidate, order }: {
  oldInstalled: boolean; previous: InstalledAgentPlugin; candidate: InstalledAgentPlugin; order: string[];
}): InstallUploadedAgentPluginOptional {
  let installed = oldInstalled ? [previous] : [];
  const layout = createAgentPluginSiteLayout({ siteDir: '/site', rootOverride: '/plugins', diagnostics: { rootOverride: () => new Error('root'), workspaceId: () => new Error('workspace'), pluginId: () => new Error('plugin'), pluginDataId: () => new Error('data'), memoryKind: () => new Error('memory') } });
  return { layout, parseManifest: parseAgentPluginManifest, readInstallIdentity: readInstalledAgentPluginIdentity, sha256: (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex'), archiveReader: { async *entries() { const manifest = Buffer.from(JSON.stringify({ '$schema': 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'demo', description: 'Demo' }));
    yield { kind: 'file', entryPath: 'plugin.json', declaredBytes: manifest.length, openReadStream: async function* () { yield manifest; } }; } },
    lifecycle: { installAgentPlugin: async (_input, options) => {
        if (!options?.publishGuard) throw new Error('publish guard missing');
        return options.publishGuard({ plugin: candidate, publish: async () => { order.push('publish'); installed = [candidate]; return candidate; } }, {});
      },
      listInstalledPlugins: async () => installed,
      setAgentPluginActivation: async ({ pluginId, enabled, actor }, { origin = 'operator-installed' } = {}) => {
        order.push('off');
        return { schemaVersion: 1, plugins: { [pluginId]: { enabled, origin, updatedAt: '2026-11-01T00:00:00Z', updatedBy: actor } } };
      },
      isAgentPluginRecordedAsBundled: async () => false,
      resolveAgentPluginActivation: async () => ({ verdict: 'inactive' }),
      stageForRemoval: async () => { throw new Error('unexpected removal staging'); },
      restoreStagedTrees: async () => { throw new Error('unexpected tree restoration'); },
      removeFrozenPackageTree: async () => { throw new Error('unexpected package removal'); },
    },
    createLifecycle: () => ({ updateAgentPlugin: async () => { throw new AgentPluginUpdateError({ code: 'PLUGIN_DOWNGRADE_REFUSED', message: 'Rejected update' }); } }),
    maxAgentPluginInstallArchiveBytes: () => 1000000, contain: async () => '/contained', assertOwnedPluginPath: async () => '/contained',
    snapshotSettings: async () => ({}), lstat: async () => { throw new Error('not reached'); }, warnCleanup: () => {},
  };
}

function fixture(oldInstalled = false) {
  const archive = Buffer.from('archive'); const expectedSha256 = createHash('sha256').update(archive).digest('hex');
  const order: string[] = [];
  const previous: InstalledAgentPlugin = { pluginId: 'demo', archiveDigest: 'old', packageRoot: '/old', version: '1.0.0', files: [], skills: [] };
  const candidate: InstalledAgentPlugin = { ...previous, archiveDigest: expectedSha256, version: '1.1.0', packageRoot: '/new' };
  const optional = makeDeps({ oldInstalled, previous, candidate, order });
  return { required: { archive, expectedSha256, workspaceId: 'ws', actor: 'owner' }, optional, previous, order };
}

// Preserve lstat's overloads while using real regular-file metadata for the cleanup boundary.
function regularFileStat(path: PathLike, options?: StatOptions & { bigint?: false | undefined }): Promise<Stats>;
function regularFileStat(path: PathLike, options: StatOptions & { bigint: true }): Promise<BigIntStats>;
function regularFileStat(path: PathLike, options?: StatOptions): Promise<Stats | BigIntStats>;
function regularFileStat(_path: PathLike, options?: StatOptions): Promise<Stats | BigIntStats> {
  return lstat(new URL(import.meta.url), options);
}

test('a rejected update preserves the old revision and never publishes', async () => {
  const f = fixture(true);
  await assert.rejects(installUploadedAgentPlugin({ ...f.required, update: { pluginId: 'demo', expectedOldDigest: 'old' } }, f.optional), { message: 'Rejected update' });
  assert.deepEqual(await f.optional.lifecycle.listInstalledPlugins({ workspaceRoot: '/plugins/ws/ws' }), [{ pluginId: 'demo', archiveDigest: 'old', packageRoot: '/old', version: '1.0.0', files: [], skills: [] }]);
  assert.deepEqual(f.order, []);
});
test('a new upload records OFF before publishing the package', async () => {
  const f = fixture();
  await installUploadedAgentPlugin(f.required, f.optional);
  assert.deepEqual(f.order, ['off', 'publish']);
});

test('bound update refuses a missing settings snapshot before constructing lifecycle', async () => {
  const { bindAgentPluginUpload } = await import('../install-upload.js');
  const f = fixture();
  let constructions = 0;
  const { layout, archiveReader, ...effects } = f.optional;
  delete effects.snapshotSettings;
  const bound = bindAgentPluginUpload({ ...effects, path: { join: (...parts: string[]) => parts.join('/'), relative: () => '' }, archiveReader: () => archiveReader,
    createLifecycle: () => { constructions++; return f.optional.createLifecycle({ layout }, {}); },
  });
  await assert.rejects(bound.installUploadedAgentPlugin({ ...f.required, update: { pluginId: 'demo', expectedOldDigest: 'old' } }, { layout }), /settings snapshot owner/);
  assert.equal(constructions, 0);
});

test('publication waits for publisher identity admission and persists nothing when another family holds the id', async () => {
  const f = fixture();
  const candidateReads: string[] = [];
  const admissions: unknown[] = [];
  const refused = new Error("Duplicate plugin id 'publisher/demo'.");
  let admitted = false;
  const optional: InstallUploadedAgentPluginOptional = {
    ...f.optional,
    readInstallIdentity: async ({ plugin }) => {
      candidateReads.push(plugin.packageRoot);
      return { id: 'publisher/demo', keywords: [], provides: [], warnings: [] };
    },
    lifecycle: {
      ...f.optional.lifecycle,
      setAgentPluginActivation: async (...args) => {
        assert.equal(admitted, true, 'activation write must be inside identity admission');
        return f.optional.lifecycle.setAgentPluginActivation(...args);
      },
    },
    pluginHost: {
      getPlugin: async () => null, findProviders: async () => [], getHostCapability: () => undefined,
      withInstallIdentity: async ({ candidate, run }) => {
        admissions.push(candidate);
        if (admissions.length === 1) throw refused;
        admitted = true;
        try { return await run(); } finally { admitted = false; }
      },
    },
  };
  await assert.rejects(installUploadedAgentPlugin(f.required, optional), error => error === refused);
  assert.deepEqual(f.order, []);
  assert.deepEqual(await f.optional.lifecycle.listInstalledPlugins({ workspaceRoot: '/plugins/ws/ws' }), []);
  const result = await installUploadedAgentPlugin(f.required, optional);
  assert.equal(result.plugin.archiveDigest, f.required.expectedSha256);
  assert.deepEqual(candidateReads, ['/new', '/new']);
  assert.deepEqual(admissions, Array.from({ length: 2 }, () => ({ id: 'publisher/demo', localId: 'demo', family: 'agent-plugin' })));
  assert.deepEqual(f.order, ['off', 'publish']);
  assert.deepEqual(await f.optional.lifecycle.listInstalledPlugins({ workspaceRoot: '/plugins/ws/ws' }), [result.plugin]);
});

test('after a replacement publishes, a quarantined cleanup fault warns without undoing the new revision', async () => {
  const f = fixture(true);
  const cleanup = new Error('old package is busy');
  const calls: unknown[] = [];
  const optional: InstallUploadedAgentPluginOptional = {
    ...f.optional,
    lifecycle: {
      ...f.optional.lifecycle,
      isAgentPluginRecordedAsBundled: async () => false,
      resolveAgentPluginActivation: async () => ({ verdict: 'inactive' }),
      stageForRemoval: async ({ packagesDir, packageRoot }) => {
        calls.push({ packagesDir, packageRoot });
        return { original: packageRoot, quarantined: '/quarantined/old', originalMode: 0o555 };
      },
      restoreStagedTrees: async () => { throw new Error('a published replacement must not restore the old package'); },
      removeFrozenPackageTree: async input => { calls.push(input); throw cleanup; },
    },
    warnCleanup: input => { calls.push(input); },
  };
  const upload = createAgentPluginUpload(optional);
  const result = await upload.installUploadedAgentPlugin({ ...f.required, replace: true });
  assert.deepEqual(result.upgradeFrom, ['1.0.0']);
  assert.equal(result.plugin.archiveDigest, f.required.expectedSha256);
  assert.deepEqual(f.order, ['publish'], 'replacement keeps the previous OFF decision');
  assert.deepEqual(calls, [
    { packagesDir: '/plugins/ws/ws/demo/package/sha256', packageRoot: '/old' },
    { root: '/quarantined/old' }, { pluginId: 'demo', error: cleanup },
  ]);
  assert.deepEqual(await f.optional.lifecycle.listInstalledPlugins({ workspaceRoot: '/plugins/ws/ws' }), [result.plugin]);
});

test('re-uploading identical bytes is a no-op and does not reset activation or publish', async () => {
  const f = fixture();
  const first = await installUploadedAgentPlugin(f.required, f.optional);
  assert.deepEqual(f.order, ['off', 'publish']);
  const second = await installUploadedAgentPlugin(f.required, f.optional);
  assert.deepEqual(second, { plugin: first.plugin, alreadyInstalled: true });
  assert.deepEqual(f.order, ['off', 'publish']);
  assert.deepEqual(await f.optional.lifecycle.listInstalledPlugins({ workspaceRoot: '/plugins/ws/ws' }), [first.plugin]);
});

test('update identity mismatch refuses before constructing the lifecycle or publishing', async () => {
  const f = fixture(true);
  let constructions = 0;
  await assert.rejects(installUploadedAgentPlugin({ ...f.required, update: { pluginId: 'another', expectedOldDigest: 'old' } }, {
    ...f.optional, createLifecycle: () => { constructions++; throw new Error('must not construct lifecycle'); },
  }), { code: 'PLUGIN_ID_MISMATCH', message: 'This package is a different plugin. Choose a package for the plugin you are updating.' });
  assert.equal(constructions, 0);
  assert.deepEqual(f.order, []);
});

test('the upload service preview delegates to preview-only extraction and reports an unversioned candidate', async () => {
  const f = fixture();
  const candidate = { pluginId: 'demo', archiveDigest: f.required.expectedSha256, packageRoot: '/preview', files: [],
    skills: [{ name: 'draft', skillPath: 'skills/draft/SKILL.md' }] };
  const calls: unknown[] = [];
  const upload = createAgentPluginUpload({ ...f.optional, lifecycle: { ...f.optional.lifecycle,
    installAgentPlugin: async (input, options) => { calls.push({ workspaceId: input.workspaceId, previewOnly: options?.previewOnly }); return candidate; },
  } });
  const result = await upload.previewUploadedAgentPlugin(f.required);
  assert.deepEqual(result, { pluginId: 'demo', digest: f.required.expectedSha256, skills: ['draft'],
    warning: 'Trust: local / unverified publisher. Uploaded Agent Plugin code is not trusted to run. Skills can guide the assistant. It stays OFF until you enable it.' });
  assert.deepEqual(calls, [{ workspaceId: 'ws', previewOnly: true }]);
  assert.deepEqual(f.order, []);
});

test.each(['ENOENT', 'EACCES', 'not-directory'] as const)('failed replacement cleanup handles %s without reporting a successful install', async outcome => {
  const f = fixture(true);
  const publication = new Error('publication failed');
  const cleanup = Object.assign(new Error('cleanup failed'), { code: outcome });
  const calls: string[] = [];
  const options: InstallUploadedAgentPluginOptional = { ...f.optional,
    lifecycle: { ...f.optional.lifecycle,
      installAgentPlugin: async (_input, optional) => optional!.publishGuard!({ plugin: {
        pluginId: 'demo', packageRoot: '/new', archiveDigest: f.required.expectedSha256, version: '1.1.0', skills: [], files: [],
      }, publish: async () => { calls.push('publish'); throw publication; } }, {}),
      isAgentPluginRecordedAsBundled: async () => false, resolveAgentPluginActivation: async () => ({ verdict: 'inactive' }),
      stageForRemoval: async () => { calls.push('stage'); return { original: '/old', quarantined: '/quarantine', originalMode: 0o555 }; },
      removeFrozenPackageTree: async () => { throw new Error('must not remove absent/non-directory package'); },
      restoreStagedTrees: async ({ cause }) => { calls.push('restore'); return cause; },
    }, lstat: outcome === 'not-directory' ? regularFileStat : async () => { throw cleanup; },
  };
  await assert.rejects(installUploadedAgentPlugin({ ...f.required, replace: true }, options), error => error === (outcome === 'EACCES' ? cleanup : publication));
  assert.deepEqual(calls, outcome === 'EACCES' ? ['stage', 'publish'] : ['stage', 'publish', 'restore']);
  assert.deepEqual(f.order, []);
});

test.each([false, true])('public install registration wiring previews and publishes through upload effects (contributor=%s)', async contributor => {
  const { buildRegistrations, contributeAgentPluginsInstallTools } = await import('../install-tool.js');
  const f = fixture();
  const unexpected = () => { throw new Error('unexpected host effect'); };
  const candidate = { pluginId: 'demo', archiveDigest: f.required.expectedSha256, packageRoot: '/new', version: '1.1.0', skills: [], files: [] };
  let installed: typeof candidate[] = [];
  const reads: unknown[] = [];
  const admissions: unknown[] = [];
  const uploadOptions: InstallUploadedAgentPluginOptional = { ...f.optional,
    readInstallIdentity: async () => ({ id: 'publisher/demo', keywords: [], provides: [], warnings: [] }), lifecycle: { ...f.optional.lifecycle,
    listInstalledPlugins: async () => installed,
    installAgentPlugin: async (_input, options) => {
      if (options?.previewOnly) return candidate;
      if (!options?.publishGuard) throw new Error('publish guard missing');
      return options.publishGuard({ plugin: candidate, publish: async () => { f.order.push('publish'); installed = [candidate]; return candidate; } }, {});
    },
  } };
  const deps: import('../install-tool.js').AgentPluginsInstallToolDeps = {
    pluginHost: { getPlugin: async () => null, findProviders: async () => [], getHostCapability: () => undefined,
      withInstallIdentity: async ({ candidate, run }) => { admissions.push(candidate); return run(); } },
    workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'granted' }), agentPluginLayout: f.optional.layout,
    bundledAgentPluginsSourceRoot: '/bundled', catalogModule: 'test/catalog', toolMetadata: {}, installPermission: 'plugins.install',
    catalog: ['agent_plugins_install', 'agent_plugins_update', 'agent_plugins_customize'].map(name => ({ name, description: 'Manage plugin',
      sideEffects: 'mutates-durable-state', authorization: { permission: 'plugins.install' }, inputSchema: { type: 'object' } })),
    pluginInstallSource: { readRequest: () => ({ kind: 'zip', replace: false }), readArchive: async input => { reads.push(input); return f.required.archive; } },
    zipLocalFolder: unexpected, maxAgentPluginInstallArchiveBytes: () => 1000000,
    listInstalledPlugins: uploadOptions.lifecycle.listInstalledPlugins, seedBundledAgentPlugins: unexpected,
    listBundledAgentPluginServers: async () => [], agentPluginActivations: {
      resolveAgentPluginActivation: async () => ({ verdict: 'inactive' }), isAgentPluginRecordedAsBundled: async () => false,
    }, uploadOptions, resolveServers: unexpected, provisionServers: unexpected,
    prepareCustomizedAgentPluginArchive: async () => f.required.archive,
  };
  const registrations = contributor ? contributeAgentPluginsInstallTools({ pluginInstallSource: deps.pluginInstallSource }).build(deps, {}) : buildRegistrations(deps);
  assert.deepEqual(registrations.map(({ descriptor }) => descriptor.id), ['agent_plugins_install', 'agent_plugins_update', 'agent_plugins_customize']);
  const operation = contributor ? 'agent_plugins_customize' : 'agent_plugins_install';
  const result = await registrations.find(({ descriptor }) => descriptor.id === operation)!.handler({ input: {}, principal: { id: 'owner' },
    run: { id: 'run' }, executionId: 'install', signal: new AbortController().signal });
  assert.deepEqual(result, { installed: true, enabled: false, alreadyInstalled: false, plugin: { id: 'demo', version: '1.1.0' },
    warning: 'Trust: local / unverified publisher. Uploaded Agent Plugin code is not trusted to run. Skills can guide the assistant. It stays OFF until you enable it.',
    note: "Installed OFF. Enable with plugins_set_enabled (family 'agent-plugin') if requested." });
  assert.deepEqual(f.order, ['off', 'publish']);
  assert.deepEqual(installed, [candidate]);
  assert.deepEqual(admissions, [{ id: 'publisher/demo', localId: 'demo', family: 'agent-plugin' }]);
  assert.deepEqual(reads, contributor ? [] : [{ request: { kind: 'zip', replace: false }, ownerId: 'owner', runId: 'run', maxBytes: 1000000 }]);
});

test('update binds MCP provisioning and the publisher admission hook to the lifecycle owner', async () => {
  const f = fixture();
  const calls: unknown[] = [];
  const result = { plugin: { pluginId: 'demo', archiveDigest: f.required.expectedSha256, packageRoot: '/new', skills: [], files: [] },
    alreadyInstalled: false, enabled: true, warnings: [] };
  const unexpected = () => { throw new Error('unexpected MCP effect'); };
  const mcpProvisioning = { provision: unexpected, setEnabled: unexpected, remove: unexpected, notifyRosterChanged: unexpected };
  const options: InstallUploadedAgentPluginOptional = { ...f.optional, mcpProvisioning,
    pluginHost: { getPlugin: async () => null, findProviders: async () => [], getHostCapability: () => undefined,
      withInstallIdentity: async ({ candidate, run }) => { calls.push(candidate); return run(); } },
    createLifecycle: (input, optional) => {
      assert.equal(input.layout, f.optional.layout);
      assert.equal(optional.mcpProvisioning, mcpProvisioning);
      return { updateAgentPlugin: async request => {
        assert.equal(request.workspaceId, 'ws'); assert.equal(request.actor, 'owner'); assert.equal(request.snapshotSettings, f.optional.snapshotSettings);
        if (!optional.identityAdmission) throw new Error('identity admission missing');
        return optional.identityAdmission({ id: 'publisher/demo', localId: 'demo', run: async () => result });
      } };
    },
  };
  assert.deepEqual(await installUploadedAgentPlugin({ ...f.required, update: { pluginId: 'demo', expectedOldDigest: 'old' } }, options), result);
  assert.deepEqual(calls, [{ id: 'publisher/demo', localId: 'demo', family: 'agent-plugin' }]);
  assert.deepEqual(f.order, []);
});

test('public update registration binds the actor, workspace and live MCP ports before installing', async () => {
  const { buildRegistrations } = await import('../install-tool.js');
  const f = fixture();
  const calls: unknown[] = [];
  const unexpected = () => { throw new Error('unexpected install-only effect'); };
  const plugin = { ...f.previous, packageRoot: '/updated', version: '1.1.0', archiveDigest: f.required.expectedSha256 };
  const mcp: NonNullable<AgentPluginsInstallToolDeps['mcp']> = {
    repo: {} as NonNullable<AgentPluginsInstallToolDeps['mcp']>['repo'], saveServer: unexpected,
  };
  const uploadOptions: InstallUploadedAgentPluginOptional = { ...f.optional, createLifecycle: (_input, optional) => ({
    updateAgentPlugin: async request => {
      const { archiveReader: _reader, ...fields } = request;
      assert.deepEqual(fields, { ...f.required, layout: f.optional.layout, pluginId: 'demo',
        expectedOldDigest: 'a'.repeat(64), snapshotSettings: f.optional.snapshotSettings });
      if (!optional.mcpProvisioning) throw new Error('missing update MCP effects');
      await optional.mcpProvisioning.provision({ workspaceId: 'ws', installed: plugin });
      await optional.mcpProvisioning.notifyRosterChanged({ workspaceId: 'ws' });
      return { plugin, alreadyInstalled: false, enabled: true, warnings: ['Review changed tools'] };
    },
  }) };
  const deps: AgentPluginsInstallToolDeps = {
    workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'owner' }), agentPluginLayout: f.optional.layout,
    bundledAgentPluginsSourceRoot: '/bundled', catalogModule: 'test/catalog', toolMetadata: {}, installPermission: 'plugins.install',
    catalog: ['agent_plugins_install', 'agent_plugins_update', 'agent_plugins_customize'].map(name => ({ name, description: 'Update', sideEffects: 'mutates-durable-state',
      authorization: { permission: 'plugins.install' }, inputSchema: { type: 'object' } })),
    pluginInstallSource: { readRequest: () => ({ kind: 'zip', replace: false }), readArchive: async () => f.required.archive },
    zipLocalFolder: unexpected, maxAgentPluginInstallArchiveBytes: () => 1000000, uploadOptions,
    listInstalledPlugins: unexpected, seedBundledAgentPlugins: unexpected, listBundledAgentPluginServers: unexpected,
    agentPluginActivations: { resolveAgentPluginActivation: unexpected, isAgentPluginRecordedAsBundled: unexpected },
    mcp, notifyExternalMcpRosterChanged: async () => { calls.push('notify'); },
    resolveServers: async input => { calls.push({ resolve: input }); return {}; },
    provisionServers: async (port, input) => { assert.equal(port, mcp); calls.push({ provision: input });
      return { provisioned: [], alreadyProvisioned: [], adopted: [], skipped: [], failed: [] }; },
    prepareCustomizedAgentPluginArchive: unexpected,
  };
  const registration = buildRegistrations(deps).find(row => row.descriptor.id === 'agent_plugins_update')!;
  const result = await registration.handler({ input: { pluginId: 'demo', expectedOldDigest: 'a'.repeat(64) },
    principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'update', signal: new AbortController().signal });
  assert.deepEqual(result, { updated: true, alreadyInstalled: false, enabled: true, warnings: ['Review changed tools'],
    plugin: { id: 'demo', version: '1.1.0' }, warning: 'Trust: local / unverified publisher. Uploaded Agent Plugin code is not trusted to run. Skills can guide the assistant.',
    note: 'Updated. Memory is kept. Running chats keep the guidance they already loaded; MCP calls in progress may fail.' });
  assert.deepEqual(calls, [
    { resolve: { agentPluginLayout: f.optional.layout, workspaceId: 'ws', pluginId: 'demo' } },
    { provision: { workspaceId: 'ws', pluginId: 'demo', servers: {}, principalId: 'owner' } }, 'notify',
  ]);
  assert.deepEqual(f.order, []);
});

test('preview strips the enclosing directory and archiver metadata while retaining inner directory entries', async () => {
  const f = fixture();
  const candidate = { pluginId: 'demo', archiveDigest: f.required.expectedSha256, packageRoot: '/preview', skills: [], files: [] };
  const entries: unknown[] = [];
  const optional: InstallUploadedAgentPluginOptional = { ...f.optional,
    archiveReader: { async *entries() {
      yield { kind: 'directory', entryPath: 'folder/' };
      yield { kind: 'directory', entryPath: 'folder/docs/' };
      yield { kind: 'directory', entryPath: '__MACOSX/' };
      yield { kind: 'file', entryPath: 'folder/plugin.json', async *openReadStream() {
        yield Buffer.from(JSON.stringify({ '$schema': 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'demo', description: 'Demo' }));
      } };
    } }, lifecycle: { ...f.optional.lifecycle, installAgentPlugin: async (input, options) => {
      assert.equal(options?.previewOnly, true);
      for await (const entry of input.archiveReader.entries({ archive: f.required.archive })) entries.push({ kind: entry.kind, path: entry.entryPath });
      return candidate;
    } },
  };
  const result = await createAgentPluginUpload(optional).previewUploadedAgentPlugin(f.required);
  assert.equal(result.pluginId, 'demo'); assert.equal(result.digest, f.required.expectedSha256);
  assert.deepEqual(entries, [{ kind: 'directory', path: 'docs/' }, { kind: 'file', path: 'plugin.json' }]);
  assert.deepEqual(f.order, []);
});

test('manifest validation refuses before extraction and preserves the host validator reasons', async () => {
  const f = fixture();
  const fault = await createAgentPluginUpload({ ...f.optional,
    parseManifest: () => ({ ok: false, errors: ['host name rule', 'host compatibility rule'] }),
  }).previewUploadedAgentPlugin(f.required).then(() => undefined, (error: unknown) => error);
  assert.deepEqual({ code: (fault as { code: string }).code, message: (fault as Error).message }, {
    code: 'MANIFEST_INVALID', message: 'plugin.json failed validation: host name rule; host compatibility rule',
  });
  assert.deepEqual(f.order, []);
});

test('two top-level folders refuse an otherwise valid wrapped manifest before extraction', async () => {
  const f = fixture();
  let extractions = 0;
  const optional: InstallUploadedAgentPluginOptional = { ...f.optional,
    archiveReader: { async *entries({ archive }) {
      yield { kind: 'directory', entryPath: 'unrelated/' };
      for await (const entry of f.optional.archiveReader.entries({ archive })) {
        yield { ...entry, entryPath: 'package/' + entry.entryPath };
      }
    } },
    lifecycle: { ...f.optional.lifecycle, installAgentPlugin: async () => { extractions++; throw new Error('ambiguous roots reached extraction'); } },
  };
  const upload = createAgentPluginUpload(optional);
  const refusal = { code: 'MANIFEST_MISSING', message: 'the archive does not contain a plugin.json at its root or inside one top-level folder' };
  await assert.rejects(upload.previewUploadedAgentPlugin(f.required), refusal);
  await assert.rejects(upload.installUploadedAgentPlugin(f.required), refusal);
  assert.equal(extractions, 0);
  assert.deepEqual(f.order, []);
});

test('preview and replacement omit upgradeFrom for an installed package with no version', async () => {
  const f = fixture(true);
  const { version: _version, ...previous } = f.previous;
  const candidate: InstalledAgentPlugin = { ...f.previous, version: '1.1.0', packageRoot: '/new', archiveDigest: f.required.expectedSha256 };
  const cleanup: unknown[] = [];
  const optional: InstallUploadedAgentPluginOptional = { ...f.optional, lifecycle: { ...f.optional.lifecycle,
    listInstalledPlugins: async () => [previous],
    installAgentPlugin: (input, options) => options?.previewOnly ? Promise.resolve(candidate) : f.optional.lifecycle.installAgentPlugin(input, options),
    stageForRemoval: async input => { cleanup.push(input); return { original: input.packageRoot, quarantined: '/quarantined/old', originalMode: 0o555 }; },
    removeFrozenPackageTree: async input => { cleanup.push(input); },
  } };
  const upload = createAgentPluginUpload(optional);
  assert.deepEqual(await upload.previewUploadedAgentPlugin({ ...f.required, replace: true }), {
    pluginId: 'demo', version: '1.1.0', digest: f.required.expectedSha256, skills: [],
    warning: 'Trust: local / unverified publisher. Uploaded Agent Plugin code is not trusted to run. Skills can guide the assistant. It stays OFF until you enable it.',
  });
  assert.deepEqual(cleanup, []);
  assert.deepEqual(f.order, []);
  assert.deepEqual(await upload.installUploadedAgentPlugin({ ...f.required, replace: true }), { plugin: candidate, alreadyInstalled: false });
  assert.deepEqual(cleanup, [{ packagesDir: '/plugins/ws/ws/demo/package/sha256', packageRoot: '/old' }, { root: '/quarantined/old' }]);
  assert.deepEqual(f.order, ['publish']);
  assert.deepEqual(await f.optional.lifecycle.listInstalledPlugins({ workspaceRoot: '/plugins/ws/ws' }), [candidate]);
});

test('failed publication uses the injected path adapter before restoring the staged revision', async () => {
  const f = fixture(true);
  const publication = new Error('publish failed before destination existed');
  const missing = Object.assign(new Error('destination absent'), { code: 'ENOENT' });
  const calls: unknown[] = [];
  const optional: InstallUploadedAgentPluginOptional = { ...f.optional,
    path: { relative: (from, to) => { calls.push({ relative: [from, to] }); return 'demo/package/sha256'; },
      join: (...parts) => { calls.push({ join: parts }); return '/injected/destination'; } },
    lstat: async target => { calls.push({ stat: target }); throw missing; },
    lifecycle: { ...f.optional.lifecycle,
      installAgentPlugin: async (_input, options) => options!.publishGuard!({
        plugin: { ...f.previous, archiveDigest: f.required.expectedSha256, version: '1.1.0' },
        publish: async () => { throw publication; },
      }, {}),
      stageForRemoval: async () => ({ original: '/old', quarantined: '/quarantined/old', originalMode: 0o555 }),
      restoreStagedTrees: async input => { calls.push({ restore: input }); return input.cause; },
    },
  };
  await assert.rejects(installUploadedAgentPlugin({ ...f.required, replace: true }, optional), error => error === publication);
  assert.deepEqual(calls, [
    { relative: ['/plugins/ws/ws', '/plugins/ws/ws/demo/package/sha256'] },
    { join: ['/plugins/ws/ws/demo/package/sha256', f.required.expectedSha256] },
    { stat: '/injected/destination' },
    { restore: { staged: [{ original: '/old', quarantined: '/quarantined/old', originalMode: 0o555 }], cause: publication } },
  ]);
  assert.deepEqual(await f.optional.lifecycle.listInstalledPlugins({ workspaceRoot: '/plugins/ws/ws' }), [f.previous]);
  assert.deepEqual(f.order, []);
});

test.each([
  ['no-replace', 'PLUGIN_ID_TAKEN', 'This plugin ID is already installed. Choose Replace existing version to upgrade it.'],
  ['bundled', 'PLUGIN_BUNDLED', 'A bundled plugin owns this ID and cannot be replaced by an uploaded plugin.'],
  ['active', 'PLUGIN_ENABLED', 'Switch off the installed plugin before replacing its version.'],
  ['undetermined', 'PLUGIN_ENABLED', 'Switch off the installed plugin before replacing its version.'],
  ['downgrade', 'PLUGIN_DOWNGRADE_REFUSED', 'Plugin downgrades are refused.'],
] as const)('replacement refuses %s before activation or publication changes', async (scenario, code, message) => {
  const f = fixture(true);
  const optional: InstallUploadedAgentPluginOptional = { ...f.optional, lifecycle: { ...f.optional.lifecycle,
    listInstalledPlugins: async () => [{ ...f.previous, version: scenario === 'downgrade' ? '2.0.0' : '1.0.0' }],
    isAgentPluginRecordedAsBundled: async () => scenario === 'bundled',
    resolveAgentPluginActivation: async () => scenario === 'undetermined' ? { verdict: 'undetermined', reason: 'Unreadable' }
      : { verdict: scenario === 'active' ? 'active' : 'inactive' },
  } };
  await assert.rejects(installUploadedAgentPlugin({ ...f.required, replace: scenario !== 'no-replace' }, optional), { code, message });
  assert.deepEqual(f.order, []);
});
