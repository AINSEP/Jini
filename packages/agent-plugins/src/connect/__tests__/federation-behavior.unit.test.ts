import { expect, it, vi } from 'vitest';
import { findAgentPluginMcpServerDefaults, planAgentPluginMcpFederation, provisionAgentPluginMcpServers } from '../federate-mcp.js';
import { endpoint, memoryMcp, row, sealed } from './mcp-fixture.js';

const oauth = { type: 'streamable-http', authMode: 'oauth', url: endpoint } as const;
const messages = { sseTransportUnsupported: () => 'Use streamable HTTP.', headersUnsupported: () => 'Headers cannot be stored.' };
const classifyTrust = () => 'auto-admit' as const;

it('plans local and remote declarations with supported connection settings', () => {
  const plan = planAgentPluginMcpFederation({ messages, classifyTrust,
    servers: { 'Main OAuth': oauth, 'Plain Remote': { type: 'streamable-http', url: endpoint },
      local: { type: 'stdio', command: 'fixture' },
      events: { type: 'sse', url: endpoint }, headers: { ...oauth, headers: { 'x-project': 'studio' } }, '???': oauth,
    },
  });
  expect(plan.toUpsert).toEqual([
    { connectionId: 'main-oauth', serverKey: 'Main OAuth', url: endpoint, authMode: 'oauth', acceptsAccessToken: false },
    { connectionId: 'plain-remote', serverKey: 'Plain Remote', url: endpoint, authMode: 'none', acceptsAccessToken: false },
    { connectionId: 'local', serverKey: 'local', url: '', authMode: 'none', acceptsAccessToken: false, stdio: { type: 'stdio', command: 'fixture' } },
    { connectionId: 'events', serverKey: 'events', url: endpoint, authMode: 'none', acceptsAccessToken: false, transport: 'sse' },
    { connectionId: 'headers', serverKey: 'headers', url: endpoint, authMode: 'oauth', acceptsAccessToken: false, headers: { 'x-project': 'studio' } },
  ]);
  expect(plan.skipped).toEqual([
    { serverKey: '???', reason: "server key '???' has no valid characters to derive a connection id from" },
  ]);
});

it('reprovisions only an untouched stale row, and adopts legacy rows without replacing credentials or access', async () => {
  const adopt = row({ serverId: 'operator', provisionedByPluginId: null, allowedToolNames: '["keep"]', enabled: true });
  const stale = row({ serverId: 'stale', sealedOAuth: null, oauthStatus: 'disconnected', url: 'https://old.example.test/mcp' });
  const changed = row({ serverId: 'saved', sealedOAuth: sealed, url: 'https://kept.example.test/mcp' });
  const busy = row({ serverId: 'busy', provisionedByPluginId: 'other', url: 'https://owned.example.test/mcp' });
  const { mcp, rows } = memoryMcp(adopt, stale, changed, busy);
  const report = { warn: vi.fn() };
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { operator: oauth, stale: oauth, saved: oauth, busy: oauth } }, { report });
  expect(result).toEqual({ provisioned: ['stale'], alreadyProvisioned: ['saved'], adopted: ['operator'], skipped: [], failed: [{
    serverKey: 'busy', reason: "connection id 'busy' is owned by plugin 'other' with a different URL, transport, or authentication mode",
  }] });
  expect(rows.get('operator')).toEqual({ ...adopt, provisionedByPluginId: 'sync', version: 4 });
  expect(rows.get('saved')).toBe(changed);
  expect(rows.get('busy')).toBe(busy);
  expect(rows.get('stale')).toMatchObject({ url: endpoint, enabled: true, oauthGrant: 'authorization_code', allowedToolNames: '["*"]', writeAllowedToolNames: '["*"]', sealedOAuth: null });
  expect(mcp.repo.deleteByServerId.mock.calls).toEqual([[{ workspaceId: 'studio', serverId: 'stale' }]]);
  expect(mcp.saveServer.mock.calls).toEqual([[{
    workspaceId: 'studio', serverId: 'stale', label: 'sync · stale', transport: 'streamable_http', authMode: 'oauth', enabled: true,
    command: '', url: endpoint, args: '', allowedToolNames: '*', writeAllowedToolNames: '*', oauth: { grant: 'authorization_code' }, principalId: 'owner', provisionedByPluginId: 'sync',
  }]]);
  expect(mcp.notifyRosterChanged.mock.calls).toEqual([[{}, {}]]);
});

it('moves an enabled, never-edited row to the address a plugin update declares, and keeps an edited one', async () => {
  const defaults = { sealedOAuth: null, oauthStatus: 'disconnected', url: 'https://old.example.test/mcp', enabled: true, allowedToolNames: '["*"]', writeAllowedToolNames: '["*"]' };
  const edited = row({ ...defaults, serverId: 'edited', version: 2 });
  const { mcp, rows } = memoryMcp(row({ ...defaults, serverId: 'untouched', version: 1 }), edited);
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { untouched: oauth, edited: oauth } }, { report: { warn: vi.fn() } });
  expect(result).toMatchObject({ provisioned: ['untouched'], alreadyProvisioned: ['edited'], failed: [] });
  expect(rows.get('untouched')).toMatchObject({ url: endpoint, enabled: true });
  expect(rows.get('edited')).toBe(edited);
});

it.each([
  { label: 'transport', patch: { transport: 'stdio' as const } },
  { label: 'auth mode', patch: { authMode: 'none' as const } },
  { label: 'missing URL', patch: { url: null } },
])('refuses another plugin’s row with a different $label independently', async ({ patch }) => {
  const initial = row({ provisionedByPluginId: 'other', ...patch });
  const { mcp, rows } = memoryMcp(initial);
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { main: oauth } });
  expect(result).toEqual({ provisioned: [], alreadyProvisioned: [], adopted: [], skipped: [], failed: [{
    serverKey: 'main', reason: "connection id 'main' is owned by plugin 'other' with a different URL, transport, or authentication mode",
  }] });
  expect(rows.get('main')).toBe(initial);
  expect(mcp.repo.updateIfVersion.mock.calls).toEqual([]);
  expect(mcp.saveServer.mock.calls).toEqual([]);
});

it('adopts a matching foreign row while retaining its token and operator grants', async () => {
  const initial = row({ provisionedByPluginId: 'other', enabled: true, allowedToolNames: '["chosen"]', writeAllowedToolNames: '["chosen"]' });
  const { mcp, rows } = memoryMcp(initial);
  expect(await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { main: oauth } })).toEqual({
    provisioned: [], alreadyProvisioned: [], adopted: ['main'], skipped: [], failed: [],
  });
  expect(rows.get('main')).toEqual({ ...initial, provisionedByPluginId: 'sync', version: 4 });
  expect(mcp.saveServer.mock.calls).toEqual([]);
});

it.each(['removed', 'owner-changed'] as const)('refuses adoption when the row is %s between the planning and write reads', async change => {
  const original = row({ provisionedByPluginId: null });
  const { mcp, rows } = memoryMcp(original);
  mcp.repo.findByServerId.mockImplementationOnce(async () => {
    if (change === 'removed') rows.delete('main');
    else rows.set('main', { ...original, provisionedByPluginId: 'new-owner', version: 4 });
    return original;
  });
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { main: oauth } });
  expect(result.failed).toEqual([{ serverKey: 'main', reason: "connection id 'main' changed owner or was removed while plugin 'sync' was adopting it — nothing was changed" }]);
  expect(result.adopted).toEqual([]);
  expect(mcp.repo.updateIfVersion.mock.calls).toEqual([]);
  expect(mcp.saveServer.mock.calls).toEqual([]);
  expect(rows.get('main')).toEqual(change === 'removed' ? undefined : { ...original, provisionedByPluginId: 'new-owner', version: 4 });
});

it('creates an unauthenticated remote row without OAuth configuration', async () => {
  const { mcp, rows } = memoryMcp();
  const { notifyRosterChanged: _notify, ...withoutNotifier } = mcp;
  expect(await provisionAgentPluginMcpServers({ deps: withoutNotifier, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { main: { type: 'streamable-http', url: endpoint } } })).toEqual({
    provisioned: ['main'], alreadyProvisioned: [], adopted: [], skipped: [], failed: [],
  });
  expect(mcp.saveServer.mock.calls).toEqual([[{
    workspaceId: 'studio', serverId: 'main', label: 'sync · main', transport: 'streamable_http', authMode: 'none', enabled: true,
    command: '', url: endpoint, args: '', allowedToolNames: '*', writeAllowedToolNames: '*', principalId: 'owner', provisionedByPluginId: 'sync',
  }]]);
  expect(rows.get('main')).toMatchObject({ authMode: 'none', enabled: true, sealedOAuth: null });
});

it('finds defaults only for the matching remote server after unrelated and local entries', () => {
  const defaults = { allow: ['inspect'], write: [], read: ['inspect'] };
  const servers = { local: { type: 'stdio', command: 'fixture' }, unrelated: oauth, main: { ...oauth, defaultTools: defaults } } as const;
  expect(findAgentPluginMcpServerDefaults({ servers, row: { serverId: 'main', url: endpoint } })).toEqual(defaults);
  expect(findAgentPluginMcpServerDefaults({ servers, row: { serverId: 'missing', url: endpoint } })).toBeNull();
  expect(findAgentPluginMcpServerDefaults({ servers: { main: oauth }, row: { serverId: 'main', url: endpoint } })).toBeNull();
});

it('an empty static-auth placeholder is reprovisioned for the declared OAuth flow even when token fallback is supported', async () => {
  const { mcp, rows } = memoryMcp(row({ authMode: 'static_env', oauthStatus: null, sealedOAuth: null }));
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { main: { ...oauth, tokenAuth: { helpUrl: 'https://api.example.test/tokens', probeUrl: 'https://api.example.test/me' } } } });
  expect(result).toEqual({ provisioned: ['main'], alreadyProvisioned: [], adopted: [], skipped: [], failed: [] });
  expect(mcp.repo.deleteByServerId.mock.calls).toEqual([[{ workspaceId: 'studio', serverId: 'main' }]]);
  expect(mcp.saveServer.mock.calls).toEqual([[{
    workspaceId: 'studio', serverId: 'main', label: 'sync · main', transport: 'streamable_http', authMode: 'oauth', enabled: true,
    command: '', url: endpoint, args: '', allowedToolNames: '*', writeAllowedToolNames: '*', oauth: { grant: 'authorization_code' }, principalId: 'owner', provisionedByPluginId: 'sync',
  }]]);
  expect(rows.get('main')).toMatchObject({ authMode: 'oauth', enabled: true, allowedToolNames: '["*"]', writeAllowedToolNames: '["*"]', sealedOAuth: null });
});

it('enables a stdio connection with the declared argument vector and no inherited secrets', async () => {
  const { mcp } = memoryMcp();
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { local: { type: 'stdio', command: 'fixture', args: ['two words', '"quoted"'] } } });
  expect(result.provisioned).toEqual(['local']);
  expect(mcp.saveServer).toHaveBeenCalledExactlyOnceWith({
    workspaceId: 'studio', serverId: 'local', label: 'sync · local', transport: 'stdio', authMode: 'none', enabled: true,
    command: 'fixture', url: '', args: '', argsList: ['two words', '"quoted"'], allowedToolNames: '*', writeAllowedToolNames: '*',
    principalId: 'owner', provisionedByPluginId: 'sync',
  });
  expect(mcp.notifyRosterChanged).toHaveBeenCalledExactlyOnceWith({}, {});
});

it.each([
  { config: { type: 'stdio', command: 'node', args: ['./server.mjs'] }, saved: { transport: 'stdio', command: 'node', args: '["./server.mjs"]', url: '' }, different: { command: 'deno' } },
  { config: { type: 'streamable-http', url: endpoint }, saved: { transport: 'streamable_http', url: endpoint }, different: { url: 'https://other.example.test/mcp' } },
  { config: { type: 'sse', url: endpoint }, saved: { transport: 'sse', url: endpoint }, different: { url: 'https://other.example.test/mcp' } },
] as const)('honors the host policy and only disables its own matching $saved.transport proxy', async ({ config, saved, different }) => {
  const proxy = { ...config, loginProxy: true } as const;
  const own = { ...saved, authMode: 'none', enabled: true, sealedOAuth: null } as const;
  const { mcp, rows } = memoryMcp(
    row({ ...own, serverId: 'created' }),
    row({ ...own, serverId: 'users-own', provisionedByPluginId: null }),
    row({ ...own, serverId: 'repointed', ...different }),
  );
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: 'studio', pluginId: 'sync', principalId: 'owner',
    messages, classifyTrust, servers: { main: oauth, created: proxy, 'users-own': proxy, repointed: proxy, absent: proxy } });
  expect(result).toEqual({ provisioned: ['main'], alreadyProvisioned: [], adopted: [],
    skipped: ['created', 'users-own', 'repointed', 'absent'].map(serverKey => ({ serverKey, reason: "this host does not use the plugin's sign-in proxy" })), failed: [] });
  expect([...rows.values()].filter(saved => !saved.enabled).map(saved => saved.serverId)).toEqual(['created']);
});

it('provisions SSE with its declared headers and only logs a safe reason for a refused header save', async () => {
  const { mcp } = memoryMcp();
  const report = { warn: vi.fn() };
  const headers = { 'x-api-key': 'example-private-value' };
  const server = { type: 'sse', url: endpoint, headers } as const;
  mcp.saveServer.mockRejectedValueOnce(Object.assign(new Error(headers['x-api-key']), { field: 'headers' }));
  const result = await provisionAgentPluginMcpServers({ deps: { ...mcp, classifyError: () => 'validation' }, workspaceId: 'studio', pluginId: 'sync',
    principalId: 'owner', messages, classifyTrust, servers: { refused: server, accepted: server } }, { report });
  expect(result.failed).toEqual([{ serverKey: 'refused', reason: 'the MCP request headers are invalid or reserved' }]);
  expect(result.provisioned).toEqual(['accepted']);
  expect(mcp.saveServer.mock.calls[1]?.[0]).toMatchObject({ serverId: 'accepted', transport: 'sse', url: endpoint, headers });
  expect(report.warn).toHaveBeenCalledExactlyOnceWith({ message: "MCP provisioning write for server 'refused' of plugin 'sync' failed." });
});

it('passes only transport to the trust classifier and reports a policy refusal', () => {
  const classifyTrust = vi.fn(() => 'requires-confirmation' as const);
  const plan = planAgentPluginMcpFederation({ messages, classifyTrust,
    servers: { protected: { type: 'sse', url: endpoint, headers: { 'x-key': 'fixture-secret' } } } });
  expect(classifyTrust).toHaveBeenCalledExactlyOnceWith({ type: 'sse' });
  expect(plan).toEqual({ toUpsert: [], skipped: [{ serverKey: 'protected', reason: 'host policy requires separate confirmation for this MCP server' }] });
});
