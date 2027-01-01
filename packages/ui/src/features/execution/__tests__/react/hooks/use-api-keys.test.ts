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
