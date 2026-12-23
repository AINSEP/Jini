/** @file A page's error keeps who it is on the way to the server: name, code, causes and shown ID. */
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { ErrorReport, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createBrowserObservabilityPort } from '../../browser.js';
import { batchCheck } from '../browser-events.js';
import { deliverBatch } from '../browser-deliver.js';

const id = 'ERR-1a2b-3c4d-5e6f-7a8b';

async function sent(error: unknown, incidentId?: string) {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  browser.reportError({ error, context: { operation: 'save', ...(incidentId ? { incidentId } : {}) } });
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

it('refuses a chain deeper than the limit', () => {
  let error: Record<string, unknown> = { message: 'root' };
  for (let depth = 0; depth < 6; depth += 1) error = { message: 'wrapper', cause: error };
  expect(() => batchCheck(() => 0)([{ type: 'error', error, context: { operation: 'save' } }], 'events')).toThrow('causes');
});
