/** @file A failed call's address on its whole way: browser port, batch check, delivery. */
import { expect, it, vi } from 'vitest';
import type { FinishedOperation, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createBrowserObservabilityPort } from '../../browser.js';
import { deliverBatch } from '../browser-deliver.js';
import { batchCheck } from '../browser-events.js';

/** What the page sends for one failed call, after the trip over the wire. */
async function sent(url: string): Promise<unknown> {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/events' }, { fetch: send });
  browser.trackOutboundCall({ method: 'POST', url }).end({ error: new TypeError('Failed to fetch') });
  await browser.flush();
  return JSON.parse(String(send.mock.calls[0]![1]!.body));
}

async function recorded(body: unknown): Promise<FinishedOperation> {
  const recordFinished = vi.fn<(operation: FinishedOperation) => void>();
  const observability = { recordFinished } as unknown as ObservabilityPort;
  await deliverBatch({ observability, errorOrigin: 'page', now: Date.now }, batchCheck(Date.now)(body, 'events'));
  return recordFinished.mock.calls[0]![0];
}

const masked = /hunter2|private|token|192\.0\.2/;

it.each([
  ['http://127.0.0.1:4310', '127.0.0.1'],
  ['http://[::1]:4310', '[::1]'],
  ['http://localhost:4310', 'localhost'],
])('names a failed call to %s by its host and port', async (origin, host) => {
  const work = await recorded(await sent(`${origin}/private?token=hunter2`));
  expect(work).toMatchObject({
    kind: 'http.outbound', name: `POST ${host}`, failed: true,
    attributes: { 'url.scheme': 'http', 'server.address': host, 'server.port': 4310, 'error.type': `${host}: TypeError` },
  });
  expect(JSON.stringify(work)).not.toMatch(masked);
});

it('still masks another machine\'s address', async () => {
  const work = await recorded(await sent('http://192.0.2.1:4310/private?token=hunter2'));
  expect(work.name).toBe('POST unknown');
  expect(work.attributes?.['error.type']).toBe('[REDACTED:ipv4]: TypeError');
  expect(JSON.stringify(work)).not.toMatch(masked);
});

it('cuts user info, path and query from an address another client sends', async () => {
  const outbound = (url: string) => [{ type: 'outbound', input: { method: 'GET', url }, outcome: {}, timing: { startedAt: Date.now(), durationMs: 1 } }];
  const [event] = batchCheck(Date.now)(outbound('http://me:hunter2@127.0.0.1:4310/private?token=abc'), 'events');
  expect(event).toMatchObject({ input: { url: 'http://127.0.0.1:4310' } });
});
