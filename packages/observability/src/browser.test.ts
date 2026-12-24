import { expect, it, vi } from 'vitest';
import { browserObservabilityBatchBytes, browserObservabilityBatchSize, createBrowserObservabilityPort } from './browser.js';

it('drops the oldest events at capacity, counts them, and drains the rest in bounded batches', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  const outcomes = Array.from({ length: browserObservabilityBatchSize * 5 }, (_, index) =>
    browser.reportError({ error: 'failure ' + index, context: { operation: 'studio.save' } }));
  expect(outcomes.filter(Boolean)).toHaveLength(browserObservabilityBatchSize * 5);
  expect(browser.droppedCount()).toBe(browserObservabilityBatchSize);

  await browser.flush();
  expect(send).toHaveBeenCalledTimes(4);
  for (const [, request] of send.mock.calls) {
    expect(JSON.parse(String(request?.body))).toHaveLength(browserObservabilityBatchSize);
  }
  // The first batch holds what survived, so it starts after the dropped events.
  expect(String(send.mock.calls[0]?.[1]?.body)).toContain('failure ' + browserObservabilityBatchSize + '"');
});

it('sends queued events with keepalive as the page hides, and stops watching on dispose', () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const page = Object.assign(new EventTarget(), { document: { visibilityState: 'visible' } });
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send, page });
  browser.metric({ name: 'studio.measurement', value: 1 });
  page.dispatchEvent(new Event('visibilitychange'));
  expect(send).not.toHaveBeenCalled();
  page.document.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[1]?.keepalive).toBe(true);
  browser.dispose();
  browser.metric({ name: 'studio.measurement', value: 2 });
  page.dispatchEvent(new Event('pagehide'));
  expect(send).toHaveBeenCalledTimes(1);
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

it('sends agent run timing without a conversation identifier', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  browser.trackAgentRun({ runId: 'run-1' }, { conversationId: 'conversation-1', agentName: 'writer' })
    .end({ status: 'succeeded' });
  await browser.flush();
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject([{ options: { agentName: 'writer' } }]);
  expect(String(send.mock.calls[0]?.[1]?.body)).not.toContain('conversation-1');
});

it.each(['network', 'response'])('counts every event in a failed %s batch', async mode => {
  const send = vi.fn<typeof fetch>();
  if (mode === 'network') send.mockRejectedValue(new Error('offline'));
  else send.mockResolvedValue(new Response(null, { status: 503 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  for (let value = 0; value < 3; value++) browser.metric({ name: 'local.measurement', value });
  await browser.flush();
  expect(browser.droppedCount()).toBe(3);
});
