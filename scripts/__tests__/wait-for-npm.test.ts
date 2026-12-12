import { afterEach, expect, it, vi } from 'vitest';
import { waitForNpm } from '../wait-for-npm.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('only retries missing versions and transient registry failures until HTTP 200', async () => {
  vi.useFakeTimers();
  const get = vi.fn().mockResolvedValueOnce({ status: 200 }).mockResolvedValueOnce({ status: 404 })
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ status: 200 });
  vi.stubGlobal('fetch', get);
  await waitForNpm([]);
  const ready = waitForNpm(['@jini-ai/core/1', '@jini-ai/chat/2']);
  await vi.advanceTimersByTimeAsync(30_000);
  await ready;
  const root = 'https://registry.npmjs.org/@jini-ai/';
  expect(get.mock.calls.map(([url]) => url)).toEqual(['core/1', 'chat/2', 'chat/2', 'chat/2'].map(path => root + path));
});

it('fails after one shared deadline naming all remaining versions', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ status: 200 }).mockResolvedValue({ status: 503 }));
  const result = expect(waitForNpm(['@jini-ai/core/1', '@jini-ai/chat/2', '@jini-ai/ui/3']))
    .rejects.toThrow('npm propagation timed out after 15 minutes. Missing: @jini-ai/chat/2, @jini-ai/ui/3');
  await vi.advanceTimersByTimeAsync(900_000);
  await result;
});
