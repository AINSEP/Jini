import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createBrowserObservabilityPort } from '@jini-ai/diagnostics/observability';
import { createBrowserObservabilityHandler, registerBrowserObservabilityRoute } from '../browser-observability.js';

it('batches browser signals, redacts exact secrets and refuses malformed batches', async () => {
  const app = express();
  const end = vi.fn();
  const reportError = vi.fn();
  registerBrowserObservabilityRoute({
    app, path: '/telemetry', adapter: { originPolicy: { isSameOrigin: () => true } },
    observability: {
      ...createNoopObservabilityPort({}),
      trackOperation: () => ({ end, run: work => work() }),
      reportError,
    },
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const path = `http://127.0.0.1:${(server.address() as AddressInfo).port}/telemetry`;
    const send = vi.fn(fetch);
    const browser = createBrowserObservabilityPort({ path }, { fetch: send, exactSecrets: ['host-secret'] });
    browser.trackOperation({ name: 'studio.save' }).end({ outcome: 'completed', failed: false });
    browser.reportError({ error: new Error('contains host-secret'), context: { operation: 'studio.save', exactSecrets: ['request-secret'] } });
    await browser.flush();

    expect(send).toHaveBeenCalledTimes(1);
    const body = send.mock.calls[0]?.[1]?.body;
    expect(body).not.toContain('host-secret');
    expect(body).not.toContain('request-secret');
    expect(end).toHaveBeenCalledWith({ outcome: 'completed', failed: false, attributes: {} });
    expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ message: expect.stringContaining('contains ') }) }));

    const invalid = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[{"type":"metric"}]' });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: 'OBSERVABILITY_INVALID_BATCH' } });
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
});

it('returns one receipt per stored browser error, carrying the incident ID the port received', async () => {
  const app = express();
  const reportError = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
  registerBrowserObservabilityRoute({
    app, path: '/telemetry', adapter: { originPolicy: { isSameOrigin: () => true } },
    observability: { ...createNoopObservabilityPort({}), reportError },
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const path = `http://127.0.0.1:${(server.address() as AddressInfo).port}/telemetry`;
    const event = { type: 'error', error: { message: 'render failed' }, context: { operation: 'studio.render', attributes: {} } };
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([event, event]) });
    const incidentId = reportError.mock.calls[0]?.[0].context.incidentId;
    expect(incidentId).toMatch(/^ERR-[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
    expect(await response.json()).toEqual({ accepted: 2, receipts: [{ ingressId: expect.any(String), errorId: incidentId }] });
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
});

it('serves the same ingress from a plain node:http server', async () => {
  const reportError = vi.fn();
  const handle = createBrowserObservabilityHandler({
    path: '/telemetry', adapter: { originPolicy: { isSameOrigin: () => true } },
    observability: { ...createNoopObservabilityPort({}), reportError },
  });
  const server = createServer((incoming, out) => void handle({ incoming, out })).listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const path = `http://127.0.0.1:${(server.address() as AddressInfo).port}/telemetry`;
    const post = (body: string) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const event = { type: 'error', error: { message: 'render failed' }, context: { operation: 'studio.render', attributes: {} } };
    expect(await (await post(JSON.stringify([event]))).json()).toEqual({ accepted: 1, receipts: [expect.any(Object)] });
    expect(reportError).toHaveBeenCalledTimes(1);
    const invalid = await post('[{"type":"metric"}]');
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: 'OBSERVABILITY_INVALID_BATCH' } });
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
});
