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
