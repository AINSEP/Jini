/** @file A page's error keeps who it is on the way to the server: name, code, causes and shown ID. */
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { ErrorReport, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { redactThrownText } from '@jini-ai/core/redaction';
import { createBrowserObservabilityPort } from '../../browser.js';
import { rebuiltError } from '../../browser-error.js';
import { batchCheck } from '../browser-events.js';
import { deliverBatch } from '../browser-deliver.js';

const id = 'ERR-1a2b-3c4d-5e6f-7a8b';

async function sent(error: unknown, incidentId?: string) {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  browser.reportError({ error, context: { operation: 'save', attributes: { 'page.route': '/posts/:id' }, ...(incidentId ? { incidentId } : {}) } });
  await browser.flush();
  return JSON.parse(String(send.mock.calls[0]?.[1]?.body)) as unknown;
}

async function reported(batch: unknown): Promise<ErrorReport> {
  const reportError = vi.fn<(report: ErrorReport) => boolean>(() => true);
  await deliverBatch({ observability: { reportError } as unknown as ObservabilityPort, errorOrigin: 'page', now: () => 0 },
    batchCheck(() => 0)(batch, 'events'));
  return reportError.mock.calls[0]![0];
}

it('rebuilds the name, code, causes and grouped errors, from another window too', async () => {
  const cause = runInNewContext('Object.assign(new RangeError("too far"), { code: "E_RANGE" })') as unknown;
  const member = new TypeError('one of many');
  const error = Object.assign(new TypeError('save failed', { cause }), { code: 'E_SAVE', errors: [member] });
  const report = await reported(await sent(error));
  expect(report.context).toMatchObject({ origin: 'page', attributes: { 'page.route': '/posts/:id' } });
  expect(report.error).toMatchObject({
    name: 'TypeError', code: 'E_SAVE', message: 'save failed',
    cause: { name: 'RangeError', code: 'E_RANGE', message: 'too far', stack: expect.stringContaining('too far') },
    errors: [{ name: 'TypeError', message: 'one of many' }],
  });
});

it('keeps the ID the page showed, and never asks to replace a saved row', async () => {
  const report = await reported(await sent(new Error('boom'), id));
  expect(report.context).toMatchObject({ incidentId: id, keepExisting: true });
});

it.each(['ERR-0000-0000-0000-0000', 'not an id'])('does not use %s as an ID', async shown => {
  const report = await reported([{ type: 'error', error: { message: 'boom' }, context: { operation: 'save', incidentId: shown } }]);
  expect(report.context.incidentId).toMatch(/^ERR-/);
  expect(report.context.incidentId).not.toBe(shown);
});

it('cuts a chain at the limit, marks the saved report and keeps the rest of the batch', async () => {
  let error: Record<string, unknown> = { message: 'root', name: 'not a name', code: 7 };
  for (let depth = 0; depth < 7; depth += 1) error = { message: 'wrapper', cause: error };
  const reportError = vi.fn<(report: ErrorReport) => boolean>(() => true);
  const context = { operation: 'save' };
  const receipts = await deliverBatch({ observability: { reportError } as unknown as ObservabilityPort, errorOrigin: 'page', now: () => 0 },
    batchCheck(() => 0)([{ type: 'error', error, context }, { type: 'error', error: { message: 'next', name: 'no label' }, context }], 'events'));
  expect(receipts).toHaveLength(2);
  const [deep, next] = reportError.mock.calls.map(([report]) => report);
  let link = deep!.error as Error;
  let depth = 0;
  while (link.cause instanceof Error) { link = link.cause; depth += 1; }
  expect(depth).toBe(5);
  expect(deep!.context.attributes).toEqual({ 'error.causes_cut': 'true' });
  expect((next!.error as Error).name).toBe('Error');
  expect(next!.context.attributes).toEqual({});
});

it('cuts grouped errors at the total limit', () => {
  const errors = Array.from({ length: 12 }, (_, index) => ({ message: `member ${index}` }));
  const [event] = batchCheck(() => 0)([{ type: 'error', error: { message: 'many', errors }, context: { operation: 'save' } }], 'events');
  expect(event).toMatchObject({ error: { causesCut: true } });
  expect(event?.type === 'error' && event.error.errors).toHaveLength(8);
});

it('keeps no text from a sent stack that opens with more than the name and message', () => {
  const stack = 'Letter: ordinary words from a page: Delivery failed\n    at send (https://app.invalid/a.js:1:2)';
  const kept = redactThrownText({ error: rebuiltError({ name: 'Letter', message: 'Delivery failed', stack }) });
  expect(kept.stack).toBe('Error: Delivery failed\n    at send (https://app.invalid/a.js:1:2)');
});

it('exposes structured browser reasons and source frames without private text or directories', async () => {
  const cause = Object.assign(new RangeError('private detail'), { code: 'E_RANGE' });
  cause.stack = 'RangeError: private detail\n    at save (https://example.invalid/private/bundle.js?token=hidden:42:5)';
  const failure = new TypeError('private detail', { cause });
  failure.stack = 'TypeError: private detail\n    at render (file:///personal/folder/app.js:14:2)';
  const batch = await sent(failure);
  const { context } = await reported(batch);
  expect(context.browserReasons).toEqual([
    { errorType: 'TypeError', errorCode: null, locations: [{ functionName: 'render', file: 'app.js', line: 14 }] },
    { errorType: 'RangeError', errorCode: 'E_RANGE', locations: [{ functionName: 'save', file: 'bundle.js', line: 42 }] },
  ]);
  expect(JSON.stringify(batch)).not.toMatch(/personal|folder|hidden/);
  expect(JSON.stringify(context.browserReasons)).not.toMatch(/private|hidden|personal|folder/);
});
