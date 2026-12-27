import { DEFAULT_APPROVAL_CARDS, type ReadApprovalCards } from '@jini-ai/core/settings';
import * as core from '@jini-ai/core';
import { createToolRegistry, type LegacyToolAuthorizeFn, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { buildPluginContributionToolRegistrations, createPluginContributionRegistry, pluginToolIdFor } from '@jini-ai/plugins/host';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createIssuedTokenMemories } from '../../lifecycle/tools/capabilities.js';
import { defineAgentPluginToolContribution, type LoadedAgentPluginTool } from '../../lifecycle/tools/definition.js';
import { registerAgentPluginExecutableTools } from '../executable/index.js';
import type { AgentPluginExecutableRuntimeHost, ApplyAgentPluginApproval, ApplyAgentPluginPolicy } from '../executable/ports.js';

const inputSchema = { type: 'object', properties: {}, additionalProperties: false };
const statusId = 'p_sync__status';
const purgeId = 'p_sync__purge';
function tool(name: string, effect: 'read' | 'write' | 'destructive'): LoadedAgentPluginTool {
  return { pluginId: 'sync', descriptor: { name, effect, description: `Sync ${name}`, module: 'fixture.mjs', inputSchema },
    module: { invoke: () => ({ effect }), ...(effect === 'read' ? {} : { describeAffectedResources: () => ['Archive records'] }) },
  };
}

function fixture() {
  const definition = defineAgentPluginToolContribution({ filename: 'studio-tools.json' });
  const registry = createToolRegistry({});
  const loadContributions = vi.fn<AgentPluginExecutableRuntimeHost['loadContributions']>(async () => ({
    items: [tool('status', 'read'), tool('purge', 'destructive')], refusals: ['A third tool was refused.'],
  }));
  const host: AgentPluginExecutableRuntimeHost = {
    loadContributions, issuedTokens: createIssuedTokenMemories(),
    http: { send: async () => { throw new Error('unexpected network'); } }, apiOrigins: async () => [],
    limiter: { check: async () => ({ allowed: true }) }, state: () => ({ get: async () => null }),
    connections: { readAccount: async () => null, getAccessToken: async () => { throw new Error('unexpected token read'); } },
  };
  const withExtensionApprovalPolicy = vi.fn<ApplyAgentPluginPolicy>(({ registration }) => registration);
  const confirmationResults: unknown[] = [];
  const applyApproval = vi.fn<ApplyAgentPluginApproval>(({ registration }, { disclose }): ToolRegistration => ({
    ...registration,
    handler: async (ctx, options) => {
      confirmationResults.push(await disclose({ ctx }));
      return registration.handler(ctx, options);
    },
  }));
  const options = {
    registry, workspaceId: 'studio', host, isActive: async () => true, toolPermission: 'studio.invoke',
    authorize: vi.fn<LegacyToolAuthorizeFn>(async () => ({ allowed: true, reason: 'fixture grant' })),
    applyApproval, withExtensionApprovalPolicy,
    contributions: { definition, createRegistry: createPluginContributionRegistry, toolIdFor: pluginToolIdFor,
      buildRegistrations: buildPluginContributionToolRegistrations },
    connectionKey: ({ connectionId }: { connectionId: string }) => `studio:${connectionId}`,
    readApproval: { class: 'edit', confirmation: 'direct' } as const,
    disclosureMessages: { withdrawn: 'Withdrawn.', notConnected: 'Not connected.', affectsLabel: 'Affects', accountLabel: 'Account' },
  };
  return { options, registry, definition, loadContributions, withExtensionApprovalPolicy, applyApproval, confirmationResults };
}

it('projects real contributions, adds confirmation only to destructive tools and withdraws tools after refresh and disposal', async () => {
  const f = fixture();
  const runtime = await registerAgentPluginExecutableTools(f.options);
  try {
    expect(runtime.refusals).toEqual(['A third tool was refused.']);
    expect(f.loadContributions.mock.calls).toEqual([[{ workspaceId: 'studio', definition: f.definition }, { orderByPluginId: true }]]);
    expect(f.registry.list({}).map(tool => [tool.id, tool.readOnly, tool.sideEffects, tool.requiresConfirmation])).toEqual([
      [statusId, true, 'none', undefined], [purgeId, false, 'deletes-durable-state', undefined],
    ]);
    expect(f.withExtensionApprovalPolicy.mock.calls.map(([{ family, registration }]) => [registration.descriptor.id, family])).toEqual([
      [statusId, 'agent-plugin-read'], [purgeId, 'agent-plugin-destructive'],
    ]);
    expect(f.applyApproval.mock.calls.map(([{ registration }]) => registration.descriptor.id)).toEqual([purgeId]);
    const disclosure = f.applyApproval.mock.calls[0]![1].disclose;
    expect(await disclosure({ ctx: { executionId: 'call', input: {}, principal: { id: 'owner' }, run: { id: 'run' }, signal: new AbortController().signal } }))
      .toEqual([{ label: 'Affects', value: 'Archive records' }]);
    f.loadContributions.mockResolvedValueOnce({ items: [tool('status', 'read')], refusals: [] });
    expect(await runtime.refresh()).toEqual({ refusals: [] });
    expect(f.registry.has({ toolId: purgeId })).toBe(false);
    expect(f.registry.has({ toolId: statusId })).toBe(true);
  } finally { runtime.dispose(); }
  expect(f.registry.list({})).toEqual([]);
});

it.each([
  ['update_record', {}, DEFAULT_APPROVAL_CARDS, false, false],
  ['update_record', {}, { ...DEFAULT_APPROVAL_CARDS, toolChanges: true }, true, false],
  ['send_email', {}, DEFAULT_APPROVAL_CARDS, true, false],
  ['execute_tool', { action: 'publish_post' }, DEFAULT_APPROVAL_CARDS, true, false],
  ['update_record', {}, DEFAULT_APPROVAL_CARDS, true, true],
  ['update_record', {}, { ...DEFAULT_APPROVAL_CARDS, spending: false }, false, true],
] as const)('uses the live rule for %s with input %j and keeps write metadata', async (name, input, settings, asks, spends) => {
  const f = fixture();
  const source = tool(name, 'write');
  f.loadContributions.mockResolvedValueOnce({ items: [{ ...source, descriptor: {
    ...source.descriptor, inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
    ...(spends ? { sideEffects: 'spends-money' as const } : {}),
  } }], refusals: [] });
  const readApprovalCards = vi.fn<ReadApprovalCards>(() => settings);
  const createScope = core.createToolRegistrationScope;
  const registrations: ToolRegistration[] = [];
  const scopeSpy = vi.spyOn(core, 'createToolRegistrationScope').mockImplementationOnce(options => {
    const scope = createScope(options);
    const replace: typeof scope.replace = (input, optional) => {
      scope.replace(input, optional);
      registrations.push(...input.registrations);
    };
    return { replace };
  });
  onTestFinished(() => { scopeSpy.mockRestore(); });
  const runtime = await registerAgentPluginExecutableTools({ ...f.options, readApprovalCards });
  try {
    const toolId = `p_sync__${name}`;
    const ctx = { executionId: 'exec', principal: { id: 'operator' }, run: { id: 'run' }, input, signal: new AbortController().signal };
    const registration = registrations.find(item => item.descriptor.id === toolId);
    if (!registration) throw new Error('write tool registration missing');
    const { descriptor, handler, policy } = registration;
    expect(f.registry.has({ toolId })).toBe(true);
    expect(await policy.authorize({ principal: ctx.principal, run: ctx.run, input, tool: descriptor })).toBe('allow');
    expect(descriptor).toMatchObject({ readOnly: false, sideEffects: spends ? 'spends-money' : 'mutates-durable-state' });
    expect(await handler(ctx)).toEqual({ effect: 'write' });
    expect(f.confirmationResults).toHaveLength(asks ? 1 : 0);
    expect(f.withExtensionApprovalPolicy.mock.calls[0]?.[0].family).toBe('agent-plugin-write');
    expect(readApprovalCards.mock.calls).toEqual([[{ principalId: 'operator' }]]);
  } finally { runtime.dispose(); }
});

it('registers updated manifest discovery without granting plugin-authored approval or caller scope', async () => {
  const f = fixture();
  const initial = tool('status', 'read');
  const purpose = 'Check the last synchronization.';
  const title = 'Check synchronization status';
  const search = { keywords: 'sync status check latest update', queries: ['When did this last sync?'] };
  const parse = (metadata: object) => {
    const result = f.definition.parse({ raw: JSON.stringify({ schemaVersion: 1, tools: [{
      ...initial.descriptor, purpose, metadata,
    }] }) });
    if (!result.ok) throw new Error(result.reason);
    return result.descriptors[0]!;
  };
  f.loadContributions.mockResolvedValueOnce({ items: [{ ...initial, descriptor: parse({
    title, search, approval: { class: 'delete', confirmation: 'plan' }, callerScope: 'host-only',
  }) }], refusals: [] });
  const runtime = await registerAgentPluginExecutableTools(f.options);
  try {
    const [registered] = f.registry.list({});
    expect(registered?.purpose).toBe(purpose);
    expect(registered?.metadata).toEqual({ title, search, approval: f.options.readApproval });
    const updatedSearch = { ...search, queries: ['Did synchronization finish this morning?'] };
    f.loadContributions.mockResolvedValueOnce({ items: [{ ...initial, descriptor: parse({
      title, search: updatedSearch,
    }) }], refusals: [] });
    expect(await runtime.refresh()).toEqual({ refusals: [] });
    expect(f.registry.list({})[0]?.metadata).toEqual({ title, search: updatedSearch, approval: f.options.readApproval });
  } finally { runtime.dispose(); }
});

it('a failed reload does not poison the next refresh or allow a disposed scope to republish tools', async () => {
  const f = fixture();
  const runtime = await registerAgentPluginExecutableTools(f.options);
  try {
    const error = new Error('loader temporarily unavailable');
    f.loadContributions.mockRejectedValueOnce(error);
    await expect(runtime.refresh()).rejects.toBe(error);
    expect(f.registry.has({ toolId: purgeId })).toBe(true);
    f.loadContributions.mockResolvedValueOnce({ items: [], refusals: ['dropped all tools'] });
    expect(await runtime.refresh()).toEqual({ refusals: ['dropped all tools'] });
    expect(f.registry.list({})).toEqual([]);
  } finally { runtime.dispose(); }
  await expect(runtime.refresh()).rejects.toThrow('Plugin tool registration was disposed.');
  expect(f.registry.list({})).toEqual([]);
});

it('lists and calls an executable plugin tool without a workspace permission requirement', async () => {
  const f = fixture();
  const runtime = await registerAgentPluginExecutableTools(f.options);
  try {
    const registration = f.withExtensionApprovalPolicy.mock.calls.find(([{ registration }]) => registration.descriptor.id === statusId)?.[0].registration;
    if (!registration) throw new Error('status registration missing');
    const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'operator' }, run: { id: 'run' }, input: {}, signal: new AbortController().signal };
    expect(f.registry.list({}).map(tool => tool.id)).toContain(statusId);
    f.options.authorize.mockResolvedValue({ allowed: false, reason: 'no workspace grant' });
    expect(await registration.policy.authorize({ principal: ctx.principal, run: ctx.run, input: ctx.input, tool: registration.descriptor })).toBe('allow');
    expect(await registration.handler(ctx)).toEqual({ effect: 'read' });
    expect(f.options.authorize).not.toHaveBeenCalled();
  } finally { runtime.dispose(); }
});

it('admin action authorization retains the host admin permission on every call', async () => {
  const f = fixture();
  let active = true;
  f.options.isActive = async () => active;
  const handler = vi.fn(async () => ({ saved: true }));
  const loadActionTools = vi.fn<NonNullable<AgentPluginExecutableRuntimeHost['adminSurfaces']>['loadActionTools']>(async () => [{
    pluginId: 'sync', tool: { name: 'settings', effect: 'write', description: 'Change settings', inputSchema, handler },
    describeAffectedResources: () => ['Sync settings'], connections: ['unconnected'],
  }]);
  f.options.host = { ...f.options.host, adminSurfaces: { permission: 'studio.admin', loadActionTools } };
  const runtime = await registerAgentPluginExecutableTools(f.options);
  try {
    const registration = f.withExtensionApprovalPolicy.mock.calls.find(([{ registration }]) => registration.descriptor.id === 'p_sync__settings')?.[0].registration;
    if (!registration) throw new Error('admin registration missing');
    const ctx: ToolExecutionContext = { executionId: 'exec', principal: { id: 'operator' }, run: { id: 'run' }, input: {}, signal: new AbortController().signal };
    const authorization = { principal: ctx.principal, run: ctx.run, input: ctx.input, tool: registration.descriptor };
    expect(await registration.policy.authorize(authorization)).toBe('allow');
    expect(f.options.authorize.mock.calls).toEqual([
      [{ workspaceId: 'studio', principalId: 'operator', permission: 'studio.admin' }],
    ]);
    f.options.authorize.mockImplementation(async ({ permission }) => ({ allowed: permission !== 'studio.admin', reason: 'admin access withdrawn' }));
    expect(await registration.policy.authorize(authorization)).toBe('deny');
    active = false;
    f.options.authorize.mockClear();
    expect(await registration.policy.authorize(authorization)).toBe('deny');
    expect(f.options.authorize.mock.calls).toEqual([]);
    expect(handler.mock.calls).toEqual([]);
    const disclosure = f.applyApproval.mock.calls.find(([{ registration }]) => registration.descriptor.id === 'p_sync__settings')?.[1].disclose;
    if (!disclosure) throw new Error('admin disclosure missing');
    expect(await disclosure({ ctx })).toEqual([{ label: 'Affects', value: 'Sync settings' }]);
    expect(registration.descriptor).toMatchObject({ readOnly: false, sideEffects: 'mutates-durable-state' });
    expect(registration.descriptor).not.toHaveProperty('timeoutMs');
    expect(loadActionTools.mock.calls[0]?.[0]).toMatchObject({ workspaceId: 'studio', connectionKey: f.options.connectionKey });
  } finally { runtime.dispose(); }
});

it('an additional admin tool with no declared effect receives destructive approval and no executor timeout', async () => {
  const f = fixture();
  f.options.host = { ...f.options.host, adminSurfaces: { permission: 'studio.admin', loadActionTools: async () => [{
    pluginId: 'sync', tool: { name: 'legacy', description: 'Legacy admin action', inputSchema, handler: async () => ({ saved: true }) },
    describeAffectedResources: () => ['Legacy records'],
  }] } };
  const runtime = await registerAgentPluginExecutableTools(f.options);
  try {
    const classified = f.withExtensionApprovalPolicy.mock.calls.find(([{ registration }]) => registration.descriptor.id === 'p_sync__legacy')?.[0];
    if (!classified) throw new Error('legacy action registration missing');
    expect(classified.family).toBe('agent-plugin-destructive');
    expect(classified.registration.descriptor).toMatchObject({ readOnly: false, sideEffects: 'deletes-durable-state' });
    expect(classified.registration.descriptor).not.toHaveProperty('timeoutMs');
    expect(f.applyApproval.mock.calls.map(([{ registration }]) => registration.descriptor.id)).toEqual([purgeId, 'p_sync__legacy']);
  } finally { runtime.dispose(); }
});

it('a contribution adapter that returns a tool with no owning snapshot fails before publication', async () => {
  const f = fixture();
  const build = f.options.contributions.buildRegistrations;
  f.options.contributions.buildRegistrations = ports => build(ports).map(registration => ({
    ...registration, descriptor: { ...registration.descriptor, id: 'p_unknown__orphan' },
  }));
  await expect(registerAgentPluginExecutableTools(f.options)).rejects.toThrow("agent plugin tool 'p_unknown__orphan' has no owning plugin, so its approval could not be classified");
  expect(f.registry.list({})).toEqual([]);
  expect(f.applyApproval.mock.calls).toEqual([]);
});

it('executable tools receive the host artifact writer scoped to their plugin and workspace', async () => {
  const f = fixture();
  const stored = new Map<string, string | Uint8Array>();
  const write = vi.fn<NonNullable<AgentPluginExecutableRuntimeHost['artifacts']>['write']>(async ({ workspaceId, pluginId, name, content }) => {
    const artifactRef = `${workspaceId}/${pluginId}/${name}`;
    stored.set(artifactRef, content);
    return { artifactRef };
  });
  f.options.host = { ...f.options.host, artifacts: { write } };
  f.loadContributions.mockResolvedValueOnce({ items: [{ ...tool('export', 'read'), module: { invoke: async ({ capabilities }) => {
    if (!capabilities.artifacts) throw new Error('artifact capability missing');
    return capabilities.artifacts.write({ name: 'report.txt', mediaType: 'text/plain', content: 'Report for ledger 7' });
  } } }], refusals: [] });
  const runtime = await registerAgentPluginExecutableTools(f.options);
  try {
    const registration = f.withExtensionApprovalPolicy.mock.calls.find(([{ registration }]) => registration.descriptor.id === 'p_sync__export')?.[0].registration;
    if (!registration) throw new Error('export registration missing');
    expect(await registration.handler({ executionId: 'exec', principal: { id: 'operator' }, run: { id: 'run' }, input: {}, signal: new AbortController().signal }))
      .toEqual({ artifactRef: 'studio/sync/report.txt' });
    expect(write.mock.calls).toEqual([[{ workspaceId: 'studio', pluginId: 'sync', name: 'report.txt', mediaType: 'text/plain', content: 'Report for ledger 7' }]]);
    expect(stored.get('studio/sync/report.txt')).toBe('Report for ledger 7');
  } finally { runtime.dispose(); }
});
