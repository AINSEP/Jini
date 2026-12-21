import { expect, it, vi } from 'vitest';
import { browserObservabilityBatchSize, createBrowserObservabilityPort } from './browser.js';

it('drops the newest events at capacity and drains queued events in bounded batches', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  const outcomes = Array.from({ length: browserObservabilityBatchSize * 5 }, (_, index) =>
    browser.reportError({ error: 'failure ' + index, context: { operation: 'studio.save' } }));
  expect(outcomes.filter(Boolean)).toHaveLength(browserObservabilityBatchSize * 4);
  expect(outcomes.slice(-browserObservabilityBatchSize)).toEqual(Array(browserObservabilityBatchSize).fill(false));

  for (let i = 0; i < 4; i++) await browser.flush();
  expect(send).toHaveBeenCalledTimes(4);
  for (const [, request] of send.mock.calls) {
    expect(JSON.parse(String(request?.body))).toHaveLength(browserObservabilityBatchSize);
  }
});
