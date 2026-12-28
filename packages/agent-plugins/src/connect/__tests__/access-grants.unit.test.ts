import { expect, it, vi } from 'vitest';
import { createApplyConnectDefaults, recordAgentPluginAccessDeclined, type ApplyConnectDefaultsDeps } from '../apply-connect-defaults.js';
import { previewAgentPluginEnableAccess, validatedAgentPluginToolGrant } from '../enable-access.js';
import { grantDeclaredToolsAtBoot, grantDeclaredToolsToSignedInRows } from '../grant-signed-in-defaults.js';
import { endpoint, memoryRepo, projections, row, sealed } from './mcp-fixture.js';

const declared = { type: 'streamable-http', url: endpoint, authMode: 'oauth', defaultTools: { allow: ['read', 'patch'], write: ['patch'] } } as const;
const messages = {
  sourceConfiguredSeparately: ({ connectionId }: { connectionId: string }) => `Source ${connectionId} is configured separately.`,
  sseTransportUnsupported: () => 'SSE is unsupported',
  headersUnsupported: () => 'Headers are unsupported',
  combinedGrantRejected: ({ detail }: { detail: string }) => `Grant refused: ${detail}`,
};
function fixture(initial = row()) {
  const { repo, rows } = memoryRepo(initial);
  const effects: string[] = [];
  const deps = {
    repo, projections, classifyError: () => 'other', workspaceId: 'studio', clock: { nowMs: () => 0 },
    resolveServers: vi.fn(async () => ({ main: declared })),
    enablePlugin: vi.fn<ApplyConnectDefaultsDeps['enablePlugin']>(async () => { effects.push('activation'); return true; }),
    applyAccess: vi.fn<ApplyConnectDefaultsDeps['applyAccess']>(async ({ serverId, workspaceId, expected, access, principalId }) => {
      expect(workspaceId).toBe('studio');
      const saved = rows.get(serverId);
      if (!saved) throw new Error('missing row');
      expect(expected).toEqual(projections.accessSnapshot({ record: saved }));
      effects.push('access');
      rows.set(serverId, { ...saved, enabled: access.enabled, allowedToolNames: JSON.stringify(access.allowedToolNames),
        writeAllowedToolNames: JSON.stringify(access.writeAllowedToolNames), writeGrantsUpdatedByPrincipalId: principalId });
    }),
    notifyRosterChanged: vi.fn(async () => { effects.push('reload'); }),
    isPluginOffByOperator: vi.fn(async () => false),
    actors: { connectDefaults: 'studio:sign-in', connectDeclined: 'studio:declined' },
    combinedGrantRejected: messages.combinedGrantRejected,
    warn: vi.fn(), approvedFailure: ({ connectionId, detail }: { connectionId: string; detail: string }) => `Could not grant ${connectionId}: ${detail}`,
  } satisfies ApplyConnectDefaultsDeps & { warn: (message: string) => void; approvedFailure(input: { connectionId: string; detail: string }): string };
  const preview = () => previewAgentPluginEnableAccess({ ...deps, pluginId: 'sync', servers: { main: declared }, classifyTrust: () => 'auto-admit', messages });
  return { deps, rows, effects, preview };
}

it('sign-in enables first, saves only the declared grants once, and reloads after the write', async () => {
  const { deps, effects } = fixture();
  const grant = createApplyConnectDefaults(deps);
  await grant('main');
  await grant('main');
  expect(effects).toEqual(['activation', 'access', 'reload']);
  expect(deps.enablePlugin.mock.calls).toEqual([[{ workspaceId: 'studio', pluginId: 'sync', actor: 'studio:sign-in' }]]);
  expect(await deps.repo.findByServerId({ workspaceId: 'studio', serverId: 'main' })).toMatchObject({
    enabled: true, allowedToolNames: '["read","patch"]', writeAllowedToolNames: '["patch"]',
    writeGrantsUpdatedByPrincipalId: 'studio:sign-in', sealedOAuth: sealed,
  });
});

it('does not grant after the activation lock detects the operator turned the plugin off', async () => {
  const { deps, effects } = fixture();
  deps.enablePlugin.mockImplementationOnce(async () => { effects.push('operator off at lock'); return false; });
  await createApplyConnectDefaults(deps)('main');
  expect(effects).toEqual(['operator off at lock']);
  expect(await deps.repo.findByServerId({ workspaceId: 'studio', serverId: 'main' })).toEqual(row());
});

it('a previewed grant survives only the expected adoption and is attributed to the approving actor', async () => {
  const { deps, rows, preview, effects } = fixture(row({ provisionedByPluginId: null, allowedToolNames: '["owned"]' }));
  const { key } = await preview();
  rows.set('main', row({ allowedToolNames: '["owned"]' }));
  await createApplyConnectDefaults(deps, { approvedEnable: { principalId: 'approver', accessKey: key } })('main');
  expect(effects).toEqual(['activation', 'access', 'reload']);
  const actual = await deps.repo.findByServerId({ workspaceId: 'studio', serverId: 'main' });
  expect(actual).toMatchObject({ allowedToolNames: '["owned","read","patch"]', writeAllowedToolNames: '["patch"]', writeGrantsUpdatedByPrincipalId: 'approver' });
});

it.each([
  { label: 'missing snapshot', accessKey: '', message: 'The approved access snapshot is missing.' },
  { label: 'unlisted source', accessKey: '[]', message: "The approved card did not grant access to 'main'." },
  { label: 'changed owner', patch: { pluginId: 'different' }, message: 'The connection owner changed after approval.' },
  { label: 'changed declaration', patch: { grant: { enabled: true, allow: ['read'], write: [] } }, message: 'The plugin declaration or access changed after approval.' },
  { label: 'changed endpoint', patch: { url: 'https://old.example.test/mcp' }, message: 'The plugin declaration or access changed after approval.' },
  { label: 'changed source revision', patch: { expected: { ...projections.accessSnapshot({ record: row() }), admissionRevision: 'old revision' } }, message: 'The plugin declaration or access changed after approval.' },
  { label: 'changed new-source lists', patch: { expected: null, current: { enabled: true, allow: [], write: [] } }, message: 'The plugin declaration or access changed after approval.' },
])('an approval with $label never enables or grants', async ({ accessKey, patch, message }) => {
  const { deps, preview, effects } = fixture();
  const { snapshots } = await preview();
  await expect(createApplyConnectDefaults(deps, { approvedEnable: {
    principalId: 'approver', accessKey: accessKey ?? JSON.stringify([{ ...snapshots[0], ...patch }]),
  } })('main')).rejects.toThrow(message);
  expect(effects).toEqual([]);
});

it('records only an eligible declined proposal without changing its tool lists or stored token', async () => {
  const initial = row({ allowedToolNames: '["kept"]', writeAllowedToolNames: '[]' });
  const { deps, preview } = fixture(initial);
  const { snapshots } = await preview();
  const entry = snapshots[0]!;
  const accessKey = JSON.stringify([
    { ...entry, connectionId: 'new', expected: null }, { ...entry, connectionId: 'nothing', grant: null },
    { ...entry, connectionId: 'edited', expected: { ...entry.expected, writeGrantsUpdatedByPrincipalId: 'owner' } }, entry,
  ]);
  await recordAgentPluginAccessDeclined({ applyAccess: deps.applyAccess, workspaceId: 'studio', accessKey, actorId: 'studio:declined' });
  expect(deps.applyAccess.mock.calls.map(([input]) => input)).toEqual([{
    workspaceId: 'studio', serverId: 'main', principalId: 'studio:declined',
    expected: entry.expected, access: { enabled: false, allowedToolNames: ['kept'], writeAllowedToolNames: [] },
  }]);
  expect(await deps.repo.findByServerId({ workspaceId: 'studio', serverId: 'main' })).toEqual({ ...initial, writeGrantsUpdatedByPrincipalId: 'studio:declined' });
});

it('enable preview refuses a repointed row and a declaration whose transport cannot be admitted', async () => {
  const { deps, preview } = fixture(row({ url: 'https://older.example.test/mcp' }));
  await expect(preview()).rejects.toThrow('Source main is configured separately.');
  await expect(previewAgentPluginEnableAccess({ ...deps, pluginId: 'sync', servers: { main: { type: 'sse', url: endpoint } },
    classifyTrust: () => 'requires-confirmation', messages })).rejects.toThrow('The plugin connection cannot be enabled here: main: host policy requires separate confirmation for this MCP server');
});

it('boot replays only historically ungranted signed-in rows of active plugins and logs actual changes', async () => {
  const { deps, rows } = fixture();
  rows.set('edited', row({ serverId: 'edited', writeGrantsUpdatedByPrincipalId: 'operator' }));
  rows.set('pending', row({ serverId: 'pending', oauthStatus: 'pending', sealedOAuth: null }));
  rows.set('off', row({ serverId: 'off', provisionedByPluginId: 'off' }));
  const warn = vi.fn(), info = vi.fn();
  await grantDeclaredToolsAtBoot({ deps: { ...deps,
    listPlugins: async () => [{ pluginId: 'sync', servers: { main: declared, edited: declared, pending: declared } }, { pluginId: 'off', servers: { off: declared } }],
    readActivations: async () => ({ plugins: { off: { enabled: false } } }),
  }, log: { warn, info } });
  expect(info.mock.calls).toEqual([["[agent-plugins] 'sync': turned on its signed-in connection(s) main with the tools the plugin declares."]]);
  expect(warn.mock.calls).toEqual([]);
  expect([...rows].map(([id, saved]) => [id, saved.enabled])).toEqual([['main', true], ['edited', false], ['pending', false], ['off', false]]);
});

it('an explicit enable cannot hide a grant failure after approval', async () => {
  const { deps, preview } = fixture();
  const { key } = await preview();
  const onConnected = vi.fn(async () => { throw new Error('store read-only'); });
  await expect(grantDeclaredToolsToSignedInRows({ deps: { ...deps, onConnected }, pluginId: 'sync', servers: { main: declared } },
    { approvedEnable: { principalId: 'approver', accessKey: key } })).rejects.toThrow('Could not grant main: store read-only');
  expect(onConnected.mock.calls).toEqual([['main']]);
  expect(deps.warn.mock.calls).toEqual([]);
});

it('a declaration with no default allow list plans no grant and never reaches the store validator', () => {
  const validateToolNames = vi.fn(projections.validateToolNames);
  const classifyError = vi.fn(() => 'validation' as const);
  const grant = validatedAgentPluginToolGrant({ current: { enabled: false, allow: [], write: [] }, declared: { write: [] },
    ports: { projections: { ...projections, validateToolNames }, classifyError }, messages });
  expect(grant).toBeNull();
  expect(validateToolNames.mock.calls).toEqual([]);
  expect(classifyError.mock.calls).toEqual([]);
});

it('a store failure that is not a validation refusal propagates as-is, not as repair copy', () => {
  const outage = new Error('store offline');
  const classifyError = vi.fn(() => 'other' as const);
  const call = () => validatedAgentPluginToolGrant({ current: { enabled: false, allow: [], write: [] }, declared: { allow: ['read'], write: [] },
    ports: { projections: { ...projections, validateToolNames: () => { throw outage; } }, classifyError }, messages });
  expect(call).toThrow(outage);
  expect(classifyError.mock.calls).toEqual([[{ error: outage }]]);
});

const { defaultTools: _declaredDefaults, ...declaredWithoutDefaults } = declared;
it.each([
  { label: 'no stored row for the connection', serverId: 'missing', resolves: false },
  { label: 'a row no plugin provisioned', initial: row({ provisionedByPluginId: null }), resolves: false },
  { label: 'a declaration with no default tools', servers: { main: declaredWithoutDefaults }, resolves: true },
  { label: 'a declaration at another endpoint', servers: { main: { ...declared, url: 'https://other.example.test/mcp' } }, resolves: true },
  { label: 'grants already matching the empty declaration', initial: row({ enabled: true }), servers: { main: { ...declared, defaultTools: { allow: [], write: [] } } }, resolves: true },
])('a sign-in with $label writes nothing and never enables the plugin', async ({ serverId = 'main', initial, servers, resolves }) => {
  const { deps, effects } = fixture(initial);
  if (servers) deps.resolveServers.mockImplementation(async () => servers as unknown as { main: typeof declared });
  await createApplyConnectDefaults(deps)(serverId);
  expect(effects).toEqual([]);
  expect(deps.enablePlugin.mock.calls).toEqual([]);
  expect(deps.resolveServers.mock.calls).toEqual(resolves ? [[{ workspaceId: 'studio', pluginId: 'sync' }]] : []);
  expect(deps.isPluginOffByOperator.mock.calls).toEqual([]);
});

it('a sign-in for a plugin the operator turned off completes without enabling or granting', async () => {
  const { deps, effects } = fixture();
  deps.isPluginOffByOperator.mockImplementation(async () => true);
  await createApplyConnectDefaults(deps)('main');
  expect(deps.isPluginOffByOperator.mock.calls).toEqual([['sync']]);
  expect(effects).toEqual([]);
  expect(await deps.repo.findByServerId({ workspaceId: 'studio', serverId: 'main' })).toEqual(row());
});

it('automatic healing skips declined, missing and foreign rows and honors explicit skip keys', async () => {
  const { deps, rows } = fixture(row({ writeGrantsUpdatedByPrincipalId: 'studio:declined' }));
  rows.set('foreign', row({ serverId: 'foreign', provisionedByPluginId: 'other' }));
  rows.set('skipped', row({ serverId: 'skipped' }));
  const onConnected = vi.fn(async () => {});
  expect(await grantDeclaredToolsToSignedInRows({ deps: { ...deps, onConnected }, pluginId: 'sync', servers: {
    main: declared, missing: declared, foreign: declared, skipped: declared,
    local: { type: 'stdio', command: 'fixture' }, '???': declared,
  } }, { skipServerKeys: ['skipped'] })).toEqual([]);
  expect(onConnected.mock.calls).toEqual([]);
  expect(deps.repo.findByServerId.mock.calls).toEqual(['main', 'missing', 'foreign'].map(serverId => [{ workspaceId: 'studio', serverId }]));
  expect(deps.applyAccess.mock.calls).toEqual([]);
});

it('reports only durable changes after an injected grant, including write-only changes', async () => {
  const { deps, rows } = fixture();
  for (const serverId of ['unchanged', 'removed', 'allow', 'write']) rows.set(serverId, row({ serverId }));
  const onConnected = vi.fn(async (serverId: string) => {
    const current = rows.get(serverId);
    if (!current) throw new Error('fixture row missing');
    if (serverId === 'removed') rows.delete(serverId);
    if (serverId === 'main') rows.set(serverId, { ...current, enabled: true });
    if (serverId === 'allow') rows.set(serverId, { ...current, allowedToolNames: '["read"]' });
    if (serverId === 'write') rows.set(serverId, { ...current, writeAllowedToolNames: '["patch"]' });
  });
  expect(await grantDeclaredToolsToSignedInRows({ deps: { ...deps, onConnected }, pluginId: 'sync', servers: {
    unchanged: declared, removed: declared, main: declared, allow: declared, write: declared,
  } })).toEqual(['main', 'allow', 'write']);
  expect(onConnected.mock.calls).toEqual([['unchanged'], ['removed'], ['main'], ['allow'], ['write']]);
  expect(rows.get('main')?.enabled).toBe(true);
  expect(rows.get('allow')?.allowedToolNames).toBe('["read"]');
  expect(rows.get('write')?.writeAllowedToolNames).toBe('["patch"]');
});

it('an explicit approved enable can grant before sign-in despite an earlier decline marker', async () => {
  const { deps, preview } = fixture(row({ oauthStatus: 'disconnected', sealedOAuth: null, writeGrantsUpdatedByPrincipalId: 'studio:declined' }));
  const { key } = await preview();
  expect(await grantDeclaredToolsToSignedInRows({ deps, pluginId: 'sync', servers: { main: declared } }, {
    approvedEnable: { principalId: 'approving-owner', accessKey: key },
  })).toEqual(['main']);
  expect(await deps.repo.findByServerId({ workspaceId: 'studio', serverId: 'main' })).toMatchObject({
    enabled: true, allowedToolNames: '["read","patch"]', writeAllowedToolNames: '["patch"]',
    sealedOAuth: null, writeGrantsUpdatedByPrincipalId: 'approving-owner',
  });
});

it('boot forwards advisory grant failures to its log and continues with later connections', async () => {
  const { deps, rows } = fixture();
  rows.set('later', row({ serverId: 'later' }));
  const onConnected = vi.fn(async (serverId: string) => {
    if (serverId === 'main') throw new Error('storage offline');
    rows.set(serverId, row({ serverId, enabled: true }));
  });
  const log = { warn: vi.fn(), info: vi.fn() };
  await grantDeclaredToolsAtBoot({ deps: { ...deps, onConnected,
    listPlugins: async () => [{ pluginId: 'sync', servers: { main: declared, later: declared } }],
    readActivations: async () => ({ plugins: {} }),
  }, log });
  expect(onConnected.mock.calls).toEqual([['main'], ['later']]);
  expect(log.warn.mock.calls).toEqual([["[agent-plugins] 'sync': could not turn on the 'main' connection with the tools the plugin declares — Error"]]);
  expect(log.info.mock.calls).toEqual([["[agent-plugins] 'sync': turned on its signed-in connection(s) later with the tools the plugin declares."]]);
  expect(deps.warn.mock.calls).toEqual([]);
  expect(rows.get('later')?.enabled).toBe(true);
});

it('approved grant failures preserve a non-Error cause as bounded caller guidance', async () => {
  const { deps } = fixture();
  await expect(grantDeclaredToolsToSignedInRows({ deps: { ...deps, onConnected: async () => { throw 'storage unavailable'; } },
    pluginId: 'sync', servers: { main: declared } }, { approvedEnable: { principalId: 'owner', accessKey: 'reviewed' } }))
    .rejects.toThrow('Could not grant main: storage unavailable');
  expect(deps.warn.mock.calls).toEqual([]);
  expect(deps.applyAccess.mock.calls).toEqual([]);
});
