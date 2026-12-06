import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { getDaemonJson } from '../daemon-client.js';
import { createLoopbackFetch } from '../loopback-fetch.js';
import { assembleRunToolHost } from '../run-tool-host.js';

it('observes a daemon refusal once through the assembled native transport', async () => {
  const received = vi.fn();
  const server = createServer((request, response) => {
    received(request.url);
    response.writeHead(403, { 'content-type': 'application/json' });
    response.end('{"error":{"code":"FORBIDDEN","message":"Tool access refused"}}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const observedStatus = vi.fn();
  const trackFetch = vi.fn((raw: typeof fetch): typeof fetch => async (input, init) => {
    const response = await raw(input, init);
    observedStatus(response.status);
    return response;
  });

  try {
    const { options } = await assembleRunToolHost({ runId: 'fixture-run', resolveBaseUrl: () => baseUrl },
      { fetchImpl: createLoopbackFetch(), trackFetch });
    const route = '/refusal?token=private';
    await expect(getDaemonJson({ baseUrl, route }, { fetchImpl: options.fetchImpl! }))
      .rejects.toThrow('HTTP 403: FORBIDDEN: Tool access refused');
    expect(trackFetch).toHaveBeenCalledTimes(1);
    expect(received).toHaveBeenCalledExactlyOnceWith(route);
    expect(observedStatus).toHaveBeenCalledExactlyOnceWith(403);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
