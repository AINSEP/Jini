import { expect, it, vi } from 'vitest';
import { ToolInputError, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { AgentPluginHostIncompatibleError } from '../../core/host-incompatible-error.js';
import { AgentPluginInstallError } from '../../core/install-errors.js';
import { AgentPluginUploadError } from '../install-upload.js';
import { buildRegistrations, contributeAgentPluginsInstallTools, type AgentPluginsInstallToolDeps } from '../install-tool.js';
import { uploadFixture } from './upload-test-support.js';

function composition({ overrides = {} }: { overrides?: Partial<AgentPluginsInstallToolDeps> } = {}) {
  const f = uploadFixture();
  const source: AgentPluginsInstallToolDeps['pluginInstallSource'] = {
    readRequest: vi.fn<AgentPluginsInstallToolDeps['pluginInstallSource']['readRequest']>(() => ({ kind: 'zip', path: '/uploads/demo.zip', replace: false })),
    readArchive: vi.fn(async () => f.archive),
  };
  const deps: AgentPluginsInstallToolDeps = {
    workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'owner' }),
    pluginInstallSource: source, agentPluginLayout: f.layout, bundledAgentPluginsSourceRoot: '/bundled',
    catalog: ['agent_plugins_install', 'agent_plugins_update', 'agent_plugins_customize'].map(name => ({
      name, description: 'Manage plugins', sideEffects: 'mutates-durable-state', authorization: { permission: 'plugins.install' }, inputSchema: { type: 'object' },
    })), catalogModule: 'host/catalog', toolMetadata: {}, installPermission: 'plugins.install',
    zipLocalFolder: async () => f.archive, maxAgentPluginInstallArchiveBytes: () => 1024,
    listInstalledPlugins: f.lifecycle.listInstalledPlugins,
    seedBundledAgentPlugins: async () => ({ sourceRoot: '/bundled', outcomes: [], retirements: [] }),
    listBundledAgentPluginServers: async () => [{ pluginId: 'demo', servers: {} }],
    agentPluginActivations: f.lifecycle, uploadOptions: f.options,
    resolveServers: async () => ({}), provisionServers: async () => ({ provisioned: [], alreadyProvisioned: [], adopted: [], skipped: [], failed: [] }),
    prepareCustomizedAgentPluginArchive: async () => f.archive,
    ...overrides,
  };
  return { ...f, deps, source };
}

function invoke({ registrations, id, input = {} }: { registrations: readonly ToolRegistration[]; id: string; input?: unknown }) {
  const tool = registrations.find(entry => entry.descriptor.id === id);
  if (!tool) throw new Error('missing registration ' + id);
  const ctx: ToolExecutionContext = { input, principal: { id: 'owner' }, run: { id: 'run-1' },
    executionId: 'install-1', signal: new AbortController().signal };
  return tool.handler(ctx);
}

it('the exported contributor builds executable install and customize tools using the shared upload service', async () => {
  const f = composition({ overrides: { toolMetadata: undefined } });
  const contributor = contributeAgentPluginsInstallTools({ pluginInstallSource: f.source });
  const registrations = contributor.build(f.deps, {});
  expect(contributor.domain).toBe('agent-plugins-install');
  expect([...contributor.risk!]).toEqual([
    ['agent_plugins_install', 'mutates-durable-state'], ['agent_plugins_update', 'mutates-durable-state'], ['agent_plugins_customize', 'mutates-durable-state'],
  ]);
  expect(registrations.map(tool => tool.descriptor.id).sort()).toEqual(['agent_plugins_customize', 'agent_plugins_install', 'agent_plugins_update']);
  const result = await invoke({ registrations, id: 'agent_plugins_install' });
  expect(result).toEqual({ installed: true, enabled: false, alreadyInstalled: false, plugin: { id: 'demo', version: '2.0.0' },
    warning: 'Trust: local / unverified publisher. Uploaded Agent Plugin code is not trusted to run. Skills can guide the assistant. It stays OFF until you enable it.',
    note: "Installed OFF. Enable with plugins_set_enabled (family 'agent-plugin') if requested." });
  expect(f.installed()).toEqual([f.candidate]);
  expect(f.lifecycle.setAgentPluginActivation).toHaveBeenCalledExactlyOnceWith({
    workspaceRoot: '/upload-tests/ws/ws', pluginId: 'demo', enabled: false, actor: 'owner',
  }, { origin: 'operator-installed' });
  expect(f.source.readArchive).toHaveBeenCalledExactlyOnceWith({ request: { kind: 'zip', path: '/uploads/demo.zip', replace: false },
    ownerId: 'owner', runId: 'run-1', maxBytes: 1024 }, {});
  await expect(invoke({ registrations, id: 'agent_plugins_customize' })).resolves.toMatchObject({
    installed: true, enabled: false, alreadyInstalled: true, plugin: { id: 'demo', version: '2.0.0' },
    note: 'These exact bytes are already installed; activation was not changed.',
  });
  expect(f.publish).toHaveBeenCalledTimes(1);
  expect(f.source.readArchive).toHaveBeenCalledTimes(1);
});

it('an exported update refuses missing MCP wiring before constructing the update lifecycle', async () => {
  const f = composition({ overrides: { snapshotAgentPluginSettings: async () => ({}) } });
  await expect(invoke({ registrations: buildRegistrations(f.deps), id: 'agent_plugins_update',
    input: { pluginId: 'demo', expectedOldDigest: 'a'.repeat(64) } })).rejects.toThrow(
    'Agent Plugin update is unavailable: the host did not bind its MCP provisioning.');
  expect(f.createLifecycle).not.toHaveBeenCalled();
  expect(f.publish).not.toHaveBeenCalled();
});

it.each(['active', 'inactive', 'undetermined'] as const)('identical uploads report the existing %s activation without changing it', async verdict => {
  const f = composition();
  await invoke({ registrations: buildRegistrations(f.deps), id: 'agent_plugins_install' });
  vi.mocked(f.lifecycle.resolveAgentPluginActivation).mockResolvedValue(verdict === 'undetermined' ? { verdict, reason: 'malformed' } : { verdict });
  expect(await invoke({ registrations: buildRegistrations(f.deps), id: 'agent_plugins_install' })).toMatchObject({
    installed: true, alreadyInstalled: true, enabled: verdict === 'undetermined' ? null : verdict === 'active',
    note: 'These exact bytes are already installed; activation was not changed.',
  });
  expect(f.lifecycle.resolveAgentPluginActivation).toHaveBeenCalledExactlyOnceWith({ workspaceRoot: '/upload-tests/ws/ws', pluginId: 'demo' });
  expect(f.lifecycle.setAgentPluginActivation).toHaveBeenCalledTimes(1);
  expect(f.publish).toHaveBeenCalledTimes(1);
});

it.each([
  new AgentPluginInstallError({ code: 'MANIFEST_INVALID', message: 'Manifest rejected' }),
  new AgentPluginUploadError({ code: 'PLUGIN_BUNDLED', message: 'Bundled owner' }),
  new AgentPluginHostIncompatibleError({ pluginId: 'demo' }),
])('an exported install exposes a named refusal as an input error (%s)', async error => {
  const f = composition();
  vi.mocked(f.lifecycle.installAgentPlugin).mockRejectedValueOnce(error);
  const pending = invoke({ registrations: buildRegistrations(f.deps), id: 'agent_plugins_install' });
  await expect(pending).rejects.toBeInstanceOf(ToolInputError);
  await expect(pending).rejects.toHaveProperty('message', error.code + ': ' + error.message);
  expect(f.publish).not.toHaveBeenCalled();
});

it('an unexpected install port failure passes through unchanged', async () => {
  const f = composition();
  const failure = new Error('host filesystem failed');
  vi.mocked(f.lifecycle.installAgentPlugin).mockRejectedValueOnce(failure);
  await expect(invoke({ registrations: buildRegistrations(f.deps), id: 'agent_plugins_install' })).rejects.toBe(failure);
  expect(f.publish).not.toHaveBeenCalled();
});

it('the exported update composes MCP effects and settings while retaining the lifecycle activation result', async () => {
  const unexpected = async (): Promise<never> => { throw new Error('MCP repository should be behind the injected provisioning port'); };
  const mcp: NonNullable<AgentPluginsInstallToolDeps['mcp']> = {
    repo: { findByServerId: unexpected, updateIfVersion: unexpected, deleteByServerId: unexpected, updateAccessIfCurrent: unexpected },
    saveServer: unexpected,
  };
  const resolveServers = vi.fn<AgentPluginsInstallToolDeps['resolveServers']>(async () => ({}));
  const provisionServers = vi.fn<AgentPluginsInstallToolDeps['provisionServers']>(async () => ({
    provisioned: [], alreadyProvisioned: [], adopted: [], skipped: [], failed: [],
  }));
  const notifyExternalMcpRosterChanged = vi.fn(async () => {});
  const snapshotAgentPluginSettings = async () => ({ theme: 'dark' });
  const f = composition({ overrides: { mcp, notifyExternalMcpRosterChanged, snapshotAgentPluginSettings, resolveServers, provisionServers } });
  f.updateAgentPlugin.mockImplementation(async input => {
    expect(input.snapshotSettings).toBe(snapshotAgentPluginSettings);
    const effects = f.createLifecycle.mock.calls[0]?.[1].mcpProvisioning;
    if (!effects) throw new Error('missing update MCP effects');
    await effects.provision({ workspaceId: 'ws', installed: f.candidate });
    await effects.notifyRosterChanged({ workspaceId: 'ws' });
    return { plugin: f.candidate, alreadyInstalled: false, enabled: true, warnings: ['Review changed permissions'] };
  });
  expect(await invoke({ registrations: buildRegistrations(f.deps), id: 'agent_plugins_update',
    input: { pluginId: 'demo', expectedOldDigest: 'a'.repeat(64) } })).toEqual({
    updated: true, alreadyInstalled: false, enabled: true, warnings: ['Review changed permissions'], plugin: { id: 'demo', version: '2.0.0' },
    warning: 'Trust: local / unverified publisher. Uploaded Agent Plugin code is not trusted to run. Skills can guide the assistant.',
    note: 'Updated. Memory is kept. Running chats keep the guidance they already loaded; MCP calls in progress may fail.',
  });
  expect(resolveServers).toHaveBeenCalledExactlyOnceWith({ agentPluginLayout: f.layout, workspaceId: 'ws', pluginId: 'demo' });
  expect(provisionServers).toHaveBeenCalledExactlyOnceWith(mcp, { workspaceId: 'ws', pluginId: 'demo', servers: {}, principalId: 'owner' });
  expect(notifyExternalMcpRosterChanged).toHaveBeenCalledExactlyOnceWith();
  expect(f.publish).not.toHaveBeenCalled();
});
