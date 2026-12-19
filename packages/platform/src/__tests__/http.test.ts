import { afterEach, describe, expect, it, vi } from 'vitest';

import { waitForHttpOk, waitForHttpText } from '../http.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('@jini-ai/platform — http — waitForHttpOk', () => {
  it('stringifies a thrown non-Error value from fetch instead of reading .message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw 'network is down';
      }),
    );
    await expect(waitForHttpOk({ url: 'http://127.0.0.1:1/' }, { timeoutMs: 50 })).rejects.toThrow(/network is down/);
  });

  it('omits the parenthesized last-error suffix when the timeout elapses before any attempt runs', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await expect(waitForHttpOk({ url: 'http://127.0.0.1:1/' }, { timeoutMs: 0 })).rejects.toThrow(
      'timed out waiting for http://127.0.0.1:1/',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('waitForHttpText', () => {
  const url = 'http://127.0.0.1:9222/json/list';
  const target = '[{"type":"page","id":"wanted"}]';

  it('retries unsuccessful statuses and successful responses without the wanted target', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(target, { status: 503 }))
      .mockResolvedValueOnce(new Response('[{"type":"page","id":"other"}]'))
      .mockResolvedValueOnce(new Response(target));
    vi.stubGlobal('fetch', fetch);
    const accepts = ({ text }: { text: string }) =>
      (JSON.parse(text) as { id: string }[]).some(item => item.id === 'wanted');
    await expect(waitForHttpText({ url, accepts }, { maxResponseBytes: 512 })).resolves.toBe(target);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenLastCalledWith(url, expect.objectContaining({ redirect: 'error' }));
  });

  it('does not admit a body that exceeded the byte ceiling', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('12345')));
    const accepts = vi.fn(() => true);
    await expect(waitForHttpText({ url, accepts }, { timeoutMs: 100, maxResponseBytes: 4 }))
      .rejects.toThrow('response exceeds the 4-byte limit');
    expect(accepts).not.toHaveBeenCalled();
  });
});
