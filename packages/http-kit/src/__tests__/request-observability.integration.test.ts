import { once } from 'node:events';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { applyRequestTracking } from '../observability.js';

async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  return { url: `http://127.0.0.1:${address.port}`, close: () => {
    server.closeAllConnections();
    return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } };
}

it('finishes a disconnected streaming request once with 499', async () => {
  const app = express();
  const end = vi.fn();
  let closeResponse!: () => void;
  const closed = new Promise<void>(resolve => { closeResponse = resolve; });
  applyRequestTracking({ app, observability: { trackRequest: () => ({ end }) } });
  app.get('/stream/:id', (_req, res) => {
    res.once('close', closeResponse);
    res.write('part');
  });
  const server = await listen(app);
  try {
    const abort = new AbortController();
    const response = await fetch(server.url + '/stream/private', { signal: abort.signal });
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('part');
    abort.abort();
    await expect(reader.read()).rejects.toMatchObject({ name: 'AbortError' });
    await closed;
    expect(end.mock.calls).toEqual([[{ statusCode: 499, routePattern: '/stream/:id' }]]);
  } finally { await server.close(); }
});

it.each(['start', 'end'] as const)('contains a throwing %s hook and commits the mutation once', async phase => {
  const app = express();
  const end = vi.fn(() => { throw new Error('end failed'); });
  const trackRequest = vi.fn(() => {
    if (phase === 'start') throw new Error('start failed');
    return { end };
  });
  const write = vi.fn();
  applyRequestTracking({ app, observability: { trackRequest } });
  app.post('/write', (_req, res) => { write(); res.status(201).json({ saved: true }); });
  const server = await listen(app);
  try {
    const response = await fetch(server.url + '/write', { method: 'POST' });
    expect([response.status, await response.json()]).toEqual([201, { saved: true }]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(trackRequest).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(phase === 'end' ? 1 : 0);
  } finally { await server.close(); }
});
