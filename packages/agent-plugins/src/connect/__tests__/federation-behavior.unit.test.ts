import { expect, it, vi } from 'vitest';
import { findAgentPluginMcpServerDefaults, planAgentPluginMcpFederation, provisionAgentPluginMcpServers } from '../federate-mcp.js';
import { endpoint, memoryMcp, row, sealed } from './mcp-fixture.js';

const oauth = { type: 'streamable-http', authMode: 'oauth', url: endpoint } as const;
const messages = { sseTransportUnsupported: () => 'Use streamable HTTP.', headersUnsupported: () => 'Headers cannot be stored.' };
const classifyTrust = () => 'auto-admit' as const;

it('plans only admitted remote declarations whose transport, headers and id can be represented', () => {
  const manual = { ...oauth, url: 'https://manual.example.test' };
  const plan = planAgentPluginMcpFederation({ messages, classifyTrust: config => config === manual ? 'requires-confirmation' : 'auto-admit',
    servers: { 'Main OAuth': oauth, 'Plain Remote': { type: 'streamable-http', url: endpoint },
      local: { type: 'stdio', command: 'fixture' }, manual,
      events: { type: 'sse', url: endpoint }, headers: { ...oauth, headers: { 'x-project': 'studio' } }, '???': oauth,
    },
  });
  expect(plan.toUpsert).toEqual([
    { connectionId: 'main-oauth', serverKey: 'Main OAuth', url: endpoint, authMode: 'oauth', acceptsAccessToken: false },
    { connectionId: 'plain-remote', serverKey: 'Plain Remote', url: endpoint, authMode: 'none', acceptsAccessToken: false },
  ]);
  expect(plan.skipped).toEqual([
    { serverKey: 'local', reason: "declares a 'stdio' local process — requires explicit operator confirmation, never auto-wired from a plugin" },
    { serverKey: 'manual', reason: "this server's trust classification is not 'auto-admit' — refusing to wire it until this file is re-verified against classifyAgentPluginMcpServerTrust's current rule" },
    { serverKey: 'events', reason: 'Use streamable HTTP.' },
    { serverKey: 'headers', reason: 'Headers cannot be stored.' },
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
    serverKey: 'busy', reason: "connection id 'busy' is owned by plugin 'other' at a different endpoint (url='https://owned.example.test/mcp', transport='streamable_http', authMode='oauth') — refusing to rebind it to plugin 'sync' (declared url='https://api.example.test/mcp', transport='streamable_http', authMode='oauth')",
  }] });
  expect(rows.get('operator')).toEqual({ ...adopt, provisionedByPluginId: 'sync', version: 4 });
  expect(rows.get('saved')).toBe(changed);
  expect(rows.get('busy')).toBe(busy);
  expect(rows.get('stale')).toMatchObject({ url: endpoint, enabled: false, oauthGrant: 'authorization_code', allowedToolNames: '[]', writeAllowedToolNames: '[]', sealedOAuth: null });
  expect(mcp.repo.deleteByServerId.mock.calls).toEqual([[{ workspaceId: 'studio', serverId: 'stale' }]]);
  expect(mcp.saveServer.mock.calls).toEqual([[{
    workspaceId: 'studio', serverId: 'stale', label: 'sync · stale', transport: 'streamable_http', authMode: 'oauth', enabled: false,
    command: '', url: endpoint, args: '', allowedToolNames: '', writeAllowedToolNames: '', oauth: { grant: 'authorization_code' }, principalId: 'owner', provisionedByPluginId: 'sync',
  }]]);
  expect(mcp.notifyRosterChanged.mock.calls).toEqual([[{}, {}]]);
});


it("finds defaults only for a normalized id at the exact declared endpoint", () => {
  const defaults = { allow: ["read"], write: [] };
  const servers = { local: { type: "stdio" as const, command: "fixture" }, main: { ...oauth, defaultTools: defaults } };
  expect(findAgentPluginMcpServerDefaults({ servers, row: { serverId: "main", url: endpoint } })).toEqual({ allow: ["read"], write: [] });
  expect(findAgentPluginMcpServerDefaults({ servers, row: { serverId: "main", url: endpoint + "/different" } })).toBeNull();
  expect(findAgentPluginMcpServerDefaults({ servers: { main: oauth }, row: { serverId: "main", url: endpoint } })).toBeNull();
  expect(findAgentPluginMcpServerDefaults({ servers, row: { serverId: "absent", url: endpoint } })).toBeNull();
});

it.each([
  { label: "transport", existing: row({ provisionedByPluginId: "other", transport: "stdio" }) },
  { label: "authentication", existing: row({ provisionedByPluginId: "other", authMode: "none" }) },
  { label: "missing endpoint", existing: row({ provisionedByPluginId: "other", url: null }) },
])("does not adopt another plugin's $label collision", async ({ existing }) => {
  const { mcp, rows } = memoryMcp(existing);
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: "studio", pluginId: "sync", principalId: "owner", servers: { main: oauth }, messages, classifyTrust });
  expect(result.failed).toEqual([{ serverKey: "main", reason: `connection id 'main' is owned by plugin 'other' at a different endpoint (url='${existing.url ?? ""}', transport='${existing.transport}', authMode='${existing.authMode}') — refusing to rebind it to plugin 'sync' (declared url='https://api.example.test/mcp', transport='streamable_http', authMode='oauth')` }]);
  expect(rows.get("main")).toBe(existing);
  expect(mcp.repo.updateIfVersion).not.toHaveBeenCalled();
  expect(mcp.saveServer).not.toHaveBeenCalled();
});

it("reports a lost adoption when the owner changes between its discovery and conditional write", async () => {
  const existing = row({ provisionedByPluginId: null });
  const { mcp, rows } = memoryMcp(existing);
  mcp.repo.findByServerId.mockResolvedValueOnce(existing).mockImplementationOnce(async () => {
    const changed = { ...existing, provisionedByPluginId: "new-owner", version: 4 };
    rows.set("main", changed);
    return changed;
  });
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: "studio", pluginId: "sync", principalId: "owner", servers: { main: oauth }, messages, classifyTrust });
  expect(result.failed).toEqual([{ serverKey: "main", reason: "connection id 'main' changed owner or was removed while plugin 'sync' was adopting it — nothing was changed" }]);
  expect(rows.get("main")?.provisionedByPluginId).toBe("new-owner");
  expect(mcp.repo.updateIfVersion).not.toHaveBeenCalled();
});


it("provisions an unauthenticated remote without OAuth fields and notifies the live roster", async () => {
  const { mcp, rows } = memoryMcp();
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: "studio", pluginId: "sync", principalId: "owner",
    servers: { main: { type: "streamable-http", url: endpoint } }, messages, classifyTrust });
  expect(result).toEqual({ provisioned: ["main"], alreadyProvisioned: [], adopted: [], skipped: [], failed: [] });
  expect(mcp.saveServer.mock.calls).toEqual([[{ workspaceId: "studio", serverId: "main", label: "sync · main", transport: "streamable_http", authMode: "none", enabled: false,
    command: "", url: endpoint, args: "", allowedToolNames: "", writeAllowedToolNames: "", principalId: "owner", provisionedByPluginId: "sync" }]]);
  expect(rows.get("main")).toMatchObject({ authMode: "none", sealedOAuth: null });
  expect(mcp.notifyRosterChanged).toHaveBeenCalledExactlyOnceWith({}, {});
});

it.each([false, true])("replaces unused mismatched authentication instead of preserving an unsigned stale row (token support %s)", async tokenSupport => {
  const { mcp, rows } = memoryMcp(row({ authMode: "none", sealedOAuth: null, oauthStatus: "disconnected" }));
  const config = { ...oauth, ...(tokenSupport ? { tokenAuth: { helpUrl: "https://api.example.test/help", probeUrl: "https://api.example.test/me" } } : {}) };
  const result = await provisionAgentPluginMcpServers({ deps: mcp, workspaceId: "studio", pluginId: "sync", principalId: "owner", servers: { main: config }, messages, classifyTrust });
  expect(result).toEqual({ provisioned: ["main"], alreadyProvisioned: [], adopted: [], skipped: [], failed: [] });
  expect(rows.get("main")).toMatchObject({ authMode: "oauth", oauthGrant: "authorization_code", sealedOAuth: null });
  expect(mcp.repo.deleteByServerId).toHaveBeenCalledExactlyOnceWith({ workspaceId: "studio", serverId: "main" });
});
