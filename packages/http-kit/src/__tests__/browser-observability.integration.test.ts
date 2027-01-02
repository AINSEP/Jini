import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createBrowserObservabilityPort } from '@jini-ai/observability';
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
    // This port has no recordFinished, so the measured duration arrives as an attribute.
    expect(end).toHaveBeenCalledWith({ outcome: 'completed', failed: false, attributes: { duration_ms: expect.any(Number) } });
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

async function serve(observability: ObservabilityPort, run: (path: string) => Promise<void>): Promise<void> {
  const app = express();
  registerBrowserObservabilityRoute({ app, path: '/telemetry', adapter: { originPolicy: { isSameOrigin: () => true } }, observability });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/telemetry`);
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
}

const post = (path: string, body: unknown) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

it('stores the duration the page measured, not the time the delivery took', async () => {
  const recordFinished = vi.fn();
  await serve({ ...createNoopObservabilityPort({}), recordFinished }, async path => {
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(1_000).mockReturnValueOnce(1_250);
    const browser = createBrowserObservabilityPort({ path }, { fetch });
    browser.trackRequest({ method: 'GET', path: '/a/1' }).end({ statusCode: 200, routePattern: '/a/:id' });
    clock.mockRestore();
    await browser.flush();
  });
  expect(recordFinished).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'http.request', name: 'GET /a/:id', durationMs: 250, failed: false, startedAt: expect.any(Number),
  }));
});

it('refuses a bad timing, caps a long one and replaces a start far from the server clock', async () => {
  const recordFinished = vi.fn();
  const event = (timing: unknown) => [{ type: 'operation', input: { name: 'page.load', attributes: {} }, outcome: { outcome: 'completed', failed: false, attributes: {} }, timing }];
  await serve({ ...createNoopObservabilityPort({}), recordFinished }, async path => {
    for (const timing of [{ startedAt: Date.now(), durationMs: -1 }, { startedAt: Date.now(), durationMs: '5' }, { startedAt: null, durationMs: 5 }]) {
      expect((await post(path, event(timing))).status).toBe(400);
    }
    expect(recordFinished).not.toHaveBeenCalled();
    const before = Date.now();
    await post(path, event({ startedAt: 0, durationMs: 10 * 60 * 60 * 1000 }));
    const [stored] = recordFinished.mock.calls[0]!;
    expect(stored.durationMs).toBe(60 * 60 * 1000);
    expect(stored.startedAt).toBeGreaterThanOrEqual(before);
  });
});

it('accepts and keeps the frames of a page error from any engine', async () => {
  const reportError = vi.fn();
  const stacks = [
    'Error: boom\n    at new Editor (https://app.invalid/js/app.js:1:2)\n    at Proxy.run [as start] (https://app.invalid/js/app.js:3:4)\n    at blit (https://app.invalid/draw.wasm:wasm-function[123]:0x4a5b)',
    'render@https://app.invalid/js/app.js:1:2\n@https://app.invalid/js/app.js:3:4',
  ];
  await serve({ ...createNoopObservabilityPort({}), reportError }, async path => {
    const browser = createBrowserObservabilityPort({ path }, { fetch });
    for (const stack of stacks) browser.reportError({ error: Object.assign(new Error('boom'), { stack }), context: { operation: 'studio.render' } });
    await browser.flush();
    expect(browser.droppedCount()).toBe(0);
  });
  expect(reportError.mock.calls.map(([report]) => report.error.stack)).toEqual([
    'Error: boom\n    at new Editor (/app.js:1:2)\n    at Proxy.run [as start] (/app.js:3:4)\n    at blit (/draw.wasm:wasm-function[123]:0x4a5b)',
    'Error: boom\n    at render (/app.js:1:2)\n    at /app.js:3:4',
  ]);
});

it('records a failed call to a loopback address by its host and port', async () => {
  const app = express();
  const recordFinished = vi.fn();
  registerBrowserObservabilityRoute({
    app, path: '/telemetry', adapter: { originPolicy: { isSameOrigin: () => true } },
    observability: { ...createNoopObservabilityPort({}), recordFinished },
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>(resolve => server.once('listening', resolve));
    const path = `http://127.0.0.1:${(server.address() as AddressInfo).port}/telemetry`;
    const browser = createBrowserObservabilityPort({ path });
    browser.trackOutboundCall({ method: 'POST', url: 'http://127.0.0.1:4310/private' }).end({ error: new TypeError('Failed to fetch') });
    browser.trackOutboundCall({ method: 'POST', url: 'http://192.0.2.1:4310/private' }).end({ error: new TypeError('Failed to fetch') });
    await browser.flush();
    expect(recordFinished.mock.calls.map(([work]) => [work.name, work.attributes['error.type']])).toEqual([
      ['POST 127.0.0.1', '127.0.0.1: TypeError'], ['POST unknown', '[REDACTED:ipv4]: TypeError'],
    ]);
    expect(recordFinished.mock.calls[0]![0].attributes).toMatchObject({ 'server.address': '127.0.0.1', 'server.port': 4310 });
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
});
