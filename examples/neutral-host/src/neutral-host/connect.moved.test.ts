/** Moved classes in a neutral host: credential save, connect and provisioning. See `neutral-host.test.ts`. */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, type SurfaceEmission, type ToolExecutionContext, type ToolExecutionOptions } from '@jini-ai/core';
import { createSystemClock, createRandomUuidGenerator } from '@jini-ai/platform/system';
import { removeDirectoryTree } from '@jini-ai/platform/fs';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { askThenReport, createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { mcpUiCards } from '@jini-ai/ui/mcp-ui/cards';
import {
  agentPluginConnectAgentToolCatalogFor, agentPluginConnectDerivedRiskFor, buildAgentPluginConnectCardWithPorts, createCredentialSaveTools,
  createApplyConnectDefaults, parsePluginCredentialCards, resolveAgentPluginMcpServers, runAgentPluginConnect, saveAgentPluginToken,
  switchOnSavedTokenConnection, waitAtAgentPluginSignInCardWithPorts, type AgentPluginAccessTokenToolDeps, type AgentPluginConnectDeps, type AgentPluginConnectResult,
} from '@jini-ai/agent-plugins/connect';
import { createPluginHost, type PluginHostDeps } from '@jini-ai/agent-plugins/connect/plugin-host';
import { resolveInstalledAgentPlugin } from '@jini-ai/agent-plugins/connect/installed-plugin';
import {
  createNeutralHost, createStudioMcp, installBundledPlugin, STUDIO_CALLBACK, type NeutralHost, type StudioMcp,
} from './support/index.ts';

let root: string;
let host: NeutralHost;
let studio: StudioMcp;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'neutral-host-'));
  host = createNeutralHost({ root });
  studio = createStudioMcp({ counters: host.counters });
});
afterEach(() => removeDirectoryTree({ root }));

const ADMIN = 'neutral-host-operator';
const CONNECT_TOOL = 'studio_connect';
const SAVE_TOOL = 'studio_save_credential';
const PERMISSIONS = { connect: 'studio.plugins.connect', apiConnectionWrite: 'studio.connections.write' } as const;
const actors = { connectDefaults: 'studio:connect-defaults', connectDeclined: 'studio:declined' };
const federationMessages = {
  sseTransportUnsupported: () => 'Studio cannot hold SSE servers.', headersUnsupported: () => 'Studio cannot hold headers.',
  combinedGrantRejected: ({ detail }: { detail: string }) => `Studio could not grant access. ${detail}`,
  sourceConfiguredSeparately: ({ connectionId }: { connectionId: string }) => `${connectionId} was configured separately.`,
};
const classifyTrust = (server: Parameters<NeutralHost['lifecycle']['classifyAgentPluginMcpServerTrust']>[0]['server']) => host.lifecycle.classifyAgentPluginMcpServerTrust({ server });
const activationOf = (pluginId: string, enabled: boolean) => host.lifecycle.setAgentPluginActivation({ workspaceRoot: host.workspaceRoot, pluginId, enabled, actor: ADMIN });
const isOn = async (pluginId: string) => host.lifecycle.isAgentPluginActive({ activations: await host.lifecycle.readAgentPluginActivations({ workspaceRoot: host.workspaceRoot }), pluginId });
/** The host's plugin tree as the connect bodies read it: the lifecycle's layout plus its workspaces folder. */
const layout = () => ({ ...host.layout, workspacesDir: join(host.layout.root, 'ws') });
const resolveInstalledPlugin = (pluginId: string) => resolveInstalledAgentPlugin({ workspaceId: host.workspaceId, pluginId, agentPluginLayout: layout(),
  parseCredentialCards: parsePluginCredentialCards, lifecycle: host.lifecycle });
const resolveServers = ({ workspaceId, pluginId }: { workspaceId: string; pluginId: string }) =>
  resolveAgentPluginMcpServers({ agentPluginLayout: layout(), lifecycle: host.lifecycle, workspaceId, pluginId });
const authorize = async () => ({ allowed: true as const, reason: 'studio grant' });
/** The grant every sign-in (and saved token) makes: only the declared lists, only on the plugin's own row. */
const applyConnectDefaults = () => createApplyConnectDefaults({
  ...studio.mcp, combinedGrantRejected: federationMessages.combinedGrantRejected, clock: studio.clock, workspaceId: host.workspaceId, resolveServers, actors,
  enablePlugin: ({ pluginId }) => activationOf(pluginId, true), notifyRosterChanged: () => studio.mcp.notifyRosterChanged({}),
  isPluginOffByOperator: async () => false,
});
const exchangeStore = () => createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });

/** The connect tool as a host wires it: the moved catalog and run function over this host's ports. */
function registerConnectTool() {
  const surfaces = { surfaceExchanges: exchangeStore() };
  const accessAsked: string[] = [];
  let approve = true;
  const deps: AgentPluginConnectDeps<typeof surfaces, never> = {
    workspaceId: host.workspaceId, authorize, isPluginEnabled: isOn, resolveInstalledPlugin,
    credentials: { loadSafe: async () => [] }, mcp: studio.mcp, pollIntervalMs: 5, waitTimeoutMs: 5_000,
    externalMcpOAuth: { isSignInRefusal: () => false, beginConnect: ({ serverId, redirectUri, delivery }) =>
      studio.signIn.beginConnect({ serverId, ...(redirectUri === undefined ? {} : { redirectUri }), ...(delivery === undefined ? {} : { delivery }) }) },
    host: {
      toolId: CONNECT_TOOL, permissions: PERMISSIONS, entityType: 'studio-plugin', approvalErrorCode: 'STUDIO_ACCESS', actors,
      messages: {
        signInRefused: ({ detail }) => `Studio sign-in failed: ${detail}`, unsupportedSignIn: ({ kind }) => `Studio cannot use ${kind}.`,
        connectionNotSetUp: ({ pluginId }) => `Studio could not set up ${pluginId}.`, multipleTokenServers: () => 'Studio: too many token servers.',
        noTokenCardAdapter: () => 'Studio has no key card.', pluginOff: ({ pluginId }) => `Studio: ${pluginId} is switched off.`,
        notInstalled: ({ pluginId }) => `Studio: ${pluginId} is not installed.`, noOAuthService: () => 'Studio has no sign-in service.',
        multipleOAuthServers: () => 'Studio: too many sign-ins.', noConnection: ({ pluginId }) => `Studio: ${pluginId} has nothing to connect.`,
        multipleApiConnections: () => 'Studio: too many connections.', missingEmitter: () => 'Studio cannot show a card here.',
      },
      publicUrl: { redirectUri: () => STUDIO_CALLBACK },
      federation: { classifyTrust, messages: federationMessages },
      approvals: {
        accessApprovalHandler: (steps, { ask, declined }) => async (ctx, optional = {}) => {
          const prepared = await steps.prepare({ ctx }, optional);
          if (!ask({ prepared })) return steps.run({ ctx, prepared }, optional);
          accessAsked.push(steps.describe({ ctx, prepared }).title);
          return approve ? steps.run({ ctx, prepared }, optional) : declined({ reason: 'declined', prepared });
        },
        notConfirmedResult: () => ({ cancelled: true, note: 'Studio: not confirmed.' }),
      },
      chooseDestination: async () => 'site',
      waitAtSignInCard: (required, optional) => waitAtAgentPluginSignInCardWithPorts({
        ...required, surfaceExchanges: surfaces.surfaceExchanges, cards: mcpUiCards, toolId: CONNECT_TOOL,
        buildCard: spec => buildAgentPluginConnectCardWithPorts({ spec, cards: mcpUiCards, identity: { uriNamespace: 'studio', toolId: CONNECT_TOOL, app: { appName: 'studio-connect', appVersion: '1' } } }),
        missingEmitterMessage: 'Studio cannot show a card here.', skippedResult: (): AgentPluginConnectResult => ({ status: 'not-connected', reason: 'skipped' }),
      }, optional),
    },
  };
  for (const registration of buildDomainRegistrations({ domain: 'studio-connect', catalogModule: 'neutral-host',
    catalog: indexCatalogById({ catalog: agentPluginConnectAgentToolCatalogFor({ toolId: CONNECT_TOOL, permission: PERMISSIONS.connect, description: 'Connect in Studio.', pluginIdDescription: 'Studio plugin id.' }) }),
    derivedRisk: agentPluginConnectDerivedRiskFor({ toolId: CONNECT_TOOL }),
    handlers: { [CONNECT_TOOL]: (ctx: ToolExecutionContext, optional: ToolExecutionOptions = {}) =>
      runAgentPluginConnect({ routeDeps: deps, surfaces, ctx, pluginId: requireString({ input: requireInputRecord({ input: ctx.input }), key: 'pluginId' }) }, optional) } })) {
    host.dispatcher.register({ registration });
  }
  return { surfaces, accessAsked, decline: () => { approve = false; } };
}

/** Connects through the tool, with the person signing in at the provider once the card is up. */
async function connectAndSignIn(optional: { readonly forgedState?: string } = {}) {
  const cards: SurfaceEmission[] = [];
  let signedIn: Promise<unknown> | undefined;
  const record = await host.dispatcher.dispatch({ toolId: CONNECT_TOOL, input: { pluginId: 'calendly' } }, { onCard: emission => {
    cards.push(emission);
    if (signedIn) return;
    signedIn = (async () => {
      if (optional.forgedState !== undefined) {
        await expect(studio.completeSignIn({ serverId: 'calendly' }, { state: optional.forgedState })).rejects.toThrow();
        expect((await studio.row('calendly'))?.oauthStatus).not.toBe('connected');
        expect(studio.server.state.issued).toEqual([]);
      }
      await studio.completeSignIn({ serverId: 'calendly' });
    })();
  } });
  await signedIn;
  return { record, cards };
}

describe('moved classes in a neutral host: credential save and connect', () => {
  it('credential save: saves a key through the host card, never echoing it', async () => {
    await installBundledPlugin({ host, pluginId: 'supabase' });
    await activationOf('supabase', true);
    const token = 'fake-studio-token-000000000000';
    const probes: string[] = [];
    let probeAnswer: 'ok' | 'refused' = 'refused';
    const surfaces = { surfaceExchanges: exchangeStore() };
    const unused = async (): Promise<never> => { throw new Error('a different credential kind'); };
    const tokenDeps: AgentPluginAccessTokenToolDeps = {
      workspaceId: host.workspaceId, authorize, resolveInstalledPlugin, mcp: studio.mcp, federation: { classifyTrust, messages: federationMessages },
      credentials: { apply: ({ form }) => form, find: async () => undefined,
        probe: async ({ probeUrl, token: submitted }) => { probes.push(new URL(probeUrl).origin); expect(submitted).toBe(token); return probeAnswer; } },
      preferences: { locale: async () => 'en' },
      tokenValidator: { assertToken: ({ value }) => { if (typeof value !== 'string' || /\s/.test(value)) throw new Error('bad token'); }, inputErrorRule: () => null },
      switchOnSavedToken: ({ target }) => switchOnSavedTokenConnection({ deps: { workspaceId: host.workspaceId, mcp: studio.mcp, onConnected: applyConnectDefaults(),
        isPluginOffByOperator: async () => false, switchPluginOn: async pluginId => { await activationOf(pluginId, true); return true; } },
      pluginId: target.pluginId, connectionId: target.connectionId }),
      messages: {
        connectionNotSetUp: ({ pluginId }) => `Studio could not set up ${pluginId}.`, connectionRepointed: ({ displayName }) => `${displayName} moved.`,
        notInstalled: ({ pluginId }) => `${pluginId} is not installed.`, noTokenSignIn: ({ pluginId }) => `${pluginId} takes no key.`,
        multipleTokenSignIns: () => 'Too many keys.', serverNotSetUp: ({ serverKey }) => `${serverKey} is not set up.`,
        onlyPluginId: () => 'Studio takes only a plugin id.', pluginIdRequired: () => 'Studio needs a plugin id.',
        credentialText: ({ id }) => `Studio ${id}`, translateCredentialMessage: ({ message }) => message,
        savedTokenSwitch: ({ outcome }) => `Studio connection is ${outcome.state}.`,
      },
      host: { toolId: SAVE_TOOL, permission: PERMISSIONS.connect, entityType: 'studio-plugin',
        cardIdentity: { uriNamespace: 'studio', appNames: { connect: 'studio-connect', tokenForm: 'studio-key', tokenOutcome: 'studio-key-result' } },
        cards: mcpUiCards, askThenReport, formMessages: { description: ({ pluginDisplayName }) => `Studio checks your ${pluginDisplayName} key.` } },
    };
    const saveTools = createCredentialSaveTools({ metadata: {}, toolId: SAVE_TOOL, categories: ['ops'], catalogModule: 'neutral-host',
      messages: { description: 'Save a key in the studio card.', oauthRefusal: 'Use studio_connect.' } });
    for (const registration of saveTools.buildCredentialSaveRegistrations({ adapters: {
      apiCreate: unused, apiRotate: unused, mediaProvider: unused, sourceControl: unused, publishHost: unused, pluginProvider: unused,
      agentPluginToken: (ctx, optional = {}) => saveAgentPluginToken({ routeDeps: tokenDeps, surfaces, ctx }, optional),
    } })) host.dispatcher.register({ registration });

    /** Submits the card the way the host's answer route does: by the exchange waiting for this person. */
    const save = () => host.dispatcher.dispatch({ toolId: SAVE_TOOL, input: { kind: 'agent-plugin-token', target: 'supabase' } }, { onCard: () => {
      setImmediate(() => {
        const exchangeId = surfaces.surfaceExchanges.findTypedAnswerTarget({ principalId: ADMIN, toolId: SAVE_TOOL });
        if (exchangeId) surfaces.surfaceExchanges.deliver({ exchangeId, principalId: ADMIN, params: { token } }, { toolId: SAVE_TOOL });
      });
    } });

    const refused = await save();
    expect(refused.result.output).toMatchObject({ saved: false, reason: 'refused' });
    expect((await studio.row('supabase'))?.sealedOAuth ?? null).toBeNull();

    probeAnswer = 'ok';
    const before = host.counters.snapshot();
    const saved = await save();
    const delta = host.counters.since({ before });
    expect(saved.result.output).toEqual({ saved: true, next: 'Studio connection is on.' });
    expect(probes).toEqual(['https://api.supabase.com', 'https://api.supabase.com']);
    const row = await studio.row('supabase');
    expect([row?.authMode, row?.enabled]).toEqual(['static_env', true]);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify([refused.cards, refused.result, saved.cards, saved.result])).not.toContain(token);
    expect(saved.cards.length).toBeGreaterThan(0);
    expect([delta.vaultListCalls, delta.trustedPackageScans]).toEqual([0, 0]);
    // A model-supplied secret is refused before any card is raised.
    const smuggled = await host.dispatcher.dispatch({ toolId: SAVE_TOOL, input: { kind: 'agent-plugin-token', target: 'supabase', token } });
    expect(smuggled.result.status).not.toBe('completed');
    expect(smuggled.cards).toEqual([]);
    expect(JSON.stringify(smuggled.result)).not.toContain(token);
  });

  it('connect: connects a plugin through one card', async () => {
    await installBundledPlugin({ host, pluginId: 'calendly' });
    const { surfaces } = registerConnectTool();
    await activationOf('calendly', false);
    const off = await host.dispatcher.dispatch({ toolId: CONNECT_TOOL, input: { pluginId: 'calendly' } });
    expect(off.result.status).not.toBe('completed');
    expect(JSON.stringify(off.result)).toContain('Studio: calendly is switched off.');
    expect(off.cards).toEqual([]);
    expect(await studio.row('calendly')).toBeNull();

    await activationOf('calendly', true);
    const { record, cards } = await connectAndSignIn();
    expect(record.result.output).toMatchObject({ status: 'connected' });
    expect(new Set(cards.map(card => /ui:\/\/studio\/[a-z-]+/.exec(JSON.stringify(card))?.[0]))).toEqual(new Set(['ui://studio/calendly']));
    expect(JSON.stringify(cards[0])).toContain('/studio/link/calendly');
    expect(surfaces.surfaceExchanges.size()).toBe(0);

    // Already signed in: the second call connects with no card and no new exchange with the provider.
    const requests = studio.server.state.requests.length;
    const again = await host.dispatcher.dispatch({ toolId: CONNECT_TOOL, input: { pluginId: 'calendly' } });
    expect(again.result.output).toMatchObject({ status: 'connected' });
    expect(again.cards).toEqual([]);
    expect(studio.server.state.requests.length).toBe(requests);
  });

  it('connect orchestration: completes an exchange started by a card', async () => {
    await installBundledPlugin({ host, pluginId: 'calendly' });
    await activationOf('calendly', true);
    registerConnectTool();
    const before = host.counters.snapshot();
    const { record, cards } = await connectAndSignIn({ forgedState: 'forged-state' });
    expect(record.result.output).toMatchObject({ status: 'connected' });
    expect(studio.server.state.issued).toHaveLength(1);
    expect((await studio.row('calendly'))?.oauthStatus).toBe('connected');
    expect(await studio.signIn.tokenResolver.resolveAccessToken({ serverId: 'calendly' })).toBe(studio.server.state.issued[0]);
    const seen = JSON.stringify([record.result, cards, await studio.row('calendly')]);
    expect(seen).not.toContain(studio.server.state.issued[0]!);
    expect(seen).not.toContain('fake-code-');
    expect(host.counters.since({ before }).vaultListCalls).toBe(0);
  });

  it('provisioning: provisions what a plugin declares, through the host ports', async () => {
    for (const pluginId of ['calendly', 'composio']) await installBundledPlugin({ host, pluginId });
    const warnings: string[] = [];
    const granted: unknown[] = [];
    let failSaves = false;
    const mcp = { ...studio.mcp, saveServer: async (input: Parameters<typeof studio.mcp.saveServer>[0]) => {
      if (failSaves) throw new Error('studio store full: secret detail');
      return studio.mcp.saveServer(input);
    } };
    const unused = async (): Promise<never> => { throw new Error('not used by provisioning'); };
    const deps: PluginHostDeps<never> = {
      workspaceId: host.workspaceId, agentPluginLayout: layout(), clock: studio.clock, namespace: 'another-studio', discoverPlugins: async () => [],
      getActivation: async () => null, installedMcp: host.lifecycle, classifyTrust, declinedAccessActor: actors.connectDeclined, withLock: ({ run }) => run(),
      mcp, mcpPorts: { projections: mcp.projections, classifyError: mcp.classifyError }, warn: message => warnings.push(message),
      grantSignedInDefaults: async ({ pluginId, servers }, options) => { granted.push({ pluginId, servers: Object.keys(servers), skipped: options.skipServerKeys }); return []; },
      messages: { ...federationMessages, provisioningFailed: () => 'Studio provisioning failed.', approvedSnapshotMissing: () => 'Studio: nothing to approve.', approvedLoadFailed: () => 'Studio load failed.' },
      lifecycle: { listInstalled: unused, preferInstalled: unused, readIdentity: unused, isEnabled: unused, inactivePluginIds: unused, assertWritable: unused, setEnabled: unused, uninstall: unused },
    };
    const capability = createPluginHost({ deps }).getHostCapability({ capability: 'agent-plugin-lifecycle' })!;
    const before = host.counters.snapshot();
    await capability.provisionMcp({ pluginId: 'calendly', principalId: ADMIN });
    const delta = host.counters.since({ before });
    expect(await studio.row('calendly')).toMatchObject({ provisionedByPluginId: 'calendly', url: 'https://mcp.calendly.com/', transport: 'streamable_http', authMode: 'oauth', sealedOAuth: null });
    expect(granted).toEqual([{ pluginId: 'calendly', servers: ['calendly'], skipped: [] }]);
    expect(warnings).toEqual([]);
    expect([delta.sealerOpens, delta.vaultListCalls, delta.trustedPackageScans]).toEqual([0, 0, 0]);

    failSaves = true;
    await capability.provisionMcp({ pluginId: 'composio', principalId: ADMIN });
    expect(await studio.row('composio')).toBeNull();
    expect(warnings.join('\n')).toContain("MCP provisioning for server 'composio' failed");
    expect(warnings.join('\n')).not.toContain('secret detail');
    expect(granted.at(-1)).toMatchObject({ pluginId: 'composio', skipped: ['composio'] });
  });
});
