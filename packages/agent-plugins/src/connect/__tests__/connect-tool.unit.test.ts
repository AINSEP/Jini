import type { ToolExecutionContext, ToolExecutionOptions } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { runAgentPluginConnect } from '../connect-tool.js';
import type { AgentPluginConnectApiConnectionsPort, AgentPluginConnectDeps, AgentPluginConnectHost, AgentPluginConnectOptions } from '../contracts.js';
import { endpoint, memoryMcp, row, sealed } from './mcp-fixture.js';

const CONNECTED_NOTE = 'Tools from this connection that are not in your tool list yet are available from your next message. Do not reconnect it.';

const oauth = { type: 'streamable-http', authMode: 'oauth', url: endpoint } as const;
const token = { type: 'streamable-http', url: endpoint, tokenAuth: { helpUrl: 'https://api.example.test/help', probeUrl: 'https://api.example.test/me' } } as const;
const surfaces = { channel: 'studio' };
const declaredConnection = { connectionRef: 'api-19' };
type Deps = AgentPluginConnectDeps<typeof surfaces, typeof declaredConnection>;
type Host = AgentPluginConnectHost<typeof surfaces>;

function fixture() {
  const caller = new AbortController();
  const ctx: ToolExecutionContext = { executionId: 'call', principal: { id: 'owner' }, run: { id: 'run' }, input: { pluginId: 'sync' }, signal: caller.signal };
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
  return { run, ctx, caller, rows, mcp, host, authorize, readInstalled, isPluginEnabled, loadSafe, describe, approvalDecisions, showSignIn, waiter, emitSurface };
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
  expect(await f.run({}, options)).toEqual({ status: 'connected', next: 'Edit preferences.', note: CONNECTED_NOTE });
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

it('waits at a same-origin MCP sign-in link, then observes the stored credential without returning the link', async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  f.showSignIn.mockImplementationOnce(async () => { f.rows.set('main', row({ sealedOAuth: sealed, oauthStatus: 'connected' })); });
  expect(await f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).toEqual({ status: 'connected', note: CONNECTED_NOTE });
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

it.each(['oauth', 'unreadable'] as const)('an off plugin with %s declarations fails closed without connection work', async mode => {
  const f = fixture();
  f.isPluginEnabled.mockResolvedValue(false);
  if (mode === 'oauth') f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  else f.readInstalled.mockRejectedValue(new Error('manifest unavailable'));
  await expect(f.run()).rejects.toThrow('Enable sync first.');
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
});

it('refuses multiple token servers and an invalid token server id before any row read', async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValueOnce({ servers: { main: token, second: token } })
    .mockResolvedValueOnce({ servers: { '???': token } });
  await expect(f.run()).rejects.toThrow('Too many token servers for sync');
  await expect(f.run()).rejects.toThrow('Not provisioned: ???');
  expect(f.mcp.repo.findByServerId.mock.calls).toEqual([]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
});

it.each([
  { label: 'no row', initial: null },
  { label: 'another plugin owner', initial: row({ provisionedByPluginId: 'other', authMode: 'static_env' }) },
  { label: 'another endpoint', initial: row({ url: 'https://other.example.test/mcp', authMode: 'static_env' }) },
])('a retained token with $label requires a new token card', async ({ initial }) => {
  const f = fixture();
  f.rows.clear();
  if (initial) f.rows.set('main', initial);
  f.readInstalled.mockResolvedValue({ servers: { main: token } });
  const saveToken = vi.fn<NonNullable<AgentPluginConnectOptions['saveToken']>>(async () => ({ saved: false, reason: 'cancelled', message: '' }));
  expect(await f.run({}, { saveToken })).toEqual({ status: 'not-connected', reason: 'cancelled' });
  expect(saveToken.mock.calls).toEqual([[{ ctx: f.ctx, pluginId: 'sync' }, {}]]);
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
});

it('an operator-owned saved token is adopted after access approval and keeps the credential', async () => {
  const f = fixture();
  f.rows.set('main', row({ provisionedByPluginId: null, authMode: 'static_env', oauthStatus: null }));
  f.readInstalled.mockResolvedValue({ servers: { main: { ...token, defaultTools: { allow: ['read'], write: [] } } } });
  f.approvalDecisions.push('approve');
  expect(await f.run()).toEqual({ status: 'connected', note: CONNECTED_NOTE });
  expect(f.rows.get('main')).toMatchObject({ provisionedByPluginId: 'sync', enabled: true, allowedToolNames: '["read"]', sealedOAuth: sealed });
  expect(f.describe.mock.calls).toHaveLength(1);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
});

it('reuses all retained OAuth sign-ins without opening another sign-in card', async () => {
  const f = fixture();
  f.rows.set('main', row());
  f.rows.set('second', row({ serverId: 'second', authMode: 'static_env', oauthStatus: null }));
  f.readInstalled.mockResolvedValue({ servers: { main: oauth, second: { ...oauth, tokenAuth: token.tokenAuth } } });
  const externalMcpOAuth = mcpOAuth();
  expect(await f.run({ externalMcpOAuth })).toEqual({ status: 'connected', note: CONNECTED_NOTE });
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
});

it('refuses several pending OAuth servers and refused provisioning before starting sign-in', async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.rows.set('second', row({ serverId: 'second', sealedOAuth: null, oauthStatus: 'disconnected' }));
  f.readInstalled.mockResolvedValue({ servers: { main: oauth, second: oauth } });
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow('Choose one server: main, second');
  f.readInstalled.mockResolvedValue({ servers: { main: { ...oauth, type: 'sse' } } });
  f.mcp.saveServer.mockRejectedValueOnce(new Error('native details'));
  const refused = f.run({ externalMcpOAuth, mcp: { ...f.mcp, classifyError: () => 'unconfigured' } });
  await expect(refused).rejects.toThrow('Not provisioned: main. the credential store is unavailable to seal the MCP credentials');
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
});

it('requires a surface emitter before starting the OAuth exchange', async () => {
  const f = fixture();
  const externalMcpOAuth = mcpOAuth();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow('Open sign-in in chat');
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
});

it.each(['expired', 'abandoned', 'declined'] as const)('a post-sign-in access review that is %s keeps sign-in without granting tools', async decision => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: { ...oauth, defaultTools: { allow: ['read'], write: [] } } } });
  f.approvalDecisions.push(decision);
  f.showSignIn.mockImplementationOnce(async () => { f.rows.set('main', row()); });
  const lifecycle = decision === 'declined' ? '' : ` The access review ${decision === 'expired' ? 'expired' : 'ended with the run'}. Do not retry or reopen it automatically. Wait for a new explicit request.`;
  expect(await f.run({ externalMcpOAuth: mcpOAuth() }, { emitSurface: f.emitSurface })).toEqual({
    status: 'not-connected', cancelled: true, ...(decision === 'declined' ? {} : { reason: decision }),
    note: `Your sign-in was saved. No additional tool access was granted.${lifecycle}`,
  });
  expect(f.rows.get('main')).toMatchObject({ sealedOAuth: sealed, enabled: false, allowedToolNames: decision === 'declined' ? '[]' : null });
  expect(f.mcp.applyAccess.mock.calls).toHaveLength(decision === 'declined' ? 1 : 0);
});

it('a saved sign-in grants the reviewed defaults after the human approves', async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: { ...oauth, defaultTools: { allow: ['read', 'patch'], write: ['patch'] } } } });
  f.approvalDecisions.push('approve');
  f.showSignIn.mockImplementationOnce(async () => { f.rows.set('main', row()); });
  expect(await f.run({ externalMcpOAuth: mcpOAuth() }, { emitSurface: f.emitSurface })).toEqual({ status: 'connected', note: CONNECTED_NOTE });
  expect(f.rows.get('main')).toMatchObject({ enabled: true, sealedOAuth: sealed, allowedToolNames: '["read","patch"]', writeAllowedToolNames: '["patch"]', writeGrantsUpdatedByPrincipalId: 'owner' });
});

it.each([null, { servers: {} }])('refuses an installation or declaration removed after retained-access preparation: %j', async installed => {
  const f = fixture();
  f.rows.set('main', row({ authMode: 'static_env' }));
  f.readInstalled.mockResolvedValueOnce({ servers: { main: token } }).mockResolvedValueOnce(installed);
  await expect(f.run()).rejects.toThrow("The 'sync' connection declaration changed after approval. Request the access change again. Nothing was granted.");
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
});

it('refuses changed access after preparation rather than applying a stale approval', async () => {
  const f = fixture();
  f.rows.set('main', row({ authMode: 'static_env' }));
  f.readInstalled.mockResolvedValueOnce({ servers: { main: token } }).mockImplementationOnce(async () => {
    f.rows.set('main', row({ authMode: 'static_env', enabled: true, allowedToolNames: '["operator-choice"]' }));
    return { servers: { main: token } };
  });
  await expect(f.run()).rejects.toThrow('The plugin access changed while this card was open. Request the access change again. Nothing was granted.');
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  expect(f.rows.get('main')?.allowedToolNames).toBe('["operator-choice"]');
});

it('a failed retained grant propagates unchanged when no source was saved', async () => {
  const f = fixture();
  f.rows.set('main', row({ authMode: 'static_env' }));
  f.readInstalled.mockResolvedValue({ servers: { main: { ...token, defaultTools: { allow: ['read'], write: [] } } } });
  f.approvalDecisions.push('approve');
  const fault = new Error('source changed at write');
  f.mcp.applyAccess.mockRejectedValueOnce(fault);
  await expect(f.run()).rejects.toBe(fault);
  expect(f.rows.get('main')).toMatchObject({ enabled: false, allowedToolNames: null });
});

it('reports a partial retained grant without undoing the source already saved', async () => {
  const f = fixture();
  f.rows.set('main', row());
  f.rows.set('second', row({ serverId: 'second' }));
  const declared = { ...oauth, defaultTools: { allow: ['read'], write: [] } };
  f.readInstalled.mockResolvedValue({ servers: { main: declared, second: declared } });
  f.approvalDecisions.push('approve');
  const saveAccess = f.mcp.applyAccess.getMockImplementation()!;
  f.mcp.applyAccess.mockImplementation(async input => {
    if (input.serverId === 'second') throw new Error('Nothing was changed by this approval.');
    await saveAccess(input);
  });
  await expect(f.run({ externalMcpOAuth: mcpOAuth() })).rejects.toThrow('Access was saved for main. The remaining access update did not finish. Error: That connection was left unchanged. Ask to connect the plugin again to finish.');
  expect(f.rows.get('main')).toMatchObject({ enabled: true, allowedToolNames: '["read"]' });
  expect(f.rows.get('second')).toMatchObject({ enabled: false, allowedToolNames: null });
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
});

it('API sign-in refuses multiple declarations and forwards default timing when sharing is absent', async () => {
  const f = apiFixture();
  f.apiConnections.listConnections.mockResolvedValueOnce([declaredConnection, { connectionRef: 'api-20' }]);
  await expect(f.run({ apiConnections: f.apiConnections })).rejects.toThrow('Too many API connections: 2');
  const { sharingAvailable: _sharing, ...apiConnections } = f.apiConnections;
  expect(await f.run({ apiConnections }, { emitSurface: f.emitSurface })).toEqual({ status: 'connected', connectionRef: 'api-19' });
  expect(f.host.chooseDestination.mock.calls[0]?.[0].available).toBe(false);
  expect(f.apiConnections.connect.mock.calls).toEqual([[{
    destination: 'site', connection: declaredConnection, actorId: 'owner', signal: f.waiter.signal, showSignIn: f.showSignIn,
    pollIntervalMs: 3000, waitTimeoutMs: 300000,
  }]]);
});

it('polls until OAuth completion and releases the sleep timer and listener', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const f = fixture();
  const remove = vi.spyOn(f.waiter.signal, 'removeEventListener');
  try {
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    const pending = f.run({ externalMcpOAuth: mcpOAuth(), pollIntervalMs: 17, waitTimeoutMs: 100 }, { emitSurface: f.emitSurface });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    f.rows.set('main', row());
    await vi.advanceTimersByTimeAsync(17);
    expect(await pending).toEqual({ status: 'connected', note: CONNECTED_NOTE });
    expect(vi.getTimerCount()).toBe(0);
    expect(remove.mock.calls.map(([event]) => event)).toEqual(['abort']);
  } finally { f.waiter.abort(); remove.mockRestore(); vi.useRealTimers(); }
});

it('cancelling a sleeping OAuth poll promptly releases its timer and returns waiting', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const f = fixture();
  try {
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    const pending = f.run({ externalMcpOAuth: mcpOAuth(), pollIntervalMs: 17, waitTimeoutMs: 100 }, { emitSurface: f.emitSurface });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    f.waiter.abort();
    expect(await pending).toEqual({ status: 'waiting-for-sign-in' });
    expect(vi.getTimerCount()).toBe(0);
    expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  } finally { f.waiter.abort(); vi.useRealTimers(); }
});

it('rejects a device-code start rather than showing an unusable redirect card', async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  const externalMcpOAuth = mcpOAuth();
  externalMcpOAuth.beginConnect.mockResolvedValueOnce({ kind: 'device_code', userCode: 'ABCD', verificationUri: 'https://api.example.test/device',
    verificationUriComplete: null, expiresAt: '2030-01-01T00:05:00Z', intervalSeconds: 5 });
  await expect(f.run({ externalMcpOAuth }, { emitSurface: f.emitSurface })).rejects.toThrow('Unsupported sign-in: device_code');
  expect(f.host.waitAtSignInCard.mock.calls).toEqual([]);
  expect(f.showSignIn.mock.calls).toEqual([]);
});

it.each(['removed', 'foreign-owner'] as const)('refuses an OAuth connection whose row is %s after provisioning', async change => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  let notifications = 0;
  f.mcp.notifyRosterChanged.mockImplementation(async () => {
    // Empty retained-access completion notifies first; the provisioning notifier races a removal next.
    if (++notifications === 2) {
      if (change === 'removed') f.rows.delete('main');
      else f.rows.set('main', row({ provisionedByPluginId: 'foreign', oauthStatus: 'disconnected', sealedOAuth: null }));
    }
  });
  const externalMcpOAuth = mcpOAuth();
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow('Not provisioned: main');
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
  expect(f.rows.get('main')?.provisionedByPluginId).toBe(change === 'removed' ? undefined : 'foreign');
});

it('refuses a colliding unsigned OAuth source without starting its sign-in', async () => {
  const f = fixture();
  f.rows.set('main', row({ provisionedByPluginId: 'foreign', url: 'https://foreign.example.test/mcp', oauthStatus: 'disconnected', sealedOAuth: null }));
  f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
  const externalMcpOAuth = mcpOAuth();
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow('Not provisioned: main');
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(f.rows.get('main')).toMatchObject({ provisionedByPluginId: 'foreign', url: 'https://foreign.example.test/mcp' });
});

it('declining retained OAuth access never opens another sign-in or provisions another source', async () => {
  const f = fixture();
  f.rows.set('main', row());
  f.readInstalled.mockResolvedValue({ servers: { main: { ...oauth, defaultTools: { allow: ['read'], write: [] } }, extra: oauth } });
  f.approvalDecisions.push('declined');
  const externalMcpOAuth = mcpOAuth();
  expect(await f.run({ externalMcpOAuth })).toEqual({ status: 'not-connected', cancelled: true, note: 'Consent was not granted.' });
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(f.rows.has('extra')).toBe(false);
  expect(f.rows.get('main')).toMatchObject({ sealedOAuth: sealed, enabled: false, writeGrantsUpdatedByPrincipalId: 'studio:declined' });
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
});

it('an aborted retained-access grant leaves the saved token and tool decisions unchanged', async () => {
  const f = fixture();
  const current = row({ authMode: 'static_env' });
  f.rows.set('main', current);
  f.readInstalled.mockResolvedValue({ servers: { main: { ...token, defaultTools: { allow: ['read'], write: [] } } } });
  f.approvalDecisions.push('approve');
  const ended = new Error('caller ended before token access');
  f.caller.abort(ended);
  // Token-only connect checks the caller's signal even before preparing access.
  await expect(f.run()).rejects.toBe(ended);
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  expect(f.rows.get('main')).toBe(current);
});

it('an empty API connection declaration refuses before asking for a destination', async () => {
  const f = apiFixture();
  f.apiConnections.listConnections.mockResolvedValueOnce([]);
  await expect(f.run({ apiConnections: f.apiConnections })).rejects.toThrow('No sign-in for sync');
  expect(f.host.chooseDestination.mock.calls).toEqual([]);
  expect(f.apiConnections.connect.mock.calls).toEqual([]);
});

it('a poll cancelled during its row read starts no sleep timer', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const f = fixture();
  try {
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    f.showSignIn.mockImplementationOnce(async () => {
      f.mcp.repo.findByServerId.mockImplementationOnce(async () => { f.waiter.abort(); return row({ oauthStatus: 'pending', sealedOAuth: null }); });
    });
    expect(await f.run({ externalMcpOAuth: mcpOAuth() }, { emitSurface: f.emitSurface })).toEqual({ status: 'waiting-for-sign-in' });
    expect(vi.getTimerCount()).toBe(0);
    expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  } finally { f.waiter.abort(); vi.useRealTimers(); }
});

it('a disconnected OAuth poll stops exactly at its deadline and clears its listeners', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const f = fixture();
  const remove = vi.spyOn(f.waiter.signal, 'removeEventListener');
  try {
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    const pending = f.run({ externalMcpOAuth: mcpOAuth(), pollIntervalMs: 17, waitTimeoutMs: 20 }, { emitSurface: f.emitSurface });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(19);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ status: 'waiting-for-sign-in' });
    expect(vi.getTimerCount()).toBe(0);
    expect(remove.mock.calls.map(([event]) => event)).toEqual(['abort', 'abort']);
    expect(f.rows.get('main')?.oauthStatus).toBe('disconnected');
  } finally { f.waiter.abort(); remove.mockRestore(); vi.useRealTimers(); }
});

it('stops an approved grant when the run ends during the final declaration read', async () => {
  const f = fixture();
  const current = row({ authMode: 'static_env' });
  f.rows.set('main', current);
  const installed = { servers: { main: { ...token, defaultTools: { allow: ['read'], write: [] } } } };
  f.readInstalled.mockResolvedValueOnce(installed).mockImplementationOnce(async () => { f.caller.abort(); return installed; });
  f.approvalDecisions.push('approve');
  await expect(f.run()).rejects.toThrow('The run ended. Other connections were not changed.');
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  expect(f.rows.get('main')).toBe(current);
});

it('connect permission denial prevents activation, declaration and credential reads', async () => {
  const f = fixture();
  f.authorize.mockResolvedValueOnce({ allowed: false, reason: 'workspace membership revoked' });
  await expect(f.run()).rejects.toMatchObject({ permission: 'studio.connect', reason: 'workspace membership revoked',
    message: "principal 'owner' is not authorized for 'studio.connect' (workspace membership revoked)" });
  expect(f.authorize.mock.calls).toEqual([[{ workspaceId: 'studio', principalId: 'owner', permission: 'studio.connect', entityType: 'plugin', entityId: 'sync' }]]);
  expect(f.isPluginEnabled.mock.calls).toEqual([]);
  expect(f.readInstalled.mock.calls).toEqual([]);
  expect(f.mcp.repo.findByServerId.mock.calls).toEqual([]);
  expect(f.loadSafe.mock.calls).toEqual([]);
});

it('reuses a stored token when the host has no roster notification port', async () => {
  const f = fixture();
  f.rows.set('main', row({ authMode: 'static_env' }));
  f.readInstalled.mockResolvedValue({ servers: { main: token } });
  const { notifyRosterChanged: _notify, ...mcp } = f.mcp;
  expect(await f.run({ mcp })).toEqual({ status: 'connected', note: CONNECTED_NOTE });
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(f.rows.get('main')).toMatchObject({ sealedOAuth: sealed, enabled: false, allowedToolNames: null });
});

it('a pre-aborted sign-in waiter returns waiting without starting a polling timer', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const f = fixture();
  try {
    f.waiter.abort();
    f.readInstalled.mockResolvedValue({ servers: { main: oauth } });
    expect(await f.run({ externalMcpOAuth: mcpOAuth() }, { emitSurface: f.emitSurface })).toEqual({ status: 'waiting-for-sign-in' });
    expect(f.showSignIn.mock.calls).toEqual([[{ signInUrl: '/owner/sign-in' }]]);
    expect(vi.getTimerCount()).toBe(0);
    expect(f.mcp.applyAccess.mock.calls).toEqual([]);
  } finally { f.waiter.abort(); vi.useRealTimers(); }
});

it('an invalid OAuth server key is refused without looking up or creating a connection', async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValue({ servers: { '???': oauth } });
  const externalMcpOAuth = mcpOAuth();
  await expect(f.run({ externalMcpOAuth })).rejects.toThrow('Not provisioned: ???');
  expect(f.mcp.repo.findByServerId.mock.calls).toEqual([]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
  expect(externalMcpOAuth.beginConnect.mock.calls).toEqual([]);
});

it('a host summary for retained access omits the access field when no new grants are requested', async () => {
  const f = fixture();
  f.rows.set('main', row({ authMode: 'static_env' }));
  f.readInstalled.mockResolvedValue({ servers: { main: token } });
  const descriptions: unknown[] = [];
  const approvalHandler = f.host.approvals.accessApprovalHandler;
  f.host.approvals.accessApprovalHandler = (required, options) => approvalHandler({ ...required,
    prepare: async (input, executionOptions) => {
      const prepared = await required.prepare(input, executionOptions);
      descriptions.push(required.describe({ ctx: input.ctx, prepared }));
      return prepared;
    },
  }, options);
  expect(await f.run()).toEqual({ status: 'connected', note: CONNECTED_NOTE });
  expect(descriptions).toEqual([{
    toolId: 'studio_connect', errorCode: 'needs-consent', title: 'Allow access for sync?', details: [],
    description: 'Your existing sign-in is reused. Only the listed access is turned on.', confirmLabel: 'Allow access',
  }]);
  expect(f.describe.mock.calls).toEqual([]);
  expect(f.mcp.applyAccess.mock.calls).toEqual([]);
});

it("a plugin off for the run's scope never provisions a connection, and a failing scope lookup refuses", async () => {
  const f = fixture();
  f.isPluginEnabled.mockImplementation(async (_pluginId, options) => options?.pluginScope !== 'app-b');

  await expect(f.run({ scopeFor: () => 'app-b' })).rejects.toThrow('Enable sync first.');
  await expect(f.run({ scopeFor: () => { throw new Error('scope lookup failed'); } })).rejects.toThrow('scope lookup failed');
  expect(f.isPluginEnabled.mock.calls).toEqual([['sync', { pluginScope: 'app-b' }]]);
  expect(f.mcp.saveServer.mock.calls).toEqual([]);
});

it('reuses the direct OAuth sign-in when a hosted proxy is excluded', async () => {
  const f = fixture();
  f.rows.set('main', row());
  f.readInstalled.mockResolvedValue({ servers: { main: oauth, bridge: { ...oauth, type: 'sse', loginProxy: true } } });
  const externalMcpOAuth = mcpOAuth();
  expect(await f.run({ externalMcpOAuth })).toEqual({ status: 'connected', note: CONNECTED_NOTE });
  expect(externalMcpOAuth.beginConnect).not.toHaveBeenCalled();
  expect(f.host.waitAtSignInCard).not.toHaveBeenCalled();
  expect(f.rows.has('bridge')).toBe(false);
});

it('marks missing installations before opening a sign-in card', async () => {
  const f = fixture();
  f.readInstalled.mockResolvedValueOnce(null);
  await expect(f.run()).rejects.toMatchObject({ dispatch: 'not-dispatched' });
  expect(f.host.waitAtSignInCard).not.toHaveBeenCalled();
});
