import { expect, it, vi } from 'vitest';
import { createDnsPinnedOAuthHttpPorts } from '../../src/dns-pinned-transport.js';
import { createOAuthUrlGuard } from '../../src/endpoint-safety.js';

const guard = createOAuthUrlGuard({ assertAllowed: () => {} });
const url = 'https://auth.example/token';

it('preserves the request and cancellation with bounded, redirect-refusing options', async () => {
  const send = vi.fn(async () => ({ status: 200, headers: {}, bodyText: '{"token":"test"}' }));
  const { fetchFn } = createDnsPinnedOAuthHttpPorts({ guard, http: { send } });
  const { signal } = new AbortController();
  const response = await fetchFn({ url: new URL(url) }, { method: 'POST', body: 'code=test', signal, headers: { Accept: 'application/json' } });
  expect(send).toHaveBeenCalledExactlyOnceWith({ request: {
    url, method: 'POST', headers: { accept: 'application/json' }, body: 'code=test', signal,
    idleTimeoutMs: 15_000, maxResponseBytes: 65_536,
  } }, { redirect: 'error' });
  expect(await response.json()).toEqual({ token: 'test' });
});

it.each([
  [{ status: 204, bodyTruncated: true }, 'OAUTH_MALFORMED_RESPONSE'],
  [{ status: 302 }, 'OAUTH_UNSAFE_ENDPOINT'],
])('refuses an unusable guarded response %j', async (result, code) => {
  const { fetchFn } = createDnsPinnedOAuthHttpPorts({
    guard, http: { async send() { return { headers: {}, bodyText: '', ...result }; } },
  });
  await expect(fetchFn({ url }, { signal: null })).rejects.toMatchObject({ name: 'OAuthError', code });
});
