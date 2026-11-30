import * as filesystem from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { readBootIdentity, withFileLock } from '@jini-ai/platform/fs/file-lock';
import { expect, it, vi } from 'vitest';
import { hostedMcpProjections } from '../hosted/projections.js';
import { ExternalMcpValidationError } from '../hosted/validation-error.js';
import type { AgentPluginArchiveReaderPort } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';
import { createAgentPluginLayout, createAgentPluginLifecycle, type AgentPluginLifecyclePorts } from '@jini-ai/agent-plugins/lifecycle';
import { createApprovalHandler, createToolRegistry, type AgentToolDefinition, type ToolExecutionContext } from '@jini-ai/core';
import { InMemoryPluginActivationRepo } from '@jini-ai/plugins/host';
import { buildPluginManagementRegistrations, type PluginApprovalPort, type PluginManagementToolsRequired } from '@jini-ai/plugins/host/tools';
import { attachFederatedMcpTools, createFederationReloadCoordinator, createFederationRuntime,
  defaultFederationMessages, FEDERATED_CONNECTION_DEFAULTS, type ResolvedFederatedConnection } from '../index.js';
import { InMemoryMcpSession } from '../testing/index.js';
import { createApplyConnectDefaults, grantDeclaredToolsToSignedInRows, resolveAgentPluginMcpServers,
  resolveAgentPluginReadOnlyRemoteNames, type ApplyConnectDefaultsDeps, type AgentPluginMcpProjectionPorts,
  type AgentPluginMcpRecord, type AgentPluginMcpRepo } from '@jini-ai/agent-plugins/connect';
import { createPluginHost, type PluginHostDeps, type PluginHostMessages } from '@jini-ai/agent-plugins/connect/plugin-host';

// This headless host uses real plugin, approval and federation owners; only external effects are injected.

function lifecyclePorts({ layout }: { layout: AgentPluginLifecyclePorts['layout'] }): AgentPluginLifecyclePorts {
  return {
    layout, filesystem, fileLock: { withFileLock }, atomicWriter: { writeJson: writeJsonFileAtomicAsync },
    clock: { nowMs: () => Date.now(), monotonicMs: () => performance.now(), sleep: ({ ms }) => setTimeout(ms) },
    ids: { newId: () => randomUUID(), random: () => Math.random() },
    process: { pid: process.pid, platform: process.platform, hostname: () => os.hostname(), bootIdentity: () => readBootIdentity({}),
      isAlive: ({ pid }) => {
        try { process.kill(pid, 0); return true; }
        catch (error) { return !(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH'); }
      } },
    formatPluginToolPointer: ({ pluginId }) => `read_plugin(${JSON.stringify({ pluginId })})`,
    productName: 'Fixture host', extensionNamespace: 'jini', deliveryMode: 'inject',
    seededEnabledPluginIds: new Set(), retiredBundledPlugins: new Map(), bundledArchiveMagic: 'FIXTURE1\n',
    fetch: async () => { throw new Error('The one-card fixture must not contact a network server.'); },
    outboundGuard: { assertAllowed: async () => { throw new Error('The one-card fixture must not resolve a network destination.'); } },
    // The management host below owns provisioning; installing the fixture only publishes files.
    mcpProvisioning: { provision: async () => {}, setEnabled: async () => {}, remove: async () => {}, notifyRosterChanged: async () => {} },
  };
}

async function unfreeze({ root }: { root: string }): Promise<void> {
  await filesystem.chmod(root, 0o700);
  for (const entry of await filesystem.readdir(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) await unfreeze({ root: target });
    else await filesystem.chmod(target, 0o600);
  }
}

async function removeFixture({ root }: { root: string }): Promise<void> {
  // Installed package trees are deliberately frozen; restore permissions only inside this temp tree.
  await unfreeze({ root });
  await filesystem.rm(root, { recursive: true, force: true });
}

const endpoint = 'https://api.example.test/mcp';
const sealed = { keyId: 'fixture-key', ciphertext: 'opaque', nonce: 'fixture-nonce', alg: 'fixture' };
const savedAt = '2026-01-01T00:00:00.000Z';
function row(overrides: Partial<AgentPluginMcpRecord>): AgentPluginMcpRecord {
  return {
    workspaceId: 'studio', serverId: 'main', provisionedByPluginId: 'sync', transport: 'streamable_http', authMode: 'oauth',
    enabled: false, command: null, label: 'Studio connection', url: endpoint, args: null, allowedToolNames: null, writeAllowedToolNames: null,
    writeGrantsUpdatedByPrincipalId: null, writeGrantsUpdatedAt: null, envNames: null, sealedEnv: null, oauthProviderId: null,
    oauthGrant: 'authorization_code', oauthClientId: null, oauthEndpointsJson: null, oauthScopesJson: null, oauthStatus: 'connected',
    oauthExpiresAt: null, oauthTokenEnvName: null, oauthRefreshLeaseUntil: null, sealedOAuth: sealed,
    aadVersion: 1, oauthAadVersion: 1, createdAt: savedAt, updatedAt: savedAt, version: 3, ...overrides,
  };
}

const projections: AgentPluginMcpProjectionPorts['projections'] = hostedMcpProjections;

function memoryRepo({ initial }: { initial: AgentPluginMcpRecord[] }) {
  const rows = new Map(initial.map(record => [record.serverId, record]));
  const repo = {
    findByServerId: vi.fn<AgentPluginMcpRepo['findByServerId']>(async ({ workspaceId, serverId }) => {
      expect(workspaceId).toBe('studio');
      const record = rows.get(serverId);
      return record ? { ...record } : null;
    }),
    updateIfVersion: vi.fn<AgentPluginMcpRepo['updateIfVersion']>(async ({ record, expectedVersion, replaces }) => {
      const current = rows.get(record.serverId);
      if (current?.version !== expectedVersion || current.sealedEnv !== replaces.sealedEnv || current.sealedOAuth !== replaces.sealedOAuth) return false;
      rows.set(record.serverId, { ...record, version: expectedVersion + 1 });
      return true;
    }),
    deleteByServerId: vi.fn<AgentPluginMcpRepo['deleteByServerId']>(async ({ workspaceId, serverId }) => {
      expect(workspaceId).toBe('studio');
      return rows.delete(serverId);
    }),
    updateAccessIfCurrent: vi.fn<AgentPluginMcpRepo['updateAccessIfCurrent']>(async () => { throw new Error('unexpected access write'); }),
  } satisfies AgentPluginMcpRepo;
  return { rows, repo };
}

function memoryMcp({ initial }: { initial: AgentPluginMcpRecord[] }) {
  const { rows, repo } = memoryRepo({ initial });
  const saveServer = vi.fn<import('@jini-ai/agent-plugins/connect').AgentPluginMcpPort['saveServer']>(async input => {
    // This injected store supports only the fixture's new OAuth source. A wider save is a failure,
    // so an accidental grant during provisioning cannot be normalized away by the fake.
    expect(input).toMatchObject({ workspaceId: 'studio', serverId: 'main', url: endpoint, authMode: 'oauth',
      transport: 'streamable_http', enabled: false, allowedToolNames: '', writeAllowedToolNames: '',
      provisionedByPluginId: 'sync', oauth: { grant: 'authorization_code' } });
    expect(rows.has(input.serverId)).toBe(false);
    const updated = row({ label: 'sync · main', allowedToolNames: '[]', writeAllowedToolNames: '[]',
      oauthStatus: 'disconnected', sealedOAuth: null, version: 1 });
    rows.set(input.serverId, updated);
    return {
      serverId: updated.serverId, label: updated.label ?? '', provisionedByPluginId: updated.provisionedByPluginId, transport: updated.transport,
      authMode: 'oauth', enabled: updated.enabled, command: input.command, url: updated.url, args: [], ...projections.readToolGrants(updated),
      writeGrantsUpdatedByPrincipalId: updated.writeGrantsUpdatedByPrincipalId, writeGrantsUpdatedAt: updated.writeGrantsUpdatedAt,
      envNames: [], hasAccessToken: projections.hasStaticAccessToken(updated), accessTokenEnvName: null, version: updated.version,
      oauth: { providerId: null, grant: updated.oauthGrant, clientId: null, scopes: [], status: projections.oauthStatus(updated),
        expiresAt: null, tokenEnvName: null, hasStoredToken: false },
    };
  });
  const notifyRosterChanged = vi.fn<import('@jini-ai/agent-plugins/connect').AgentPluginMcpPort['notifyRosterChanged']>(async () => {});
  const applyAccess = vi.fn<import('@jini-ai/agent-plugins/connect').AgentPluginMcpPort['applyAccess']>(async ({ workspaceId, serverId, expected, access, principalId }) => {
    const saved = await repo.findByServerId({ workspaceId, serverId });
    if (!saved) throw new Error('fixture row missing');
    expect(expected).toEqual(projections.accessSnapshot({ record: saved }));
    rows.set(serverId, { ...saved, enabled: access.enabled, allowedToolNames: JSON.stringify(access.allowedToolNames),
      writeAllowedToolNames: JSON.stringify(access.writeAllowedToolNames), writeGrantsUpdatedByPrincipalId: principalId, version: saved.version + 1 });
  });
  const classifyError: AgentPluginMcpProjectionPorts['classifyError'] = ({ error }) => error instanceof ExternalMcpValidationError ? 'validation' : 'other';
  return { rows, mcp: { repo, projections, classifyError, saveServer, notifyRosterChanged, applyAccess } };
}

const markdown = '# Sync\n\nUse browser sign-in. Never request an API key.\n';
const server = { type: 'streamable-http', url: endpoint, authMode: 'oauth',
  defaultTools: { allow: ['read', 'patch'], write: ['patch'], read: ['read'] } };

async function installFixture({ api, layout }: {
  api: ReturnType<typeof createAgentPluginLifecycle>; layout: ReturnType<typeof createAgentPluginLayout>;
}) {
  const archive = Buffer.from('one-card-sync-fixture');
  const files = {
    'plugin.json': JSON.stringify({ name: 'sync', version: '1.0.0' }),
    'mcp.json': JSON.stringify({ mcpServers: { main: server } }),
    'skills/sync/SKILL.md': markdown,
  };
  const archiveReader: AgentPluginArchiveReaderPort = { async *entries() {
    for (const [entryPath, text] of Object.entries(files)) yield { kind: 'file', entryPath,
      declaredSize: Buffer.byteLength(text), openReadStream: async function* () { yield Buffer.from(text); } };
  } };
  return api.installAgentPlugin({ archive, archiveReader, layout, workspaceId: 'studio',
    expectedSha256: createHash('sha256').update(archive).digest('hex') });
}

async function lifecycleFixture(_required: Record<string, never>) {
  const root = await filesystem.realpath(await filesystem.mkdtemp(path.join(os.tmpdir(), 'one-card-sync-')));
  const layout = createAgentPluginLayout({ root });
  const api = createAgentPluginLifecycle(lifecyclePorts({ layout }));
  const workspaceRoot = layout.forWorkspace({ workspaceId: 'studio' }).root;
  try {
    const installed = await installFixture({ api, layout });
    // Only a build-reviewed bundled digest may supply read classification; remote hints cannot.
    await api.recordBundledAgentPluginDigests({ workspaceRoot, seeded: [installed] });
    await api.setAgentPluginEnabled({ workspaceId: 'studio', pluginId: 'sync', enabled: false, actor: 'owner' });
    const isEnabled = async () => (await api.resolveAgentPluginActivation({ workspaceRoot, pluginId: 'sync' })).verdict === 'active';
    const resolveServers = () => resolveAgentPluginMcpServers({ agentPluginLayout: layout, lifecycle: api, workspaceId: 'studio', pluginId: 'sync' });
    const readOnlyRemoteNames = () => resolveAgentPluginReadOnlyRemoteNames({ agentPluginLayout: layout, lifecycle: api,
      workspaceId: 'studio', pluginId: 'sync', serverId: 'main', url: endpoint });
    const readGuidance = async () => {
      const resolved = await api.resolveAgentPluginRefs({ pluginRefIds: ['sync'], workspaceLayout: layout.forWorkspace({ workspaceId: 'studio' }) },
        { allowInactiveGuidance: true });
      if (!resolved.ok) throw new Error(resolved.reason);
      return resolved.promptPrefix;
    };
    return { root, layout, api, workspaceRoot, installed, isEnabled, resolveServers, readGuidance, readOnlyRemoteNames,
      dispose: () => removeFixture({ root }) };
  } catch (error) { await removeFixture({ root }); throw error; }
}

type LifecycleFixture = Awaited<ReturnType<typeof lifecycleFixture>>;

type CardAnswer = { confirmed: true } | { confirmed: false; reason: 'declined' | 'expired' | 'abandoned' };
type ManagementDeps = PluginManagementToolsRequired<string>;
const ids = { list: 'plugins_list', setEnabled: 'plugins_set_enabled', uninstall: 'plugins_uninstall' };

function unused(): never { throw new Error('The agent-plugin journey called an unrelated site-plugin port.'); }

function approvalPort({ cards, answer, onAsk }: {
  cards: string[]; answer: CardAnswer; onAsk: () => Promise<void>;
}): PluginApprovalPort<string> {
  return {
    handler: (steps, options) => createApprovalHandler({
      prepare: steps.prepare,
      describe: async ({ ctx, prepared }) => ({ ask: options?.ask?.({ prepared }) ?? true,
        description: await steps.describe({ ctx, prepared }) }),
      askHuman: async ({ description }) => { cards.push(description); await onAsk(); return answer; },
      run: ({ ctx, prepared, confirmer, choice }, execution) => steps.run({ ctx, prepared, confirmer,
        ...(choice === undefined ? {} : { choice }) }, execution),
      notConfirmed: ({ reason, prepared }) => options?.declined?.({ reason,
        ...(prepared === undefined ? {} : { prepared }) }) ?? { changed: false, reason },
    }),
    notConfirmed: ({ reason }) => ({ cancelled: reason === 'declined', note: `Not confirmed: ${reason}` }),
  };
}

function catalog(_required: Record<string, never>): AgentToolDefinition[] {
  return Object.values(ids).map(name => ({ name, description: name, sideEffects: 'mutates-durable-state',
    authorization: { permission: 'plugins.enable' }, inputSchema: { type: 'object' } }));
}

function managementFixture({ agentPlugins, cards, answer, onAsk }: {
  agentPlugins: ManagementDeps['agentPlugins']; cards: string[]; answer: CardAnswer; onAsk: () => Promise<void>;
}) {
  const required: ManagementDeps = {
    registration: { domain: 'plugins', catalogModule: 'fixture', catalog: catalog({}), metadata: {} },
    workspaceId: 'studio', authorize: async () => ({ allowed: true, reason: 'Fixture owner permission' }),
    permissions: { read: 'plugins.read', enable: 'plugins.enable' }, toolIds: ids,
    entityTypes: { plugin: 'plugin', agentPlugin: 'agent-plugin', activation: 'activation' },
    actorPluginId: 'fixture', clock: { nowMs: () => 0 }, pluginActivationRepo: new InMemoryPluginActivationRepo({}),
    discoverPlugins: async () => [], removePlugin: unused, onPluginEnabled: unused, onPluginDisabled: unused,
    agentPlugins, providerFaces: { linkedProvider: async () => undefined, describeLinkedFace: unused, describeLinkedError: () => undefined },
    lowerToolAccess: unused, extraModelFacingErrors: [], executeCommand: unused,
    approvalFingerprint: input => JSON.stringify(input),
    approvals: approvalPort({ cards, answer, onAsk }),
    descriptions: { enable: input => JSON.stringify(input), uninstall: unused },
    messages: { familyRequired: 'Choose a plugin family.', restartNote: () => 'Plugin access updated.',
      changedSinceConfirmation: unused, updatePendingNextStep: unused, hostIncompatibleNote: unused,
      activationsUnreadableNote: unused, activationsBusyNote: unused },
  };
  const registration = buildPluginManagementRegistrations(required).find(item => item.descriptor.id === ids.setEnabled);
  if (!registration) throw new Error('The plugin enable registration is missing.');
  return ({ enabled }: { enabled: boolean }) => {
    const context: ToolExecutionContext = { executionId: 'enable-call', principal: { id: 'owner' }, run: { id: 'run' },
      input: { family: 'agent-plugin', pluginId: 'sync', enabled }, signal: new AbortController().signal };
    return registration.handler(context, {});
  };
}

const messages: PluginHostMessages = {
  provisioningFailed: ({ pluginId, failed }) => `Plugin ${pluginId} could not connect: ${failed.map(item => item.serverKey).join(', ')}. Approve again.`,
  approvedSnapshotMissing: () => 'The approved access snapshot is missing. Approve again.',
  approvedLoadFailed: ({ detail }) => `The approved enable could not load: ${detail}. Approve again.`,
  combinedGrantRejected: ({ detail }) => `The combined grant was refused: ${detail}. Choose fewer tools.`,
  sourceConfiguredSeparately: ({ connectionId }) => `Source ${connectionId} is configured separately. Review its endpoint.`,
  sseTransportUnsupported: () => 'SSE cannot connect here.', headersUnsupported: () => 'Custom headers cannot connect here.',
};
type Memory = ReturnType<typeof memoryMcp>;

function federationFixture({ lifecycle, memory, warnings }: { lifecycle: LifecycleFixture; memory: Memory; warnings: string[] }) {
  const registry = createToolRegistry({});
  const sessions: InMemoryMcpSession[] = [];
  // These are the host bindings under test, not a claim about Tovu's composition roots.
  const resolveConnections = async (): Promise<ResolvedFederatedConnection[]> => {
    const saved = memory.rows.get('main');
    if (!await lifecycle.isEnabled() || !saved?.enabled || saved.oauthStatus !== 'connected' || !saved.sealedOAuth) return [];
    const grants = memory.mcp.projections.readToolGrants(saved);
    return [{ config: { ...FEDERATED_CONNECTION_DEFAULTS, connectionId: 'main', label: 'Sync', ...grants,
      readOnlyRemoteNames: await lifecycle.readOnlyRemoteNames(),
      origin: { kind: 'roster', admissionRevision: memory.mcp.projections.admissionRevision(saved) } },
    launch: { url: saved.url ?? endpoint, headers: {} } }];
  };
  const connect = async () => {
    const tools = [
      { name: 'read', annotations: { readOnlyHint: true } }, { name: 'patch', annotations: { readOnlyHint: false } },
      { name: 'unapproved_read', annotations: { readOnlyHint: true } }, { name: 'unapproved_write', annotations: { readOnlyHint: false } },
    ].map(tool => ({ ...tool, inputSchema: { type: 'object', properties: {} } }));
    const session = new InMemoryMcpSession({ tools });
    sessions.push(session);
    return session;
  };
  const deps = { messages: defaultFederationMessages, errorCode: 'EXTERNAL_MCP', permissionGate: async () => {} };
  const runtime = createFederationRuntime({ resolveConnections,
    boot: ({ extraConnections }) => attachFederatedMcpTools({ registry, deps, connect }, { connections: [], extraConnections }),
    resolvePresetConnections: () => [],
    createReloadCoordinator: ({ resolveConnections: resolve, initiallyAdmitted, initiallyAwaitingGrants }) => {
      const coordinator = createFederationReloadCoordinator({ coordDeps: { registry, deps, connect, resolveConnections: resolve },
        initiallyAdmitted }, { initiallyAwaitingGrants });
      return { reload: () => coordinator.reload({}) };
    }, messages: defaultFederationMessages, logger: { info: () => {}, warn: ({ message }) => { warnings.push(message); } },
  });
  return { registry, sessions, runtime };
}

function grantDeps({ lifecycle, memory }: { lifecycle: LifecycleFixture; memory: Memory }): ApplyConnectDefaultsDeps {
  return { ...memory.mcp, workspaceId: 'studio', clock: { nowMs: () => 0 },
    resolveServers: lifecycle.resolveServers,
    enablePlugin: async input => (await lifecycle.api.setAgentPluginEnabled({ ...input, enabled: true }, { unlessOperatorDisabled: true })).enabled,
    isPluginOffByOperator: async () => !await lifecycle.isEnabled(),
    actors: { connectDefaults: 'studio:sign-in', connectDeclined: 'studio:declined' },
    notifyRosterChanged: () => memory.mcp.notifyRosterChanged({}, {}), combinedGrantRejected: messages.combinedGrantRejected,
  };
}

function hostDeps({ lifecycle, memory, warnings, defaults, afterActivation }: {
  lifecycle: LifecycleFixture; memory: Memory; warnings: string[]; defaults: ApplyConnectDefaultsDeps;
  afterActivation: (memory: Memory) => void | Promise<void>;
}): PluginHostDeps<unknown> {
  const { api, workspaceRoot } = lifecycle;
  const unused = (): never => { throw new Error('Unexpected discovery or uninstall in the enable journey.'); };
  return {
    workspaceId: 'studio', agentPluginLayout: lifecycle.layout, clock: { nowMs: () => 0 }, namespace: 'jini',
    discoverPlugins: async () => [], getActivation: async () => null,
    lifecycle: {
      listInstalled: () => api.listInstalledPlugins({ workspaceRoot }),
      preferInstalled: async ({ installed }) => api.preferBundledAgentPluginDigests({ installed,
        bundled: await api.readBundledAgentPluginDigests({ workspaceRoot }) }),
      readIdentity: unused, isEnabled: lifecycle.isEnabled,
      inactivePluginIds: async () => new Set(await lifecycle.isEnabled() ? [] : ['sync']),
      assertWritable: () => api.assertAgentPluginActivationsWritable({ workspaceRoot }),
      setEnabled: async input => {
        const result = await api.setAgentPluginEnabled(input);
        if (result.enabled) await afterActivation(memory);
        await memory.mcp.notifyRosterChanged({}, {});
        return result;
      },
      uninstall: unused,
    },
    installedMcp: api, classifyTrust: server => api.classifyAgentPluginMcpServerTrust({ server }), declinedAccessActor: defaults.actors.connectDeclined,
    withLock: ({ run }) => run(), mcp: memory.mcp, mcpPorts: memory.mcp,
    grantSignedInDefaults: ({ deps, pluginId, servers }, options) => grantDeclaredToolsToSignedInRows({
      deps: { ...defaults, ...deps, warn: message => { warnings.push(message); },
        approvedFailure: ({ connectionId, detail }) => `Could not grant ${connectionId}: ${detail}` }, pluginId, servers }, options),
    warn: message => { warnings.push(message); }, messages,
  };
}

async function createOneCardFixture({ existing, answer = { confirmed: true }, onAsk = () => {}, afterActivation = () => {} }: {
  existing: boolean; answer?: CardAnswer; onAsk?: (memory: Memory) => void | Promise<void>;
  afterActivation?: (memory: Memory) => void | Promise<void>;
}) {
  const lifecycle = await lifecycleFixture({});
  try {
    const memory = memoryMcp({ initial: existing ? [row({})] : [] });
    const warnings: string[] = [], cards: string[] = [];
    const federation = federationFixture({ lifecycle, memory, warnings });
    memory.mcp.notifyRosterChanged.mockImplementation(async () => { await federation.runtime.reload(); });
    await federation.runtime.start();
    const defaults = grantDeps({ lifecycle, memory });
    const host = createPluginHost({ deps: hostDeps({ lifecycle, memory, warnings, defaults, afterActivation }) });
    const capability = host.getHostCapability({ capability: 'agent-plugin-lifecycle' });
    if (!capability) throw new Error('The real plugin host did not expose its lifecycle capability.');
    const setEnabled = managementFixture({ cards, answer, onAsk: async () => { await onAsk(memory); }, agentPlugins: {
      ...capability, searchCandidate: ({ candidate }) => candidate, compatibility: () => undefined, classifyError: () => undefined,
      preferInstalled: async ({ installed }) => lifecycle.api.preferBundledAgentPluginDigests({ installed,
        bundled: await lifecycle.api.readBundledAgentPluginDigests({ workspaceRoot: lifecycle.workspaceRoot }) }),
    } });
    return { ...lifecycle, ...memory, ...federation, cards, warnings, setEnabled,
      reload: () => federation.runtime.reload(),
      completeSignIn: async () => {
        const saved = memory.rows.get('main');
        if (!saved) throw new Error('Sign-in has no provisioned source.');
        // OAuth itself stays outside this witness; emulate only its committed runtime columns.
        memory.rows.set('main', { ...saved, oauthStatus: 'connected', sealedOAuth: sealed });
        await createApplyConnectDefaults(defaults)('main');
        await memory.mcp.notifyRosterChanged({}, {});
      },
      dispose: async () => { try { for (const session of federation.sessions) await session.close({}); } finally { await lifecycle.dispose(); } },
    };
  } catch (error) { await lifecycle.dispose(); throw error; }
}

type OneCardFixture = Awaited<ReturnType<typeof createOneCardFixture>>;

function expectCard({ fixture, existing }: { fixture: OneCardFixture; existing: boolean }) {
  expect(fixture.cards).toHaveLength(1);
  const card = JSON.parse(fixture.cards[0]!);
  expect(card.scope).toEqual({ personId: 'owner', siteId: 'studio' });
  expect(card.subject).toMatchObject({ family: 'agent-plugin', pluginId: 'sync', previousEnabled: false });
  expect(card.subject.resources).toEqual([{
    id: 'main', label: `External MCP source: ${endpoint}`,
    previous: { enabled: false, allow: [], write: [] },
    proposed: { enabled: true, allow: ['read', 'patch'], write: ['patch'] },
    revision: existing ? projections.admissionRevision(row({})) : null,
  }]);
  expect(fixture.cards[0]).not.toContain('ciphertext');
  expect(fixture.cards[0]).not.toContain(sealed.ciphertext);
  expect(fixture.cards[0]).not.toContain(fixture.root);
}

it.each([true, false])('one enable card admits exactly its declared tools into the running federation (existing source: %s)', async existing => {
  const f = await createOneCardFixture({ existing });
  try {
    expect(await f.isEnabled()).toBe(false);
    expect(await f.readGuidance()).toContain('Use browser sign-in. Never request an API key.');
    expect(f.registry.list({})).toEqual([]);
    expect(f.sessions).toEqual([]);
    expect(f.mcp.applyAccess).not.toHaveBeenCalled();
    expect(f.mcp.saveServer).not.toHaveBeenCalled();
    const result = await f.setEnabled({ enabled: true });
    expectCard({ fixture: f, existing });
    expect(result).toMatchObject({ changed: true, cancelled: false, restartRequired: false,
      agentPlugin: { pluginId: 'sync', enabled: true } });
    expect(await f.isEnabled()).toBe(true);
    expect(f.rows.get('main')).toMatchObject({ enabled: true, allowedToolNames: '["read","patch"]',
      writeAllowedToolNames: '["patch"]', writeGrantsUpdatedByPrincipalId: 'owner' });
    expect(f.mcp.applyAccess.mock.calls.map(([input]) => input.principalId)).toEqual(['owner']);
    if (!existing) {
      expect(f.registry.list({})).toEqual([]);
      expect(f.sessions).toEqual([]);
      await f.completeSignIn();
    }
    expect(f.registry.list({}).map(tool => tool.id).sort()).toEqual(['mcp__main__patch', 'mcp__main__read']);
    expect(f.sessions).toHaveLength(1);
    expect(f.sessions[0]!.calls).toEqual([]);
    expect(f.mcp.applyAccess).toHaveBeenCalledTimes(1);
    expect(f.warnings).toEqual([]);
  } finally { await f.dispose(); }
});

it.each(['declined', 'expired', 'abandoned'] as const)('a %s enable card leaves the real lifecycle off and the federation empty', async reason => {
  const f = await createOneCardFixture({ existing: true, answer: { confirmed: false, reason } });
  try {
    expect(await f.setEnabled({ enabled: true })).toMatchObject({ changed: false, restartRequired: false });
    expectCard({ fixture: f, existing: true });
    expect(await f.isEnabled()).toBe(false);
    expect(f.rows.get('main')).toEqual(row({ writeGrantsUpdatedByPrincipalId: reason === 'declined' ? 'studio:declined' : null,
      version: reason === 'declined' ? 4 : 3 }));
    await f.reload();
    expect(f.registry.list({})).toEqual([]);
    expect(f.sessions).toEqual([]);
    expect(f.mcp.saveServer).not.toHaveBeenCalled();
    expect(f.mcp.applyAccess).toHaveBeenCalledTimes(reason === 'declined' ? 1 : 0);
    expect(await f.readGuidance()).toContain('Use browser sign-in. Never request an API key.');
    expect(f.warnings).toEqual([]);
  } finally { await f.dispose(); }
});

it('a source edited while the card is open refuses before activation or federation admission', async () => {
  const f = await createOneCardFixture({ existing: true, onAsk: ({ rows }) => {
    rows.set('main', row({ url: 'https://changed.example.test/mcp' }));
  } });
  try {
    await expect(f.setEnabled({ enabled: true })).rejects.toThrow('configured separately');
    expectCard({ fixture: f, existing: true });
    expect(await f.isEnabled()).toBe(false);
    expect(f.mcp.applyAccess).not.toHaveBeenCalled();
    expect(f.registry.list({})).toEqual([]);
    expect(f.sessions).toEqual([]);
    expect(f.warnings).toEqual([]);
  } finally { await f.dispose(); }
});

it('disabling again withdraws live discovery while retaining readable guidance and saved owner grants', async () => {
  const f = await createOneCardFixture({ existing: true });
  try {
    await f.setEnabled({ enabled: true });
    const granted = structuredClone(f.rows.get('main'));
    expect(f.registry.list({})).toHaveLength(2);
    await f.setEnabled({ enabled: false });
    expect(await f.isEnabled()).toBe(false);
    expect(f.cards).toHaveLength(1);
    expect(f.registry.list({})).toEqual([]);
    expect(f.rows.get('main')).toEqual(granted);
    expect(await f.readGuidance()).toContain('Use browser sign-in. Never request an API key.');
    expect(f.sessions).toHaveLength(1);
    expect(f.sessions[0]!.calls).toEqual([]);
    expect(f.warnings).toEqual([]);
  } finally { await f.dispose(); }
});

it('a grant changed after activation reaches the card caller as a refusal without admitting tools', async () => {
  const f = await createOneCardFixture({ existing: true, afterActivation: ({ rows }) => {
    rows.set('main', row({ allowedToolNames: '["other"]', writeGrantsUpdatedByPrincipalId: 'another-owner' }));
  } });
  try {
    await expect(f.setEnabled({ enabled: true })).rejects.toThrow('The plugin declaration or access changed after approval.');
    expectCard({ fixture: f, existing: true });
    // The existing lifecycle commits before granting: refuse honestly without claiming rollback.
    expect(await f.isEnabled()).toBe(true);
    expect(f.rows.get('main')).toEqual(row({ allowedToolNames: '["other"]', writeGrantsUpdatedByPrincipalId: 'another-owner' }));
    expect(f.mcp.applyAccess).not.toHaveBeenCalled();
    expect(f.registry.list({})).toEqual([]);
    expect(f.sessions).toEqual([]);
    expect(f.warnings).toEqual([]);
  } finally { await f.dispose(); }
});
