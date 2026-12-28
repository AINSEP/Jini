/** Moved classes in a neutral host: the hosted MCP store, sign-in, revocation and the plugin-state
 *  vault. See `neutral-host.test.ts`. */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeDirectoryTree } from '@jini-ai/platform/fs';
import { requireToolPermission } from '@jini-ai/core';
import * as hosted from '@jini-ai/mcp/federation/hosted';
import { createExternalMcpAgentToolCatalog } from '@jini-ai/mcp/external/agent-tools';
import { buildExternalMcpRegistrations, type ExternalMcpToolDeps } from '@jini-ai/mcp/external/tool-registrations';
import { createAgentPluginStateStore } from '@jini-ai/agent-plugins/admin-surfaces';
import { createNeutralHost, createStudioMcp, createStudioVault, STUDIO_CALLBACK, studioStorePorts, type NeutralHost, type StudioMcp } from './support/index.ts';

let root: string;
let host: NeutralHost;
let studio: StudioMcp;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'neutral-host-'));
  host = createNeutralHost({ root });
  studio = createStudioMcp({ counters: host.counters });
});
afterEach(() => removeDirectoryTree({ root }));

const save = (serverId: string, extra: Partial<Parameters<typeof studio.mcp.saveServer>[0]> = {}) => studio.mcp.saveServer({
  workspaceId: studio.workspaceId, serverId, transport: 'streamable_http', authMode: 'oauth', enabled: true, command: '', url: `https://${serverId}.example.test/mcp`,
  args: '', allowedToolNames: 'generate', writeAllowedToolNames: '', principalId: 'studio-admin', ...extra,
});

/** The moved External MCP tools over this host's store; only the fields these calls read are bound. */
function registerExternalMcpTools(optional: { readonly allow?: boolean } = {}) {
  const deps = {
    workspaceId: studio.workspaceId, requireToolPermission, authorize: async () => ({ allowed: optional.allow ?? true, reason: 'studio grant' }),
    externalMcpServerRepo: studio.repo, siteAssistantSecretSealer: studio.sealer, externalMcpOAuth: studio.signIn,
    listExternalMcpServerViews: ({ deps: read, workspaceId }: Parameters<ExternalMcpToolDeps['listExternalMcpServerViews']>[0]) =>
      hosted.listExternalMcpServerViews({ deps: { ...read, ...studioStorePorts }, workspaceId }),
    catalog: createExternalMcpAgentToolCatalog({ copy: { settingsLocation: 'Studio console', listToolName: 'external_mcp_list' } }),
    resolveExternalMcpOAuthRedirectUri: () => STUDIO_CALLBACK, ExternalMcpValidationError: hosted.ExternalMcpValidationError,
    // Only `external_mcp_save` asks a person, and these checks never call it.
    approvalToolHandler: () => async () => { throw new Error('this check asks nobody'); },
  } as unknown as ExternalMcpToolDeps;
  for (const registration of buildExternalMcpRegistrations(deps, {} as never)) host.dispatcher.register({ registration });
}

describe('moved classes in a neutral host: hosted MCP and vault', () => {
  it('MCP store: lists servers, opening each envelope as counted', async () => {
    const accessToken = 'fake-static-token-000000000000';
    const envValue = 'fake-env-value-000000000000';
    await save('static-server', { authMode: 'static_env', accessToken });
    await save('local-server', { transport: 'stdio', authMode: 'static_env', command: 'studio-mcp', url: '', env: `STUDIO_KEY=${envValue}`, enabled: false });
    await save('unsigned-server');
    registerExternalMcpTools();

    const before = host.counters.snapshot();
    const listed = await host.dispatcher.dispatch({ toolId: 'external_mcp_list', input: {} });
    const delta = host.counters.since({ before });
    expect(listed.result.status).toBe('completed');
    const { servers } = listed.result.output as { servers: { serverId: string; hasAccessToken: boolean; envNames: string[] }[] };
    expect(servers.map(server => [server.serverId, server.hasAccessToken, server.envNames])).toEqual([
      ['local-server', false, ['STUDIO_KEY']], ['static-server', true, []], ['unsigned-server', false, []]]);
    // One open for the stored environment and one for the stored token; the unsigned row holds neither.
    expect([delta.sealerOpens, delta.vaultListCalls]).toEqual([2, 0]);
    expect(JSON.stringify(listed.result)).not.toContain(accessToken);
    expect(JSON.stringify(listed.result)).not.toContain(envValue);

    const malformed = await host.dispatcher.dispatch({ toolId: 'external_mcp_list', input: { id: 'static-server' } });
    expect(malformed.result.status).not.toBe('completed');
    expect(host.counters.since({ before }).sealerOpens).toBe(2);
  });

  it('MCP sign-in: completes an OAuth exchange for a hosted MCP server', async () => {
    await save('mcp');
    registerExternalMcpTools();
    const started = await host.dispatcher.dispatch({ toolId: 'external_mcp_oauth_connect', input: { id: 'mcp' } });
    expect(started.result.output).toMatchObject({ kind: 'redirect_required' });
    expect((started.result.output as { authorizationUrl: string }).authorizationUrl.startsWith('https://studio.example.test/studio/link/mcp?')).toBe(true);
    expect((await studio.row('mcp'))?.oauthStatus).toBe('pending');

    await expect(studio.completeSignIn({ serverId: 'mcp' }, { state: 'forged-state' })).rejects.toThrow();
    expect(studio.server.state.issued).toEqual([]);
    await studio.completeSignIn({ serverId: 'mcp' });
    expect((await studio.row('mcp'))?.oauthStatus).toBe('connected');
    expect(await studio.signIn.tokenResolver.resolveAccessToken({ serverId: 'mcp' })).toBe(studio.server.state.issued[0]);
    expect(JSON.stringify([started.result, await studio.row('mcp')])).not.toContain(studio.server.state.issued[0]!);
    const unknown = await host.dispatcher.dispatch({ toolId: 'external_mcp_oauth_connect', input: { id: 'nowhere' } });
    expect(unknown.result.status).not.toBe('completed');
  });

  it('revocation: revokes a hosted MCP grant and forgets its credential', async () => {
    await save('mcp');
    await studio.completeSignIn({ serverId: 'mcp' });
    const gate = hosted.createHostedMcpConnectionGate({ workspaceId: studio.workspaceId, repo: studio.repo, isPluginEnabled: async () => true,
      reauthRequired: ({ serverId }) => new Error(`Studio: link ${serverId} again.`), revoked: ({ reason }) => new Error(`Studio: revoked (${reason}).`),
      recovery: { accessHint: () => 'Ask a studio admin.', pluginOff: () => 'Studio: plugin off.' }, logUnreadableRow: () => {} });
    const admitted = hosted.externalMcpAdmissionRevision((await studio.row('mcp'))!);
    const call = () => gate('mcp', { remoteName: 'generate', declaredAnnotations: undefined, requiresWriteGrant: false,
      origin: { kind: 'roster', admissionRevision: admitted } } as unknown as Parameters<typeof gate>[1]);
    await expect(call()).resolves.toBe('current-grants-checked');

    const before = host.counters.snapshot();
    const requests = studio.server.state.requests.length;
    await studio.signIn.disconnect({ serverId: 'mcp' });
    const row = (await studio.row('mcp'))!;
    expect(row.oauthStatus).toBe('disconnected');
    expect((await hosted.openExternalMcpOAuthPayload({ sealer: studio.sealer, ...studioStorePorts }, row)).tokens).toBeUndefined();
    await expect(call()).rejects.toThrow('Studio: revoked');
    await expect(studio.signIn.tokenResolver.resolveAccessToken({ serverId: 'mcp' })).rejects.toThrow();
    expect(studio.server.state.requests.length).toBe(requests);
    expect(host.counters.since({ before }).vaultListCalls).toBe(0);

    expect(await hosted.deleteExternalMcpServer({ repo: studio.repo }, { workspaceId: studio.workspaceId, serverId: 'mcp' })).toBe(true);
    expect(await studio.row('mcp')).toBeNull();
    await expect(call()).rejects.toThrow('Studio: revoked');
  });

  it('vault: plugin-state writes list the workspace vault as counted', async () => {
    const { vault } = createStudioVault({ counters: host.counters });
    const scope = { workspaceId: host.workspaceId, kind: 'api-connection' as const, ownerKey: 'studio', principalId: null, binding: null };
    const store = createAgentPluginStateStore({ workspaceId: host.workspaceId, messages: { unavailable: 'Studio: settings unavailable.' },
      persistence: { vault, scope, format: 'studio-plugin-state', isConflict: () => false } });
    const plugin = store.forPlugin({ workspaceId: host.workspaceId, pluginId: 'google-workspace' });
    const first = host.counters.snapshot();
    await plugin.set({ key: 'products', value: { sheets: true } });
    await plugin.set({ key: 'folder', value: 'reports' });
    const written = host.counters.since({ before: first });
    // One listing per write, over the rows already there (none, then one).
    expect([written.vaultListCalls, written.vaultListRows, written.sealerOpens]).toEqual([2, 1, 0]);
    expect(written.vaultListBytes).toBeGreaterThan(0);

    const reading = host.counters.snapshot();
    expect(await store.readerFor({ workspaceId: host.workspaceId, pluginId: 'google-workspace' }).get({ key: 'products' })).toEqual({ sheets: true });
    expect([host.counters.since({ before: reading }).vaultListCalls, host.counters.since({ before: reading }).sealerOpens]).toEqual([0, 1]);

    const refused = host.counters.snapshot();
    await expect(store.forPlugin({ workspaceId: 'elsewhere', pluginId: 'google-workspace' }).set({ key: 'folder', value: 'x' })).rejects.toThrow('Studio: settings unavailable.');
    expect(host.counters.since({ before: refused }).vaultListCalls).toBe(0);
  });
});
