// @vitest-environment jsdom
import { act, renderHook, waitFor, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useApiKeys } from '../../../react/hooks/use-api-keys.hooks.js';

afterEach(cleanup);
it('refreshes metadata after changes and reports a safe error without retaining input', async () => {
  const value = 'fake-private-123456789xyz';
  const row = { id: 'one', label: 'Example', providerId: 'example', uses: [], availableUses: [], savedAt: null, value };
  const port = { list: vi.fn(async () => [row]), add: vi.fn(), replace: vi.fn(), switchUse: vi.fn(),
    check: vi.fn().mockResolvedValue(true), remove: vi.fn().mockResolvedValue(false) };
  const { result } = renderHook(() => useApiKeys({ port }));
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.keys[0]?.label).toBe('Example');
  const { id, providerId } = row;
  await act(async () => {
    await result.current.add({ providerId, value });
    await result.current.replace({ id, value });
    await result.current.switchUse({ id, use: 'chat', enabled: false });
    expect(await result.current.check({ id })).toBe(true);
    expect(await result.current.remove({ id })).toBe(false);
  });
  expect(port.list.mock.calls.length).toBeGreaterThanOrEqual(4);
  port.add.mockRejectedValueOnce(new Error(value));
  await act(async () => { await result.current.add({ providerId, value }); });
  expect(result.current.error).toBe('add');
  expect(JSON.stringify(result.current)).not.toMatch(/fake-private|9xyz/);
});

it('speaks the daemon routes without exposing transport errors or extra response fields', async () => {
  const { createApiKeysHttpAdapter } = await import('../../../api-keys-http.js');
  const value = 'fake-private-123456789xyz';
  const requests: string[] = [];
  const port = createApiKeysHttpAdapter({ request: async ({ method, path }) => {
    requests.push(method + ' ' + path);
    if (path.endsWith('/replace')) throw new Error(value);
    return { keys: [{ id: 'one', providerId: 'p', label: 'Key', uses: [], availableUses: [],
      savedAt: null, value }], saved: true, valid: true, removed: false };
  } });
  expect(JSON.stringify(await port.list())).not.toContain(value);
  await port.add({ providerId: 'p', value });
  await expect(port.replace({ id: 'one', value })).rejects.toThrow(/^Provider key operation failed$/);
  await port.switchUse({ id: 'one', use: 'chat', enabled: false });
  expect(await port.check({ id: 'one' })).toBe(true);
  expect(await port.remove({ id: 'one' })).toBe(false);
  expect(requests).toEqual(['GET /api/keys/list','POST /api/keys/add','POST /api/keys/replace',
    'POST /api/keys/switchUse','POST /api/keys/check','POST /api/keys/remove']);
});

it('offers a copy for a local record and refreshes shared metadata after sharing', async () => {
  const { createApiKeysHttpAdapter } = await import('../../../api-keys-http.js');
  const row = { id: 'one', label: 'Key', providerId: 'p', uses: [], availableUses: [], savedAt: null, shared: false };
  let copied = false;
  const port = createApiKeysHttpAdapter({ request: async ({ path, body }) => {
    if (path === '/api/keys/share') {
      expect(body).toEqual({ id: 'one' });
      copied = true;
      return { saved: true };
    }
    return { keys: copied ? [row, { ...row, id: 'two', shared: true }] : [row] };
  } });
  const { result } = renderHook(() => useApiKeys({ port }));
  await waitFor(() => expect(result.current.keys[0]?.shared).toBe(false));
  await act(async () => { await result.current.share({ id: 'one' }); });
  expect(result.current.keys.map(key => key.shared)).toEqual([false, true]);
});
