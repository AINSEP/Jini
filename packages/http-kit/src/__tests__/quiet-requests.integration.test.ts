import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createBrowserObservabilityHandler, registerBrowserObservabilityRoute } from '../browser-observability.js';
import { applyRequestTracking, trackNodeRequest } from '../observability.js';

const adapter = { originPolicy: { isSameOrigin: () => true } };
const observability = createNoopObservabilityPort({});

async function post(server: Server, path: string) {
  if (!server.listening) await once(server, 'listening');
  await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]',
  });
}

const close = (server: Server) => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

it('marks a post to the registered ingress as quiet, and no other route', async () => {
  const app = express();
  const end = vi.fn();
  applyRequestTracking({ app, observability: { trackRequest: () => ({ end }) } });
  registerBrowserObservabilityRoute({ app, path: '/elsewhere/telemetry', adapter, observability });
  app.post('/elsewhere/telemetry-report', (_req, res) => { res.json({}); });
  const server = app.listen(0, '127.0.0.1');
  try {
    await post(server, '/elsewhere/telemetry');
    await post(server, '/elsewhere/telemetry-report');
    expect(end.mock.calls.map(([outcome]) => [outcome.routePattern, outcome.quietWhenFast]))
      .toEqual([['/elsewhere/telemetry', true], ['/elsewhere/telemetry-report', undefined]]);
  } finally { await close(server); }
});

it('marks a post to the plain node:http ingress as quiet', async () => {
  const end = vi.fn();
  const handle = createBrowserObservabilityHandler({ path: '/telemetry', adapter, observability });
  const server = createServer((incoming, out) => {
    trackNodeRequest({ incoming, out, observability: { trackRequest: () => ({ end }) } }, { fallbackRoute: () => 'unmatched' })
      .run(() => void handle({ incoming, out }));
  }).listen(0, '127.0.0.1');
  try {
    await post(server, '/telemetry');
    await vi.waitFor(() => expect(end).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 200, quietWhenFast: true })));
  } finally { await close(server); }
});
