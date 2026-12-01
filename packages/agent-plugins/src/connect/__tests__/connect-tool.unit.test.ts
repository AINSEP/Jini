import type { ToolExecutionContext, ToolExecutionOptions } from '@jini-ai/core';
import { createApprovalHandler } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { runAgentPluginConnect } from '../connect-tool.js';
import type { AgentPluginConnectApiConnectionsPort, AgentPluginConnectDeps, AgentPluginConnectHost, AgentPluginConnectOptions } from '../contracts.js';
import { endpoint, memoryMcp, row, sealed } from './mcp-fixture.js';

const oauth = { type: 'streamable-http', authMode: 'oauth', url: endpoint } as const;
const token = { type: 'streamable-http', url: endpoint, tokenAuth: { helpUrl: 'https://api.example.test/help', probeUrl: 'https://api.example.test/me' } } as const;
const surfaces = { channel: 'studio' };
const declaredConnection = { connectionRef: 'api-19' };
type Deps = AgentPluginConnectDeps<typeof surfaces, typeof declaredConnection>;
type Host = AgentPluginConnectHost<typeof surfaces>;

function fixture({ signal = new AbortController().signal }: { signal?: AbortSignal } = {}) {
  const ctx: ToolExecutionContext = { executionId: 'call', principal: { id: 'owner' }, run: { id: 'run' }, input: { pluginId: 'sync' }, signal };
  const { rows, mcp } = memoryMcp(row({ oauthStatus: 'disconnected', sealedOAuth: null }));
  const describe = vi.fn();
  const approvalDecisions: ('approve' | 'declined' | 'expired' | 'abandoned')[] = [];
  const approvals: Host['approvals'] = {
    accessApprovalHandler(required, options) {
      return async (ctx, executionOptions = {}) => {
        const prepared = await required.prepare({ ctx }, executionOptions);
        if (options.ask({ prepared })) {
          describe(required.describe({ ctx, prepared }));
          const decision = approvalDecisions.shift();
          if (!decision) throw new Error('missing fixture decision');
          if (decision !== 'approve') return options.declined({ reason: decision, prepared });
        }
        return required.run({ ctx, prepared }, executionOptions);
      };
    },
    notConfirmedResult: ({ reason }) => ({ cancelled: true, ...(reason === 'declined' ? {} : { reason }), note: 'Consent was not granted.' }),
  };
  const showSignIn = vi.fn(async (_input: { signInUrl: string }) => {});
  const waiter = new AbortController();
  const host = {
    toolId: 'studio_connect', permissions: { connect: 'studio.connect', apiConnectionWrite: 'studio.write-connection' },
    entityType: 'plugin', approvalErrorCode: 'needs-consent', approvals,
    messages: {
      signInRefused: ({ detail }) => `Sign-in not opened: ${detail}`,
      unsupportedSignIn: ({ kind }) => `Unsupported sign-in: ${kind}`,
      connectionNotSetUp: ({ serverKey }) => `Not provisioned: ${serverKey}`,
      multipleTokenServers: ({ pluginId }) => `Too many token servers for ${pluginId}`,
      noTokenCardAdapter: () => 'Token card unavailable',
      pluginOff: ({ pluginId }, options) => `Enable ${pluginId} first.${options?.credentialCards?.length ? ' Use its key card.' : ''}`,
      notInstalled: ({ pluginId }) => `Plugin not installed: ${pluginId}`,
      noOAuthService: () => 'OAuth service missing',
      multipleOAuthServers: ({ serverKeys }) => `Choose one server: ${serverKeys.join(', ')}`,
      noConnection: ({ pluginId }) => `No sign-in for ${pluginId}`,
      multipleApiConnections: ({ count }) => `Too many API connections: ${count}`,
      missingEmitter: () => 'Open sign-in in chat',
    },
    publicUrl: { redirectUri: ({ serverId }) => `https://studio.example.test/callback/${serverId}` },
    federation: { classifyTrust: () => 'auto-admit', messages: {
      combinedGrantRejected: ({ detail }) => detail, sourceConfiguredSeparately: ({ connectionId }) => `Access not owned: ${connectionId}`,
      sseTransportUnsupported: () => 'No SSE', headersUnsupported: () => 'No headers',
    } },
    actors: { connectDeclined: 'studio:declined' },
    chooseDestination: vi.fn<Host['chooseDestination']>(async () => 'site'),
    waitAtSignInCard: vi.fn<Host['waitAtSignInCard']>(async ({ connect }) => connect({ signal: waiter.signal, showSignIn })),
  } satisfies Host;
  const readInstalled = vi.fn<Deps['resolveInstalledPlugin']>(async () => ({ servers: {} }));
  const isPluginEnabled = vi.fn<Deps['isPluginEnabled']>(async () => true);
  const authorize = vi.fn<Deps['authorize']>(async () => ({ allowed: true, reason: 'operator grant' }));
  const loadSafe = vi.fn<Deps['credentials']['loadSafe']>(async () => []);
  const deps = { workspaceId: 'studio', isPluginEnabled, resolveInstalledPlugin: readInstalled, credentials: { loadSafe }, authorize, mcp, host } satisfies Deps;
  const emitSurface = vi.fn(async () => {});
  const run = (overrides: Partial<Deps> = {}, options: AgentPluginConnectOptions = {}) => runAgentPluginConnect({
    routeDeps: { ...deps, ...overrides }, surfaces, pluginId: 'sync', ctx,
  }, options);
  return { run, ctx, rows, mcp, host, authorize, readInstalled, isPluginEnabled, loadSafe, describe, approvalDecisions, showSignIn, waiter, emitSurface };
}

it('an off plugin can point to its key card but never provisions a connection', async () => {
  const f = fixture();
  f.isPluginEnabled.mockResolvedValue(false);
  f.readInstalled.mockResolvedValue({ servers: { main: token }, credentialCards: [{
    providerId: 'sync', label: 'Sync', category: 'general', title: 'Token', baseUrl: 'https://api.example.test',
  }] });
  await expect(f.run()).rejects.toThrow('Enable sync first. Use its key card.');
  expect(f.readInstalled.mock.calls).toEqual([['sync']]);
  expect(f.mcp.repo.findByServerId.mock.calls).toEqual([]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
});

it('refuses absent installation, missing declarations and missing OAuth service before a save', async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValueOnce(null).mockResolvedValueOnce({ servers: {} }).mockResolvedValueOnce({ servers: { main: oauth } });
  await expect(f.run()).rejects.toThrow('Plugin not installed: sync');
  await expect(f.run()).rejects.toThrow('No sign-in for sync');
  await expect(f.run()).rejects.toThrow('OAuth service missing');
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
});

it('token-only sign-in delegates to the existing card and preserves saved and refused outcomes', async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: token } });
  const saveToken = vi.fn<NonNullable<AgentPluginConnectOptions['saveToken']>>()
    .mockResolvedValueOnce({ saved: true, next: 'Edit preferences.' })
    .mockResolvedValueOnce({ saved: false, reason: 'refused', message: 'Use a read token.' })
    .mockResolvedValueOnce({ saved: false, reason: 'cancelled' });
  const options = { saveToken, emitSurface: f.emitSurface };
  await expect(f.run()).rejects.toThrow('Token card unavailable');
  expect(await f.run({}, options)).toEqual({ status: 'connected', next: 'Edit preferences.' });
  expect(await f.run({}, options)).toEqual({ status: 'not-connected', reason: 'refused', message: 'Use a read token.' });
  expect(await f.run({}, options)).toEqual({ status: 'not-connected', reason: 'cancelled' });
  expect(saveToken.mock.calls).toEqual(Array(3).fill([{ ctx: f.ctx, pluginId: 'sync' }, { emitSurface: f.emitSurface }]));
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
});

function apiFixture() {
  const f = fixture();
  const listConnections = vi.fn<AgentPluginConnectApiConnectionsPort<typeof declaredConnection>['listConnections']>(async () => [declaredConnection]);
  const connect = vi.fn<AgentPluginConnectApiConnectionsPort<typeof declaredConnection>['connect']>(async ({ showSignIn }) => {
    await showSignIn({ signInUrl: '/api/connect' });
    return { status: 'connected', connectionRef: 'api-19' };
  });
  return { ...f, apiConnections: { listConnections, connect, sharingAvailable: true } };
}

it('API connection sign-in forwards the owner’s shared destination and the wait selected for this call', async () => {
  const f = apiFixture();
  f.host.chooseDestination.mockResolvedValue('shared');
  const options: ToolExecutionOptions = { emitSurface: f.emitSurface };
  expect(await f.run({ apiConnections: f.apiConnections, ownerPrincipalId: Promise.resolve('owner'), pollIntervalMs: 17, waitTimeoutMs: 400 }, options)).toEqual({ status: 'connected', connectionRef: 'api-19' });
  expect(f.apiConnections.listConnections.mock.calls).toEqual([[{ pluginId: 'sync' }]]);
  expect(f.host.chooseDestination.mock.calls).toEqual([[{ surfaces, ctx: f.ctx, pluginDisplayName: 'Sync', available: true }, options]]);
  expect(f.apiConnections.connect.mock.calls).toEqual([[{ destination: 'shared', connection: declaredConnection, actorId: 'owner', signal: f.waiter.signal,
    pollIntervalMs: 17, waitTimeoutMs: 400, showSignIn: f.showSignIn }]]);
  expect(f.showSignIn.mock.calls).toEqual([[{ signInUrl: '/api/connect' }]]);
});

it('a non-owner sees no sharing option and cancellation never signs in', async () => {
  const f = apiFixture();
  f.host.chooseDestination.mockResolvedValue(null);
  expect(await f.run({ apiConnections: f.apiConnections, ownerPrincipalId: Promise.resolve('installation-owner') })).toEqual({
    status: 'not-connected', reason: 'cancelled', next: 'Sign-in was cancelled. Continue without this connection.',
  });
  expect(f.host.chooseDestination.mock.calls).toEqual([[{ surfaces, ctx: f.ctx, pluginDisplayName: 'Sync', available: false }, {}]]);
  expect(f.apiConnections.connect.mock.calls).toEqual([]);
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
});

it('declining a retained token’s access proposal saves only the decline marker and never opens a token card', async () => {
  const f = fixture();
  const saved = row({ authMode: 'static_env', oauthStatus: null });
  f.rows.set('main', saved);
  f.readInstalled.mockResolvedValue({ servers: { main: { ...token, defaultTools: { allow: ['read'], write: [] } } } });
  f.approvalDecisions.push('declined');
  const saveToken = vi.fn<NonNullable<AgentPluginConnectOptions['saveToken']>>();
  expect(await f.run({}, { saveToken })).toEqual({ status: 'not-connected', cancelled: true, note: 'Consent was not granted.' });
  expect(f.describe.mock.calls).toEqual([[{
    toolId: 'studio_connect', errorCode: 'needs-consent', title: 'Allow access for sync?',
    access: { resources: [{
      id: 'main', label: 'External MCP source: https://api.example.test/mcp',
      previous: { enabled: false, allow: [], write: [] }, proposed: { enabled: true, allow: ['read'], write: [] },
      revision: 'source:https://api.example.test/mcp:static_env', scope: { personId: 'owner', siteId: 'studio' },
    }] },
    details: [], description: 'Your existing sign-in is reused. Only the listed access is turned on.', confirmLabel: 'Allow access',
  }]]);
  expect(f.rows.get('main')).toMatchObject({ enabled: false, allowedToolNames: '[]', sealedOAuth: saved.sealedOAuth, writeGrantsUpdatedByPrincipalId: 'studio:declined' });
  expect(saveToken.mock.calls).toEqual([]);
});

function mcpOAuth() {
  type Service = NonNullable<Deps['externalMcpOAuth']>;
  return {
    beginConnect: vi.fn<Service['beginConnect']>(async () => ({
      kind: 'redirect_required', authorizationUrl: 'https://proxy.example.test/owner/sign-in?private=fixture',
      expiresAt: '2030-01-01T00:05:00Z',
    })),
    isSignInRefusal: vi.fn<Service['isSignInRefusal']>(() => false),
  };
}

it('declining retained OAuth access preserves sign-in and never reprovisions or reopens it', async () => {
  const f = fixture();
  const saved = row();
  f.rows.set('main', saved);
  f.readInstalled.mockResolvedValue({ servers: { main: { ...oauth, defaultTools: { allow: ['read'], write: [] } } } });
  f.approvalDecisions.push('declined');
  const externalMcpOAuth = mcpOAuth();
  expect(await f.run({ externalMcpOAuth })).toEqual({ status: 'not-connected', cancelled: true, note: 'Consent was not granted.' });
  expect(f.describe.mock.calls).toEqual([[{
    toolId: 'studio_connect', errorCode: 'needs-consent', title: 'Allow access for sync?',
    access: { resources: [{ id: 'main', label: 'External MCP source: https://api.example.test/mcp',
      previous: { enabled: false, allow: [], write: [] }, proposed: { enabled: true, allow: ['read'], write: [] },
      revision: 'source:https://api.example.test/mcp:oauth', scope: { personId: 'owner', siteId: 'studio' } }] },
    details: [], description: 'Your existing sign-in is reused. Only the listed access is turned on.', confirmLabel: 'Allow access',
  }]]);
  expect(f.rows.get('main')).toMatchObject({ enabled: false, allowedToolNames: '[]', sealedOAuth: saved.sealedOAuth,
    writeGrantsUpdatedByPrincipalId: 'studio:declined' });
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
});

it('refuses an OAuth server key with no usable connection id without reading or writing a row', async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { '???': oauth } });
  const externalMcpOAuth = mcpOAuth();
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow('Not provisioned: ???');
  expect(f.mcp.repo.findByServerId.mock.calls).toEqual([]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
});

it('describes a direct reuse without an access proposal through the real approval lifecycle', async () => {
  const f = fixture();
  f.rows.set('main', row());
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  const askHuman = vi.fn(async () => ({ confirmed: true as const }));
  f.host.approvals.accessApprovalHandler = (required, options) => createApprovalHandler({
    prepare: required.prepare,
    describe: input => {
      const description = required.describe(input);
      f.describe(description);
      return { ask: options.ask({ prepared: input.prepared }), description };
    },
    askHuman, run: required.run, notConfirmed: options.declined,
  });
  const externalMcpOAuth = mcpOAuth();
  expect(await f.run({ externalMcpOAuth })).toEqual({ status: 'connected' });
  expect(f.describe.mock.calls).toEqual([[{
    toolId: 'studio_connect', errorCode: 'needs-consent', title: 'Allow access for sync?', details: [],
    description: 'Your existing sign-in is reused. Only the listed access is turned on.', confirmLabel: 'Allow access',
  }]]);
  expect(askHuman.mock.calls).toEqual([]);
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
  expect(f.rows.get('main')?.sealedOAuth).toEqual(sealed);
});

it('waits at a same-origin MCP sign-in link, then observes the stored credential without returning the link', async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  f.showSignIn.mockImplementationOnce(async () => { f.rows.set('main', row({ sealedOAuth: sealed, oauthStatus: 'connected' })); });
  expect(await f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).toEqual({ status: 'connected' });
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([[{ serverId: 'main', redirectUri: 'https://studio.example.test/callback/main', delivery: 'hosted' }]]);
  expect(f.showSignIn.mock.calls).toEqual([[{ signInUrl: '/owner/sign-in' }]]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(f.describe.mock.calls).toEqual([]);
});

it('a bounded MCP wait without a confirmed credential stays waiting rather than claiming success', async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  expect(await f.run({ externalMcpOAuth, waitTimeoutMs: 0 }, { emitSurface: f.emitSurface })).toEqual({ status: 'waiting-for-sign-in' });
  expect(f.showSignIn.mock.calls).toEqual([[{ signInUrl: '/owner/sign-in' }]]);
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
});

it('MCP sign-in refusal never opens a human card, and unclassified faults propagate unchanged', async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  const refused = new Error('Provider did not open sign-in.');
  const fault = new Error('Transport unavailable');
  externalMcpOAuth.beginConnect.mockRejectedValueOnce(refused).mockRejectedValueOnce(fault);
  externalMcpOAuth.isSignInRefusal.mockImplementation(({ error }) => error === refused);
  await expect(f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).rejects.toThrow('Sign-in not opened: Provider did not open sign-in.');
  await expect(f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).rejects.toBe(fault);
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
  expect(externalMcpOAuth.isSignInRefusal.mock.calls).toEqual([[{ error: refused }], [{ error: fault }]]);
});


it.each([
  ["ambiguous token servers", { main: token, second: token }, "Too many token servers for sync"],
  ["invalid token id", { "???": token }, "Not provisioned: ???"],
  ["missing card adapter", { main: token }, "Token card unavailable"],
] as const)("refuses %s without writing a connection", async (_label, servers, message) => {
  const f = fixture();
  f.readInstalled.mockResolvedValueOnce({ servers });
  await expect(f.run()).rejects.toThrow(message);
  expect(f.mcp.saveServer).not.toHaveBeenCalled();
  expect(f.host.waitAtSignInCard).not.toHaveBeenCalled();
});

it("an off OAuth plugin never opens sign-in, and an unreadable declaration still fails closed", async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.isPluginEnabled.mockResolvedValue(false);
  f.readInstalled.mockResolvedValueOnce({ servers: { main: oauth } }).mockRejectedValueOnce(new Error("Manifest unreadable"));
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow("Enable sync first.");
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow("Enable sync first.");
  expect(externalMcpOAuth.beginConnect).not.toHaveBeenCalled();
  expect(f.mcp.saveServer).not.toHaveBeenCalled();
});

it("reuses a signed-in token connection without opening a token or OAuth card", async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: token } });
  f.rows.set("main", row({ authMode: "static_env", sealedOAuth: sealed }));
  const saveToken = vi.fn<NonNullable<AgentPluginConnectOptions["saveToken"]>>();
  expect(await f.run({}, { saveToken })).toEqual({ status: "connected" });
  expect(saveToken).not.toHaveBeenCalled();
  expect(f.mcp.saveServer).not.toHaveBeenCalled();
});

it.each([
  ["missing row", null],
  ["foreign owner", row({ provisionedByPluginId: "foreign", authMode: "static_env" })],
  ["different URL", row({ url: "https://other.example.test/mcp", authMode: "static_env" })],
] as const)("does not reuse a token for a %s", async (_label, existing) => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: token } });
  f.rows.clear();
  if (existing) f.rows.set("main", existing);
  const saveToken = vi.fn<NonNullable<AgentPluginConnectOptions["saveToken"]>>(async () => ({ saved: false, reason: "cancelled" }));
  expect(await f.run({}, { saveToken })).toEqual({ status: "not-connected", reason: "cancelled" });
  expect(saveToken).toHaveBeenCalledExactlyOnceWith({ ctx: f.ctx, pluginId: "sync" }, {});
  expect(f.mcp.saveServer).not.toHaveBeenCalled();
});

it("refuses multiple API connections before asking where to save a sign-in", async () => {
  const f = apiFixture();
  f.apiConnections.listConnections.mockResolvedValueOnce([declaredConnection, { connectionRef: "other" }]);
  await expect(f.run({ apiConnections: f.apiConnections })).rejects.toThrow("Too many API connections: 2");
  expect(f.host.chooseDestination).not.toHaveBeenCalled();
  expect(f.apiConnections.connect).not.toHaveBeenCalled();
});

it("uses default API wait limits when sharing is unavailable", async () => {
  const f = apiFixture();
  const apiConnections = { ...f.apiConnections, sharingAvailable: false };
  expect(await f.run({ apiConnections })).toEqual({ status: "connected", connectionRef: "api-19" });
  expect(f.host.chooseDestination.mock.calls).toEqual([[{ surfaces, ctx: f.ctx, pluginDisplayName: "Sync", available: false }, {}]]);
  expect(f.apiConnections.connect.mock.calls).toEqual([[{ destination: "site", connection: declaredConnection, actorId: "owner", signal: f.waiter.signal,
    pollIntervalMs: 3_000, waitTimeoutMs: 300_000, showSignIn: f.showSignIn }]]);
});

it("does not reopen OAuth when every declared source already holds a credential", async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  f.rows.set("main", row());
  expect(await f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).toEqual({ status: "connected" });
  expect(externalMcpOAuth.beginConnect).not.toHaveBeenCalled();
  expect(f.host.waitAtSignInCard).not.toHaveBeenCalled();
});

it("refuses ambiguous OAuth sources and unavailable human transport before starting sign-in", async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.readInstalled.mockResolvedValueOnce({ servers: { main: oauth, second: oauth } });
  await expect(f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).rejects.toThrow("Choose one server: main, second");
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow("Open sign-in in chat");
  expect(externalMcpOAuth.beginConnect).not.toHaveBeenCalled();
});

it("a refused OAuth source never opens a sign-in card for a colliding connection", async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.readInstalled.mockResolvedValue({ servers: { main: { ...oauth, type: "sse" } } });
  await expect(f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).rejects.toThrow("Not provisioned: main");
  expect(externalMcpOAuth.beginConnect).not.toHaveBeenCalled();
  expect(f.host.waitAtSignInCard).not.toHaveBeenCalled();
});

it("polls until callback completion and removes its wait timer before returning connected", async () => {
  vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
  try {
    const f = fixture();
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    const pending = f.run({ externalMcpOAuth: mcpOAuth(), pollIntervalMs: 17, waitTimeoutMs: 100 }, { emitSurface: f.emitSurface });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.showSignIn.mock.calls).toEqual([[{ signInUrl: "/owner/sign-in" }]]);
    expect(vi.getTimerCount()).toBe(1);
    f.rows.set("main", row());
    await vi.advanceTimersByTimeAsync(17);
    expect(await pending).toEqual({ status: "connected" });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("a bounded poll wait reaches its deadline without claiming a saved sign-in", async () => {
  vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
  try {
    const f = fixture();
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    const pending = f.run({ externalMcpOAuth: mcpOAuth(), pollIntervalMs: 17, waitTimeoutMs: 20 }, { emitSurface: f.emitSurface });
    await vi.advanceTimersByTimeAsync(20);
    expect(await pending).toEqual({ status: "waiting-for-sign-in" });
    expect(vi.getTimerCount()).toBe(0);
    expect(f.mcp.applyAccess).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it("aborting an in-flight default poll releases its timer and ends the sign-in wait", async () => {
  vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
  try {
    const f = fixture();
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    const pending = f.run({ externalMcpOAuth: mcpOAuth() }, { emitSurface: f.emitSurface });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    f.waiter.abort();
    expect(await pending).toEqual({ status: "waiting-for-sign-in" });
    expect(vi.getTimerCount()).toBe(0);
    expect(f.mcp.applyAccess).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});


it.each([
  ["declined", "Your sign-in was saved. No additional tool access was granted."],
  ["expired", "Your sign-in was saved. No additional tool access was granted. The access review expired. Do not retry or reopen it automatically. Wait for a new explicit request."],
  ["abandoned", "Your sign-in was saved. No additional tool access was granted. The access review ended with the run. Do not retry or reopen it automatically. Wait for a new explicit request."],
] as const)("keeps a completed sign-in when its subsequent access review is %s", async (reason, note) => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: { ...oauth, defaultTools: { allow: ["read"], write: [] } } } });
  f.showSignIn.mockImplementationOnce(async () => { f.rows.set("main", row()); });
  f.approvalDecisions.push(reason);
  const result = await f.run({ externalMcpOAuth: mcpOAuth() }, { emitSurface: f.emitSurface });
  expect(result).toEqual({ status: "not-connected", cancelled: true, ...(reason === "declined" ? {} : { reason }), note });
  expect(f.rows.get("main")?.sealedOAuth).toBe(sealed);
  expect(f.rows.get("main")?.enabled).toBe(false);
  expect(f.showSignIn).toHaveBeenCalledTimes(1);
});

it("revalidates an approved source against the installed declaration before changing access", async () => {
  const f = fixture();
  f.rows.set("main", row({ authMode: "static_env" }));
  f.readInstalled.mockResolvedValue({ servers: { main: { ...token, defaultTools: { allow: ["read"], write: [] } } } });
  f.approvalDecisions.push("approve");
  f.describe.mockImplementationOnce(() => { f.readInstalled.mockResolvedValue({ servers: {} }); });
  await expect(f.run()).rejects.toThrow("The 'sync' connection declaration changed after approval. Request the access change again. Nothing was granted.");
  expect(f.mcp.applyAccess).not.toHaveBeenCalled();
  expect(f.rows.get("main")?.enabled).toBe(false);
});

it("reports a partial access save accurately if a later connection write fails", async () => {
  const f = fixture();
  const declared = { ...oauth, defaultTools: { allow: ["read"], write: [] } };
  f.readInstalled.mockResolvedValue({ servers: { main: declared, second: declared } });
  f.rows.set("main", row());
  f.rows.set("second", row({ serverId: "second" }));
  f.approvalDecisions.push("approve");
  f.mcp.applyAccess.mockImplementationOnce(async ({ serverId, access }) => {
    const saved = f.rows.get(serverId)!;
    f.rows.set(serverId, { ...saved, enabled: access.enabled, allowedToolNames: JSON.stringify(access.allowedToolNames) });
  }).mockRejectedValueOnce(new Error("second source locked"));
  await expect(f.run({ externalMcpOAuth: mcpOAuth() })).rejects.toThrow("Access was saved for main. The remaining access update did not finish. Error: second source locked Ask to connect the plugin again to finish.");
  expect(f.rows.get("main")).toMatchObject({ enabled: true, allowedToolNames: '["read"]' });
  expect(f.rows.get("second")?.enabled).toBe(false);
  expect(f.mcp.notifyRosterChanged).not.toHaveBeenCalled();
});


it("refuses a device-code OAuth start instead of promising an unsupported sign-in card", async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  const externalMcpOAuth = mcpOAuth();
  externalMcpOAuth.beginConnect.mockResolvedValueOnce({ kind: "device_code", userCode: "ABCD", verificationUri: "https://provider.example.test/device", verificationUriComplete: null,
    expiresAt: "2030-01-01T00:05:00Z", intervalSeconds: 5 });
  await expect(f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).rejects.toThrow("Unsupported sign-in: device_code");
  expect(f.host.waitAtSignInCard).not.toHaveBeenCalled();
  expect(f.showSignIn).not.toHaveBeenCalled();
});

it("does not grant any access when the reviewed source changes before approval runs", async () => {
  const f = fixture();
  f.rows.set("main", row({ authMode: "static_env" }));
  f.readInstalled.mockResolvedValue({ servers: { main: { ...token, defaultTools: { allow: ["read"], write: [] } } } });
  f.approvalDecisions.push("approve");
  f.describe.mockImplementationOnce(() => { f.rows.set("main", row({ authMode: "static_env", allowedToolNames: '["changed"]' })); });
  await expect(f.run()).rejects.toThrow("The plugin access changed while this card was open. Request the access change again. Nothing was granted.");
  expect(f.mcp.applyAccess).not.toHaveBeenCalled();
  expect(f.rows.get("main")).toMatchObject({ enabled: false, allowedToolNames: '["changed"]' });
});

it("does not start a sleep timer when cancellation arrives during the poll's row read", async () => {
  vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
  try {
    const f = fixture();
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    f.showSignIn.mockImplementationOnce(async () => {
      f.mcp.repo.findByServerId.mockImplementationOnce(async () => { f.waiter.abort(); return row({ oauthStatus: "pending", sealedOAuth: null }); });
    });
    expect(await f.run({ externalMcpOAuth: mcpOAuth() }, { emitSurface: f.emitSurface })).toEqual({ status: "waiting-for-sign-in" });
    expect(f.showSignIn).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});


it("grants only the sources with a changed declaration and leaves a signed-in sibling without defaults alone", async () => {
  const f = fixture();
  f.rows.set("main", row());
  f.rows.set("sibling", row({ serverId: "sibling" }));
  f.readInstalled.mockResolvedValue({ servers: { sibling: oauth, main: { ...oauth, defaultTools: { allow: ["read"], write: [] } } } });
  f.approvalDecisions.push("approve");
  expect(await f.run({ externalMcpOAuth: mcpOAuth() })).toEqual({ status: "connected" });
  expect(f.mcp.applyAccess.mock.calls.map(([input]) => [input.serverId, input.access])).toEqual([["main", { enabled: true, allowedToolNames: ["read"], writeAllowedToolNames: [] }]]);
  expect(f.rows.get("main")).toMatchObject({ enabled: true, allowedToolNames: '["read"]' });
  expect(f.rows.get("sibling")).toMatchObject({ enabled: false, allowedToolNames: null });
  // Provisioning refreshes the roster, then the approved access change refreshes it again.
  expect(f.mcp.notifyRosterChanged.mock.calls).toEqual([[{}, {}], [{}, {}]]);
});

it("an ended run refuses an approved access write before changing any connection", async () => {
  const controller = new AbortController();
  const f = fixture({ signal: controller.signal });
  f.rows.set("main", row({ authMode: "static_env" }));
  f.readInstalled.mockResolvedValue({ servers: { main: { ...token, defaultTools: { allow: ["read"], write: [] } } } });
  f.approvalDecisions.push("approve");
  f.describe.mockImplementationOnce(() => { controller.abort(); });
  await expect(f.run()).rejects.toThrow("The run ended. Other connections were not changed.");
  expect(f.mcp.applyAccess).not.toHaveBeenCalled();
  expect(f.rows.get("main")?.enabled).toBe(false);
});

it("preserves a first access-write error without claiming any partial save", async () => {
  const f = fixture();
  const fault = new Error("Access storage unavailable");
  f.rows.set("main", row({ authMode: "static_env" }));
  f.readInstalled.mockResolvedValue({ servers: { main: { ...token, defaultTools: { allow: ["read"], write: [] } } } });
  f.approvalDecisions.push("approve");
  f.mcp.applyAccess.mockRejectedValueOnce(fault);
  await expect(f.run()).rejects.toBe(fault);
  expect(f.rows.get("main")?.enabled).toBe(false);
  expect(f.mcp.notifyRosterChanged).not.toHaveBeenCalled();
});

it.each(["removed", "reowned"] as const)("refuses a source %s after provisioning but before the sign-in begins", async change => {
  const f = fixture();
  const unsigned = row({ oauthStatus: "disconnected", sealedOAuth: null });
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  f.mcp.repo.findByServerId.mockResolvedValueOnce(unsigned).mockResolvedValueOnce(unsigned).mockImplementationOnce(async () => {
    if (change === "removed") { f.rows.delete("main"); return null; }
    const changed = { ...unsigned, provisionedByPluginId: "other" };
    f.rows.set("main", changed);
    return changed;
  });
  const externalMcpOAuth = mcpOAuth();
  await expect(f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).rejects.toThrow("Not provisioned: main");
  expect(externalMcpOAuth.beginConnect).not.toHaveBeenCalled();
  expect(f.host.waitAtSignInCard).not.toHaveBeenCalled();
});
