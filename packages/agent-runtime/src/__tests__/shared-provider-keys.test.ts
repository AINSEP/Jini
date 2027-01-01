import { expect, it, vi } from 'vitest';
import { createProviderEnvResolver, createSharedProviderKeys, legacyChatKeys, legacyCliKey, type ProviderSecret } from '../provider-env.js';

const value = 'fake-private-123456789xyz';
const providerId = 'example';
const baseUrl = 'https://example.test/v1';
const provider = { providerId, label: 'Example', envName: 'EXAMPLE_API_KEY', helpUrl: '' };
const tables = Object.fromEntries(['opencode','claude','codex','other'].map(id => [id, [provider]]));
function setup(initial: ProviderSecret[] = []) {
  const rows = [...initial];
  const check = vi.fn(async (_row: ProviderSecret) => true);
  const approveDelete = vi.fn(async () => true);
  const keys = createSharedProviderKeys({
    tables, providers: [{ providerId, baseUrl, label: 'Example' }], check, approveDelete,
    records: {
      read: async () => rows,
      change: async edit => {
        const next = edit(rows);
        rows.splice(0, rows.length, ...next);
      },
    },
  });
  return { ...keys, rows, check, approveDelete };
}

it('lists only metadata and never merges different legacy records', async () => {
  const byok = { providerId, baseUrl, apiKey: value, model: '', protocol: 'openai' as const,
    savedByProviderId: { second: { apiKey: 'other-secret', model: '', baseUrl } } };
  const { port } = setup([...legacyChatKeys(byok), legacyCliKey({
    id: 'cli', providerId, agentId: 'codex', envName: provider.envName, value: 'different-secret',
  })]);
  const list = await port.list();
  expect(list.map(row => row.uses)).toEqual([['chat'], ['chat'], ['codex']]);
  expect(new Set(list.map(row => row.id)).size).toBe(3);
  expect(JSON.stringify(list)).not.toMatch(/fake-private|789xyz|secret/);
});

it('defaults only to chat and supported OpenCode, with explicit switches', async () => {
  const { port } = setup();
  await port.add({ providerId, value });
  const [key] = await port.list();
  expect(key).toMatchObject({ label: 'Example', savedAt: expect.any(String), uses: ['chat','opencode'],
    availableUses: ['chat','opencode','claude','codex','other'] });
  const id = key!.id;
  await port.switchUse({ id, use: 'codex', enabled: true });
  await port.switchUse({ id, use: 'chat', enabled: false });
  expect((await port.list())[0]?.uses).toEqual(['opencode','codex']);
  await expect(port.switchUse({ id, use: 'unknown', enabled: true })).rejects.toThrow();
});

it('replaces only the selected value, checks it and asks before removal', async () => {
  const { port, check, approveDelete, rows } = setup();
  await port.add({ providerId, value });
  const id = rows[0]!.id;
  await port.replace({ id, value: 'new-value' });
  expect(await port.check({ id })).toBe(true);
  expect(check).toHaveBeenCalledWith(expect.objectContaining({ value: 'new-value' }));
  check.mockRejectedValueOnce(new Error(value));
  await expect(port.check({ id })).rejects.toThrow(/^Provider key operation failed$/);
  approveDelete.mockResolvedValueOnce(false);
  expect(await port.remove({ id })).toBe(false);
  expect(rows).toHaveLength(1);
  expect(await port.remove({ id })).toBe(true);
  expect(JSON.stringify(approveDelete.mock.calls)).not.toContain('new-value');
  expect(rows).toHaveLength(0);
});

it('reads the same key in chat and the selected launch, reloading on every turn', async () => {
  const { port, chatKey, savedKeysFor } = setup();
  await port.add({ providerId, value });
  const launch = (url: string) => createProviderEnvResolver(
    { cliProviderKeys: {}, baseEnv: {}, loginShell: null },
    { providerKeys: tables, savedKeys: savedKeysFor({ providerId, baseUrl: url }) },
  );
  const resolver = launch(baseUrl);
  const turn = (agentId: string) => resolver.childEnv({ agentId, providerId, hostEnv: {} });
  expect(await chatKey({ providerId, baseUrl })).toBe(value);
  expect(await chatKey({ providerId: 'other', baseUrl })).toBeUndefined();
  expect(await chatKey({ providerId, baseUrl: baseUrl + '/custom' })).toBeUndefined();
  expect((await turn('opencode')).env).toEqual({ EXAMPLE_API_KEY: value });
  for (const agentId of ['claude','codex','other']) expect((await turn(agentId)).env).toEqual({});
  expect((await launch('custom').credentialEnv({ agentId: 'opencode', providerId })).env).toEqual({});
  const id = (await port.list())[0]!.id;
  await port.switchUse({ id, use: 'opencode', enabled: false });
  await port.switchUse({ id, use: 'claude', enabled: true });
  expect((await turn('opencode')).env).toEqual({});
  expect((await turn('claude')).env).toEqual({ EXAMPLE_API_KEY: value });
  expect(JSON.stringify(await port.list()) + JSON.stringify((await turn('claude')).diagnostics)).not.toContain(value);
});

it('retains distinct chat and CLI credentials and custom endpoint scope', async () => {
  const { port, savedKeysFor, chatKey } = setup([
    ...legacyChatKeys({ providerId, baseUrl: 'custom', apiKey: value, model: '', protocol: 'openai' }),
    legacyCliKey({ id: 'cli', agentId: 'codex', providerId, value: 'different', envName: provider.envName }),
  ]);
  const source = savedKeysFor({ providerId, baseUrl });
  const read = (agentId: string, target = providerId) => source({ agentId, providerId: target,
    names: [provider.envName] }, { signal: new AbortController().signal });
  expect(await read('codex')).toEqual({ EXAMPLE_API_KEY: 'different' });
  expect(await read('codex','other')).toEqual({});
  expect(await read('opencode')).toEqual({});
  expect(await chatKey({ providerId, baseUrl })).toBeUndefined();
  expect(await chatKey({ providerId, baseUrl: 'custom' })).toBe(value);
  await expect(port.switchUse({ id: 'chat/example', use: 'opencode', enabled: true })).rejects.toThrow();
});

it('updates the original sealed execution row by revision and keeps CLI data separate', async () => {
  const { providerVaultRecords } = await import('../provider-env.js');
  const summary = { id: 'one', provider: providerId, binding: baseUrl, meta: { baseUrl, model: 'old' },
    revision: 4, label: 'Personal', updatedAt: '2025', last4: '9xyz' };
  const vault = { list: async () => [summary], get: async () => ({ summary, payload: { apiKey: value, extra: 'keep' } }),
    put: vi.fn(), delete: vi.fn() };
  const cli = legacyCliKey({ id: 'cli', agentId: 'opencode', providerId, envName: provider.envName, value: 'second' });
  const change = vi.fn();
  const records = providerVaultRecords({ vault: vault as never, scope: { workspaceId: 'workspace',
    ownerKey: 'owner', principalId: 'owner' }, cli: { read: async () => [cli], change } });
  const rows = await records.read();
  expect(rows.map(row => row.uses)).toEqual([['chat'], ['opencode']]);
  expect(vault.put).not.toHaveBeenCalled();
  await records.change(current => current.map(row => row.id === 'one' ? { ...row, uses: [] } : row));
  expect(vault.put).toHaveBeenCalledWith(expect.objectContaining({ id: 'one', expectedRevision: 4,
    meta: summary.meta, payload: expect.objectContaining({ extra: 'keep', apiKey: value, uses: [] }) }));
  expect(change).not.toHaveBeenCalled();
});

it('offers the native subscription assistants only for their provider and only on opt-in', async () => {
  const { sharedProviderKeyTables } = await import('../provider-env.js');
  const providerKeys = sharedProviderKeyTables();
  for (const [id, agent, name] of [['anthropic','claude','ANTHROPIC_API_KEY'],['openai','codex','OPENAI_API_KEY']] as const) {
    const rows: ProviderSecret[] = [];
    const { port, chatKey, savedKeysFor } = createSharedProviderKeys({
      providers: [{ providerId: id, baseUrl, label: id }], tables: providerKeys,
      records: { read: async () => rows, change: async edit => { rows.splice(0, rows.length, ...edit(rows)); } },
      approveDelete: async () => false, check: async () => false,
    });
    const target = { providerId: id, baseUrl };
    await port.add({ providerId: id, value });
    const resolver = createProviderEnvResolver({ cliProviderKeys: {}, baseEnv: {}, loginShell: null },
      { providerKeys, savedKeys: savedKeysFor(target) });
    const launch = async (agentId: string) => (await resolver.credentialEnv({ agentId, providerId: id })).env;
    expect(await chatKey(target)).toBe(value);
    expect(await launch('opencode')).toEqual({ [name]: value });
    expect(await launch('opencode-acp')).toEqual({ [name]: value });
    expect(await launch('claude')).toEqual({});
    expect(await launch('codex')).toEqual({});
    const [key] = await port.list();
    expect(key!.availableUses).toEqual(['chat','opencode','opencode-acp', agent]);
    await port.switchUse({ id: key!.id, use: agent, enabled: true });
    expect(await launch(agent)).toEqual({ [name]: value });
  }
});

it('does not treat a CLI region or host setting as a chat key', async () => {
  const rows = ['RESOURCE_NAME', 'EXAMPLE_API_KEY'].map(envName =>
    legacyCliKey({ id: envName, envName, agentId: 'opencode', providerId, value: envName + '-value' }));
  const { port, savedKeysFor } = createSharedProviderKeys({
    providers: [{ providerId, baseUrl, label: 'Example' }],
    tables: { opencode: [{ ...provider, fields: [
      { envName: 'RESOURCE_NAME', label: 'Resource', secret: false, required: true },
      { envName: 'EXAMPLE_API_KEY', label: 'Key', secret: true, required: true },
    ] }], other: [provider] },
    records: { read: async () => rows, change: async edit => { rows.splice(0, rows.length, ...edit(rows)); } },
    check: async () => false, approveDelete: async () => false,
  });
  expect((await port.list()).map(key => key.id)).toEqual(['EXAMPLE_API_KEY']);
  await expect(port.switchUse({ id: 'RESOURCE_NAME', use: 'chat', enabled: true })).rejects.toThrow();
  expect(await savedKeysFor({ providerId, baseUrl })({ agentId: 'opencode', providerId,
    names: rows.map(row => row.id) }, { signal: new AbortController().signal })).toEqual({
    RESOURCE_NAME: 'RESOURCE_NAME-value', EXAMPLE_API_KEY: 'EXAMPLE_API_KEY-value',
  });
});

it('retains the selected preset label when persisting and never widens a custom destination', async () => {
  const { rows, port } = setup();
  await port.add({ providerId, value });
  expect(rows[0]?.label).toBe('Example');
  const custom = setup(legacyChatKeys({ providerId: null, baseUrl: 'https://custom.test', model: '',
    protocol: 'openai', apiKey: value }));
  expect((await custom.port.list())[0]?.availableUses).toEqual(['chat']);
  expect(await custom.chatKey({ providerId: 'custom', baseUrl })).toBeUndefined();
});

it('uses the explicitly selected key even with an older CLI record and restores the previous key when disabled', async () => {
  const { port, savedKeysFor } = setup([
    ...legacyChatKeys({ providerId, baseUrl, apiKey: value, model: '', protocol: 'openai' }),
    legacyCliKey({ id: 'cli', agentId: 'opencode', providerId, value: 'older', envName: provider.envName }),
  ]);
  const source = savedKeysFor({ providerId, baseUrl });
  const launch = () => source({ providerId, agentId: 'opencode', names: [provider.envName] },
    { signal: new AbortController().signal });
  const select = (enabled: boolean) => port.switchUse({ id: 'chat/example', use: 'opencode', enabled });
  expect(await launch()).toEqual({ EXAMPLE_API_KEY: 'older' });
  await select(true);
  expect(await launch()).toEqual({ EXAMPLE_API_KEY: value });
  await select(false);
  expect(await launch()).toEqual({ EXAMPLE_API_KEY: 'older' });
  expect(await port.list()).toHaveLength(2);
});
