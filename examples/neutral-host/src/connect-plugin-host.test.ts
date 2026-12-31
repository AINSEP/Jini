/** A9: a second host wires the moved plugin host (`@jini-ai/agent-plugins/connect/plugin-host`) with
 * in-memory ports only — its own namespace, actor ids, paths and copy, no first-host env — and the real
 * moved provisioning/federation bodies. Pins the grant-port order: resolve → provision → failure
 * warning → grant (failed servers skipped), and that every product string comes from host input. */
import { expect, it } from 'vitest';
import { createPluginHost, type PluginHostDeps } from '@jini-ai/agent-plugins/connect/plugin-host';
import { planAgentPluginMcpFederation } from '@jini-ai/agent-plugins/connect';
import { assertNoConsumerNames } from '../../../scripts/lib/assert-no-consumer-names.mjs';

type Step = { step: string; detail?: unknown };

function acmeHost(steps: Step[]) {
  const servers = { alpha: { type: 'http', url: 'https://alpha.acme.test/mcp' }, beta: { type: 'http', url: 'https://beta.acme.test/mcp' } } as const;
  let saves = 0;
  const projections = {
    accessSnapshot: () => ({}) as never, admissionRevision: () => 'rev', readToolGrants: () => ({ allowedToolNames: [], writeAllowedToolNames: [] }),
    validateToolNames: ({ names }: { names: readonly string[] }) => [...names], oauthStatus: () => 'disconnected' as const, hasStaticAccessToken: () => false,
  };
  const applied: unknown[] = [];
  const mcp = {
    repo: { findByServerId: async () => null, upsert: async () => { throw new Error('unused'); }, deleteByServerId: async () => {}, updateAccessIfCurrent: async () => true },
    applyAccess: async (input: unknown) => { applied.push(input); },
    saveServer: async (input: unknown) => { saves += 1; steps.push({ step: 'save', detail: input }); if (saves === 2) throw new Error('acme store full'); return {} as never; },
    classifyError: () => 'other' as const,
    notifyRosterChanged: async () => { steps.push({ step: 'notify' }); },
    projections,
  } as unknown as PluginHostDeps<never>['mcp'];
  const deps: PluginHostDeps<never> = {
    workspaceId: 'acme-ws', agentPluginLayout: { forWorkspace: ({ workspaceId }: { workspaceId: string }) => ({ root: `/srv/acme/${workspaceId}` }) }, clock: { now: () => new Date(0) } as never,
    namespace: 'acme',
    discoverPlugins: async () => [], getActivation: async () => null,
    lifecycle: {
      listInstalled: async () => [], preferInstalled: async ({ installed }) => installed, readIdentity: async () => { throw new Error('unused'); },
      isEnabled: async () => true, inactivePluginIds: async () => new Set(), assertWritable: async () => {}, setEnabled: async () => { throw new Error('unused'); }, uninstall: async () => undefined,
    },
    installedMcp: {
      listInstalledPlugins: async ({ workspaceRoot }) => { steps.push({ step: 'resolve', detail: workspaceRoot }); return [{ pluginId: 'weather', packageRoot: '/srv/acme/pkgs/weather', archiveDigest: 'd1' }] as never; },
      readBundledAgentPluginDigests: async () => new Map() as never,
      preferBundledAgentPluginDigests: ({ installed }) => installed as never,
      readInstalledMcpServers: async () => servers as never,
    },
    classifyTrust: () => 'auto-admit', declinedAccessActor: 'acme:declined',
    withLock: ({ run }) => run(), mcp, mcpPorts: { projections, classifyError: () => 'other' },
    grantSignedInDefaults: async (required, optional) => { steps.push({ step: 'grant', detail: { required, optional } }); return []; },
    warn: message => steps.push({ step: 'warn', detail: message }),
    messages: {
      provisioningFailed: ({ pluginId }) => `acme: ${pluginId} failed`, approvedSnapshotMissing: () => 'acme: no key', approvedLoadFailed: ({ detail }) => `acme: ${detail}`,
      combinedGrantRejected: ({ detail }) => `other-host grant: ${detail}`, sourceConfiguredSeparately: ({ connectionId }) => `acme: ${connectionId} differs`,
      sseTransportUnsupported: () => 'acme: sse unsupported', headersUnsupported: () => 'acme: headers unsupported',
    },
  };
  return { host: createPluginHost({ deps }), applied };
}

it('moved plugin host provisions with the real bodies, warns, then grants with the failed server skipped', async () => {
  const steps: Step[] = [];
  const { host } = acmeHost(steps);
  const capability = host.getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
  await capability.provisionMcp({ pluginId: 'weather', principalId: 'acme-user' });
  expect(steps.map(entry => entry.step)).toEqual(['resolve', 'save', 'save', 'notify', 'warn', 'grant']);
  expect(steps[0]!.detail).toBe('/srv/acme/acme-ws');
  const grant = steps.at(-1)!.detail as { required: { pluginId: string; deps: { workspaceId: string } }; optional: Record<string, unknown> };
  expect(grant.required.pluginId).toBe('weather');
  expect(grant.required.deps.workspaceId).toBe('acme-ws');
  expect(grant.optional).toEqual({ skipServerKeys: ['beta'] });
  // The warning carries fixed words plus the error class; the original text ('acme store full') goes to the host's sink.
  expect(String(steps[4]!.detail)).toContain("MCP provisioning for server 'beta' failed");
  expect(String(steps[4]!.detail)).not.toContain('acme store full');
  assertNoConsumerNames(JSON.stringify(steps), 'host steps');
  expect(JSON.stringify(steps)).not.toMatch(/plugins_set_enabled|system:/);
});

it('attributes declined access to the host actor and plans the SSE server with its declared transport', async () => {
  const steps: Step[] = [];
  const { host, applied } = acmeHost(steps);
  const capability = host.getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
  const accessKey = JSON.stringify([{ connectionId: 'c1', grant: { enabled: true, allow: [], write: [] }, expected: { writeGrantsUpdatedByPrincipalId: null }, current: { enabled: false, allow: [], write: [] } }]);
  await capability.recordDeclinedAccess({ accessKey });
  expect(applied).toMatchObject([{ workspaceId: 'acme-ws', serverId: 'c1', principalId: 'acme:declined' }]);
  const plan = planAgentPluginMcpFederation({ servers: { old: { type: 'sse', url: 'https://old.acme.test' } },
    classifyTrust: () => 'auto-admit', messages: { sseTransportUnsupported: () => 'acme: sse unsupported', headersUnsupported: () => 'acme: headers unsupported' },
  });
  expect(plan.toUpsert).toStrictEqual([{
    connectionId: 'old',
    serverKey: 'old',
    url: 'https://old.acme.test',
    transport: 'sse',
    authMode: 'none',
    acceptsAccessToken: false,
  }]);
  expect(plan.skipped).toEqual([]);
});

it('reports a host policy refusal for an SSE server that requires confirmation', () => {
  const plan = planAgentPluginMcpFederation({
    servers: { events: { type: 'sse', url: 'https://events.example.test/mcp' } },
    messages: {
      sseTransportUnsupported: () => 'SSE is unavailable.',
      headersUnsupported: () => 'Headers are unavailable.',
    },
    classifyTrust: () => 'requires-confirmation',
  });

  expect(plan).toEqual({
    toUpsert: [],
    skipped: [{ serverKey: 'events', reason: 'host policy requires separate confirmation for this MCP server' }],
  });
});
