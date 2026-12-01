import { expect, it, vi } from 'vitest';
import { createApplyConnectDefaults, recordAgentPluginAccessDeclined, type ApplyConnectDefaultsDeps } from '../apply-connect-defaults.js';
import { previewAgentPluginEnableAccess, validatedAgentPluginToolGrant } from '../enable-access.js';
import { grantDeclaredToolsAtBoot, grantDeclaredToolsToSignedInRows } from '../grant-signed-in-defaults.js';
import { endpoint, memoryRepo, projections, row, sealed } from './mcp-fixture.js';

const declared = { type: 'streamable-http', url: endpoint, authMode: 'oauth', defaultTools: { allow: ['read', 'patch'], write: ['patch'] } } as const;
const { defaultTools: _declaredDefaults, ...declaredWithoutDefaults } = declared;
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
    resolveServers: vi.fn<ApplyConnectDefaultsDeps['resolveServers']>(async () => ({ main: declared })),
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
    classifyTrust: () => 'auto-admit', messages })).rejects.toThrow('The plugin connection cannot be enabled here: main: SSE is unsupported');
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

it.each(['removed row', 'removed owner', 'removed defaults', 'changed endpoint', 'already changed grants'])(
  'an approved enable refuses %s instead of silently dropping the displayed grant', async change => {
    const { deps, rows, preview, effects } = fixture();
    const { key } = await preview();
    if (change === 'removed row') rows.delete('main');
    if (change === 'removed owner') rows.set('main', row({ provisionedByPluginId: null }));
    if (change === 'removed defaults') deps.resolveServers.mockResolvedValue({ main: declaredWithoutDefaults });
    if (change === 'changed endpoint') deps.resolveServers.mockResolvedValue({ main: { ...declared, url: 'https://changed.example/mcp' } });
    if (change === 'already changed grants') rows.set('main', row({ enabled: true, allowedToolNames: '["read","patch"]', writeAllowedToolNames: '["patch"]' }));
    await expect(createApplyConnectDefaults(deps, { approvedEnable: { principalId: 'approver', accessKey: key } })('main'))
      .rejects.toThrow("The approved tool access for 'main' is no longer available. Review and approve the plugin again.");
    expect(effects).toEqual([]);
  },
);

it.each(['removed row', 'changed owner', 'removed declaration'])(
  'the approved grant sweep refuses a %s instead of reporting success', async change => {
    const { deps, rows, preview, effects } = fixture();
    const { key } = await preview();
    if (change === 'removed row') rows.delete('main');
    if (change === 'changed owner') rows.set('main', row({ provisionedByPluginId: 'other' }));
    const servers = change === 'removed declaration' ? {} : { main: declared };
    await expect(grantDeclaredToolsToSignedInRows({ deps, pluginId: 'sync', servers },
      { approvedEnable: { principalId: 'approver', accessKey: key } }))
      .rejects.toThrow("The approved tool access for 'main' is no longer available. Review and approve the plugin again.");
    expect(effects).toEqual([]);
    expect(deps.warn.mock.calls).toEqual([]);
  },
);

it('an operator turning the plugin off after approval is a refusal rather than a successful grant', async () => {
  const { deps, preview, effects } = fixture();
  const { key } = await preview();
  deps.isPluginOffByOperator.mockResolvedValue(true);
  await expect(createApplyConnectDefaults(deps, { approvedEnable: { principalId: 'approver', accessKey: key } })('main'))
    .rejects.toThrow("The approved tool access for 'main' is no longer available. Review and approve the plugin again.");
  expect(effects).toEqual([]);
});

it('a removed second declaration is refused before granting the first displayed source', async () => {
  const { deps, rows, effects } = fixture();
  rows.set('second', row({ serverId: 'second' }));
  const { key } = await previewAgentPluginEnableAccess({ ...deps, pluginId: 'sync', servers: { main: declared, second: declared },
    classifyTrust: () => 'auto-admit', messages });
  await expect(grantDeclaredToolsToSignedInRows({ deps, pluginId: 'sync', servers: { main: declared } },
    { approvedEnable: { principalId: 'approver', accessKey: key } }))
    .rejects.toThrow("The approved tool access for 'second' is no longer available. Review and approve the plugin again.");
  expect(effects).toEqual([]);
  expect(rows.get('main')).toEqual(row());
  expect(rows.get('second')).toEqual(row({ serverId: 'second' }));
});

it('an operator-off detected under the activation lock refuses the approved grant without writing access', async () => {
  const { deps, preview, effects } = fixture();
  const { key } = await preview();
  deps.enablePlugin.mockResolvedValue(false);
  await expect(createApplyConnectDefaults(deps, { approvedEnable: { principalId: 'approver', accessKey: key } })('main'))
    .rejects.toThrow("The approved tool access for 'main' is no longer available. Review and approve the plugin again.");
  expect(deps.enablePlugin.mock.calls).toEqual([[{ workspaceId: 'studio', pluginId: 'sync', actor: 'studio:sign-in' }]]);
  expect(effects).toEqual([]);
  expect(await deps.repo.findByServerId({ workspaceId: 'studio', serverId: 'main' })).toEqual(row());
});

it('a card with no proposed grant may still complete without a redundant access write', async () => {
  const initial = row({ enabled: true, allowedToolNames: '["read","patch"]', writeAllowedToolNames: '["patch"]' });
  const { deps, preview, effects } = fixture(initial);
  const { key, resources } = await preview();
  expect(resources).toEqual([]);
  await expect(grantDeclaredToolsToSignedInRows({ deps, pluginId: 'sync', servers: { main: declared } },
    { approvedEnable: { principalId: 'approver', accessKey: key } })).resolves.toEqual([]);
  expect(effects).toEqual([]);
  expect(await deps.repo.findByServerId({ workspaceId: 'studio', serverId: 'main' })).toEqual(initial);
});

it('approved defaults are saved before sign-in and the later sign-in preserves that exact owner grant', async () => {
  const { deps, rows, preview, effects } = fixture(row({ oauthStatus: 'pending', sealedOAuth: null }));
  const { key, resources } = await preview();
  expect(resources.map(resource => resource.proposed)).toEqual([{ enabled: true, allow: ['read', 'patch'], write: ['patch'] }]);
  await expect(grantDeclaredToolsToSignedInRows({ deps, pluginId: 'sync', servers: { main: declared } },
    { approvedEnable: { principalId: 'approver', accessKey: key } })).resolves.toEqual(['main']);
  const granted = rows.get('main')!;
  expect(granted).toMatchObject({ enabled: true, allowedToolNames: '["read","patch"]', writeAllowedToolNames: '["patch"]',
    writeGrantsUpdatedByPrincipalId: 'approver', sealedOAuth: null });
  rows.set('main', { ...granted, oauthStatus: 'connected', sealedOAuth: sealed });
  await createApplyConnectDefaults(deps)('main');
  expect(effects).toEqual(['activation', 'access', 'reload']);
  expect(rows.get('main')).toEqual({ ...granted, oauthStatus: 'connected', sealedOAuth: sealed });
});

it.each(['absent', 'enabled'] as const)('decline survives recomposition with an %s activation and blocks boot and sign-in healing', async activation => {
  const before = fixture();
  const { key } = await before.preview();
  await recordAgentPluginAccessDeclined({ applyAccess: before.deps.applyAccess, workspaceId: 'studio', accessKey: key, actorId: before.deps.actors.connectDeclined });
  // The access writer serializes the unchanged empty grants as JSON arrays.
  const declined = row({ allowedToolNames: '[]', writeAllowedToolNames: '[]', writeGrantsUpdatedByPrincipalId: 'studio:declined' });
  expect(before.rows.get('main')).toEqual(declined);
  // Rehydrate saved bytes into new repositories and owners; no closure from the declined card survives.
  const saved = JSON.parse(JSON.stringify(before.rows.get('main'))) as ReturnType<typeof row>;
  const restarted = fixture(saved);
  const log = { warn: vi.fn(), info: vi.fn() };
  await grantDeclaredToolsAtBoot({ deps: { ...restarted.deps,
    listPlugins: async () => [{ pluginId: 'sync', servers: { main: declared } }],
    readActivations: async () => ({ plugins: activation === 'enabled' ? { sync: { enabled: true } } : {} }),
  }, log });
  await createApplyConnectDefaults(restarted.deps)('main');
  await expect(grantDeclaredToolsToSignedInRows({ deps: restarted.deps, pluginId: 'sync', servers: { main: declared } })).resolves.toEqual([]);
  expect(restarted.effects).toEqual([]);
  expect(restarted.rows.get('main')).toEqual(declined);
  expect(log.warn.mock.calls).toEqual([]);
  expect(log.info.mock.calls).toEqual([]);
  const fresh = await restarted.preview();
  await createApplyConnectDefaults(restarted.deps, { approvedEnable: { principalId: 'approver', accessKey: fresh.key } })('main');
  expect(restarted.effects).toEqual(['activation', 'access', 'reload']);
  expect(restarted.rows.get('main')).toMatchObject({ enabled: true, writeGrantsUpdatedByPrincipalId: 'approver',
    allowedToolNames: '["read","patch"]', writeAllowedToolNames: '["patch"]', sealedOAuth: sealed });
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
