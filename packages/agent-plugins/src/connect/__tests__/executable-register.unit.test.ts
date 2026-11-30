import { createToolRegistry, type LegacyToolAuthorizeFn, type ToolRegistration } from '@jini-ai/core';
import { buildPluginContributionToolRegistrations, createPluginContributionRegistry, pluginToolIdFor } from '@jini-ai/plugins/host';
import { expect, it, vi } from 'vitest';
import { createIssuedTokenMemories } from '../../lifecycle/tools/capabilities.js';
import { defineAgentPluginToolContribution, type LoadedAgentPluginTool } from '../../lifecycle/tools/definition.js';
import { registerAgentPluginExecutableTools } from '../executable/index.js';
import type { AgentPluginExecutableRuntimeHost, ApplyAgentPluginApproval, ApplyAgentPluginPolicy } from '../executable/ports.js';

const inputSchema = { type: 'object', properties: {}, additionalProperties: false };
const statusId = 'p_sync__status';
const purgeId = 'p_sync__purge';
function tool(name: string, effect: 'read' | 'destructive'): LoadedAgentPluginTool {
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
    authorize: async () => ({ allowed: true, reason: 'fixture grant' }),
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


it("rechecks plugin-tool permission with the workspace and plugin entity before invoking a projected tool", async () => {
  const f = fixture();
  const authorize = vi.fn<LegacyToolAuthorizeFn>(async () => ({ allowed: true, reason: "granted" }));
  const runtime = await registerAgentPluginExecutableTools({ ...f.options, authorize });
  try {
    const registration = f.withExtensionApprovalPolicy.mock.calls.find(([{ registration }]) => registration.descriptor.id === statusId)![0].registration;
    const ctx = { executionId: "call", input: {}, principal: { id: "operator" }, run: { id: "run" }, signal: new AbortController().signal };
    expect(await registration.policy.authorize({ ...ctx, tool: registration.descriptor })).toBe("allow");
    expect(await registration.handler(ctx)).toEqual({ effect: "read" });
    expect(authorize.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ workspaceId: "studio", principalId: "operator", permission: "studio.invoke", entityType: "plugin", entityId: "sync" }]));
  } finally { runtime.dispose(); }
});

it("admin action tools require both plugin activation and the additional admin permission", async () => {
  const f = fixture();
  let active = true;
  let adminAllowed = true;
  const authorize = vi.fn<LegacyToolAuthorizeFn>(async ({ permission }) => ({ allowed: permission !== "studio.admin" || adminAllowed, reason: "fixture decision" }));
  const handler = vi.fn(() => ({ saved: "action" }));
  const loadActionTools: NonNullable<AgentPluginExecutableRuntimeHost["adminSurfaces"]>["loadActionTools"] = async () => [{
    pluginId: "sync", tool: { name: "admin", description: "Manage sync", inputSchema, effect: "write", handler }, describeAffectedResources: () => ["Sync settings"],
  }];
  const runtime = await registerAgentPluginExecutableTools({ ...f.options, authorize, isActive: async () => active,
    host: { ...f.options.host, adminSurfaces: { permission: "studio.admin", loadActionTools } } });
  try {
    const registration = f.withExtensionApprovalPolicy.mock.calls.find(([{ registration }]) => registration.descriptor.id === "p_sync__admin")![0].registration;
    const ctx = { executionId: "admin-call", input: {}, principal: { id: "operator" }, run: { id: "run" }, signal: new AbortController().signal };
    const authorization = { ...ctx, tool: registration.descriptor };
    expect(await registration.policy.authorize(authorization)).toBe("allow");
    expect(authorize.mock.calls).toEqual([
      [{ workspaceId: "studio", principalId: "operator", permission: "studio.invoke", entityType: "plugin", entityId: "sync" }],
      [{ workspaceId: "studio", principalId: "operator", permission: "studio.admin" }],
    ]);
    adminAllowed = false;
    expect(await registration.policy.authorize(authorization)).toBe("deny");
    const checked = authorize.mock.calls.length;
    active = false;
    expect(await registration.policy.authorize(authorization)).toBe("deny");
    expect(authorize).toHaveBeenCalledTimes(checked);
    expect(handler).not.toHaveBeenCalled();
    expect(registration.descriptor).toMatchObject({ readOnly: false, sideEffects: "mutates-durable-state" });
    expect(registration.descriptor).not.toHaveProperty("timeoutMs");
  } finally { runtime.dispose(); }
});


it("forwards the host artifact writer into executable plugin capabilities with the bound scope", async () => {
  const f = fixture();
  const artifact = { name: "report.txt", mediaType: "text/plain", content: "Exported rows" };
  const write = vi.fn<NonNullable<AgentPluginExecutableRuntimeHost["artifacts"]>["write"]>(async () => ({ artifactRef: "artifact-42" }));
  const loaded = tool("export", "destructive");
  f.loadContributions.mockResolvedValueOnce({ items: [{ ...loaded, module: {
    describeAffectedResources: () => ["Report"],
    invoke: async ({ capabilities }) => {
      if (!capabilities.artifacts) throw new Error("Host artifact writer was lost");
      return capabilities.artifacts.write(artifact);
    },
  } }], refusals: [] });
  const runtime = await registerAgentPluginExecutableTools({ ...f.options, host: { ...f.options.host, artifacts: { write } } });
  try {
    const registration = f.withExtensionApprovalPolicy.mock.calls.find(([{ registration }]) => registration.descriptor.id === "p_sync__export")![0].registration;
    const ctx = { executionId: "export-call", input: {}, principal: { id: "operator" }, run: { id: "run" }, signal: new AbortController().signal };
    expect(await registration.handler(ctx)).toEqual({ artifactRef: "artifact-42" });
    expect(write).toHaveBeenCalledExactlyOnceWith({ workspaceId: "studio", pluginId: "sync", ...artifact });
  } finally { runtime.dispose(); }
});

it("classifies a host action with no declared effect conservatively as destructive", async () => {
  const f = fixture();
  const runtime = await registerAgentPluginExecutableTools({ ...f.options, host: { ...f.options.host, adminSurfaces: {
    permission: "studio.admin", loadActionTools: async () => [{ pluginId: "sync", tool: { name: "unspecified", description: "Action", inputSchema, handler: () => "done" }, describeAffectedResources: () => ["Settings"] }],
  } } });
  try {
    const adapted = f.withExtensionApprovalPolicy.mock.calls.find(([{ registration }]) => registration.descriptor.id === "p_sync__unspecified")![0];
    expect(adapted.family).toBe("agent-plugin-destructive");
    expect(adapted.registration.descriptor).toMatchObject({ readOnly: false, sideEffects: "deletes-durable-state" });
    expect(f.applyApproval.mock.calls.map(([{ registration }]) => registration.descriptor.id)).toContain("p_sync__unspecified");
  } finally { runtime.dispose(); }
});

it('refuses a host registration builder that returns a tool without an owning contribution', async () => {
  const f = fixture();
  const orphan: ToolRegistration = {
    descriptor: { id: 'p_orphan__read', description: 'Unowned tool', inputSchema },
    policy: { authorize: () => 'allow' }, handler: async () => 'must never become callable',
  };
  const options = { ...f.options, contributions: {
    ...f.options.contributions, buildRegistrations: () => [orphan],
  } };
  await expect(registerAgentPluginExecutableTools(options)).rejects.toThrow(
    "agent plugin tool 'p_orphan__read' has no owning plugin, so its approval could not be classified",
  );
  expect(f.registry.list({})).toEqual([]);
  expect(f.withExtensionApprovalPolicy.mock.calls).toEqual([]);
  expect(f.applyApproval.mock.calls).toEqual([]);
});
