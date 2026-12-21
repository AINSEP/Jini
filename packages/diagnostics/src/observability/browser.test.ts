import { expect, it, vi } from 'vitest';
import { browserObservabilityBatchBytes, browserObservabilityBatchSize, createBrowserObservabilityPort } from './browser.js';

it('drops the newest events at capacity and drains queued events in bounded batches', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  const outcomes = Array.from({ length: browserObservabilityBatchSize * 5 }, (_, index) =>
    browser.reportError({ error: 'failure ' + index, context: { operation: 'studio.save' } }));
  expect(outcomes.filter(Boolean)).toHaveLength(browserObservabilityBatchSize * 4);
  expect(outcomes.slice(-browserObservabilityBatchSize)).toEqual(Array(browserObservabilityBatchSize).fill(false));

  await browser.flush();
  expect(send).toHaveBeenCalledTimes(4);
  for (const [, request] of send.mock.calls) {
    expect(JSON.parse(String(request?.body))).toHaveLength(browserObservabilityBatchSize);
  }
});

it('splits batches at the UTF-8 byte limit without dropping events that fit alone', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  const attributes = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ['label' + i, '雪'.repeat(128)]));
  for (let i = 0; i < 6; i++) browser.metric({ name: 'studio.measurement', value: i }, { attributes });

  await browser.flush();
  const bodies = send.mock.calls.map(([, request]) => String(request?.body));
  expect(bodies).toHaveLength(2);
  for (const body of bodies) expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(browserObservabilityBatchBytes);
  expect(bodies.flatMap(body => JSON.parse(body).map((event: { input: { value: number } }) => event.input.value)))
    .toEqual([0, 1, 2, 3, 4, 5]);
});
