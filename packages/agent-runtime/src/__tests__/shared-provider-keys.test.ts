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
