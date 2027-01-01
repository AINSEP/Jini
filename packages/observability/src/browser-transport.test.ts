import { expect, it, vi } from 'vitest';
import { createBrowserObservabilityPort } from './browser.js';

it.each([['ECONNREFUSED', 'refused'], ['ETIMEDOUT', 'timed out']])('reports only the transport reason for %s', async (code, reason) => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/events' }, { fetch: send });
  const cause = Object.assign(new Error('private detail'), { code });
  const error = new TypeError('private request', { cause });
  browser.trackOutboundCall({ method: 'GET', url: 'http://127.0.0.1:8080/private?query=hidden' }).end({ error });
  await browser.flush();
  const body = String(send.mock.calls[0]?.[1]?.body);
  expect(body).not.toMatch(/private|hidden/);
  expect(JSON.parse(body)[0].outcome.error).toContain(reason);
});

it.each([
  { statusCode: 409, routePattern: '/save', failed: true },
  { statusCode: 404, routePattern: '/save', failed: false },
  { statusCode: 200, routePattern: '/save', failed: true, outcome: 'stream_aborted' },
])('sends the caller\'s verdict with the original status: %o', async outcome => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/events' }, { fetch: send });
  browser.trackRequest({ method: 'POST', path: '/save' }).end(outcome);
  await browser.flush();
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))[0].outcome).toEqual(outcome);
});
