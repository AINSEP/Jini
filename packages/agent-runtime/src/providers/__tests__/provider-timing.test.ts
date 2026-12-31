import { expect, it, vi } from 'vitest';
import { testProviderConnection } from '../connection-test.js';
import { listProviderModels } from '../model-catalog.js';
import { pinnedFetch } from '../connection-guard.js';

vi.mock('../connection-guard.js', async importOriginal => ({
  ...await importOriginal<typeof import('../connection-guard.js')>(), pinnedFetch: vi.fn(),
}));

const input = { protocol: 'openai' as const, baseUrl: 'https://provider.example/v1', apiKey: 'test-key' };
const dnsLookup = async () => [{ address: '8.8.8.8', family: 4 as const }];

it('times only pinned transport work and isolates throwing and rejecting sinks', async () => {
  const onTiming = vi.fn()
    .mockImplementationOnce(() => { throw new Error('sink unavailable'); })
    .mockRejectedValueOnce(new Error('offline'));
  vi.mocked(pinnedFetch)
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'sample' }] }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'ok' } }] }));
  expect((await listProviderModels(input, { dnsLookup, onTiming })).ok).toBe(true);
  expect((await testProviderConnection({ ...input, model: 'sample' }, { dnsLookup, onTiming })).ok).toBe(true);
  expect(onTiming.mock.calls).toStrictEqual([
    [{ operation: 'listProviderModels', durationMs: expect.any(Number), status: 200 }],
    [{ operation: 'testProviderConnection', durationMs: expect.any(Number), status: 200 }],
  ]);
});

it('omits transport errors and skips local validation failures', async () => {
  const onTiming = vi.fn();
  vi.mocked(pinnedFetch).mockRejectedValueOnce(new Error(input.apiKey));
  expect((await listProviderModels(input, { dnsLookup, onTiming })).ok).toBe(false);
  await listProviderModels({ ...input, apiKey: '' }, { dnsLookup, onTiming });
  expect(onTiming.mock.calls).toStrictEqual([[{ operation: 'listProviderModels', durationMs: expect.any(Number) }]]);
});
