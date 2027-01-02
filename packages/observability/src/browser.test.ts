import { createHash, createHmac } from 'node:crypto';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { ObservabilityReader, ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import { batchCheck } from './routes/browser-events.js';
import { mountObservabilityRoutes } from './routes/index.js';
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
  expect(new Headers(send.mock.calls[0]?.[1]?.headers).get('x-jini-observability-dropped')).toBe(String(browserObservabilityBatchSize));
  for (const [, request] of send.mock.calls) {
    expect(JSON.parse(String(request?.body))).toHaveLength(browserObservabilityBatchSize);
  }
  // The first batch holds what survived, so it starts after the dropped events.
  expect(String(send.mock.calls[0]?.[1]?.body)).toContain('failure ' + browserObservabilityBatchSize + '"');
});

it('keeps crashes and failed jobs when the queue fills and delivers them before routine events', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  const capacity = browserObservabilityBatchSize * 4;
  for (let value = 0; value < capacity; value++) browser.metric({ name: 'queue.size', value });
  browser.reportError({ error: new Error('page crashed'), context: { operation: 'hydrate', origin: 'page' } });
  browser.recordFinished?.({ kind: 'job', name: 'build', startedAt: 100, durationMs: 10, outcome: 'failed', failed: true });
  browser.metric({ name: 'queue.size', value: capacity });

  await browser.flush();

  const delivered = send.mock.calls.flatMap(([, request]) => JSON.parse(String(request?.body)));
  expect(browser.droppedCount()).toBe(3);
  expect(delivered).toHaveLength(capacity);
  expect(delivered.slice(0, 3)).toMatchObject([
    { type: 'error', error: { message: 'page crashed' } },
    { type: 'finished', input: { kind: 'job', name: 'build' }, outcome: { failed: true } },
    { type: 'metric', input: { value: 3 } },
  ]);
  expect(delivered.at(-1)).toMatchObject({ type: 'metric', input: { value: capacity } });
});

it('discards routine telemetry when the queue holds only failures', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send });
  const capacity = browserObservabilityBatchSize * 4;
  for (let value = 0; value < capacity; value++) {
    browser.trackAgentRun({ runId: 'run-' + value }).end({ status: 'failed' });
  }
  browser.metric({ name: 'queue.size', value: capacity });

  await browser.flush();

  const delivered = send.mock.calls.flatMap(([, request]) => JSON.parse(String(request?.body)));
  expect(browser.droppedCount()).toBe(1);
  expect(delivered).toHaveLength(capacity);
  expect(delivered[0]).toMatchObject({ type: 'agent', input: { runId: 'run-0' } });
  expect(delivered.at(-1)).toMatchObject({ type: 'agent', input: { runId: 'run-' + (capacity - 1) } });
});

/** The real ingest route behind `fetch`. `refuse` answers as a server that is down would. */
function ingest(refuse: () => boolean = () => false) {
  const routes = new Map<string, ObservabilityRoute>();
  const errors: string[] = [];
  const losses: number[] = [];
  mountObservabilityRoutes({ host: { mount: route => { routes.set(route.id, route); } }, reader: {} as ObservabilityReader }, {
    origin: { originPolicy: { isSameOrigin: () => true } },
    ingest: {
      observability: { ...createNoopObservabilityPort({}), reportError: ({ error }) => { errors.push((error as Error).message); return true; } },
      signals: { record() {}, countLost: ({ count }) => { losses.push(count); } },
    },
  });
  const answers: number[] = [];
  const send: typeof fetch = async (input, init) => {
    const answer = refuse() ? new Response(null, { status: 503 })
      : await routes.get('browser_measurements')!.handler({ request: new Request(input, init), params: {} });
    answers.push(answer.status);
    return answer;
  };
  return { send, errors, losses, answers };
}

it('announces lost events until a real server has accepted the batch that says so', async () => {
  let down = true;
  const server = ingest(() => down);
  const browser = createBrowserObservabilityPort({ path: 'https://app.test/browser' }, { fetch: server.send });
  const fail = (message: string) => browser.reportError({ error: new Error(message), context: { operation: 'studio.save' } });
  fail('first');
  await browser.flush();
  // This batch carries the count of the first one and is refused as well.
  fail('second');
  await browser.flush();
  expect(server.losses).toEqual([]);
  down = false;
  fail('third');
  await browser.flush();
  fail('fourth');
  await browser.flush();
  expect(server.answers).toEqual([503, 503, 200, 200]);
  expect(server.errors).toEqual(['third', 'fourth']);
  // Both losses reach the server once, and are not repeated after it has accepted them.
  expect(server.losses).toEqual([2]);
  expect(browser.droppedCount()).toBe(2);
});

it('announces a loss once when several batches leave together as the page hides', async () => {
  let down = true;
  const server = ingest(() => down);
  const page = Object.assign(new EventTarget(), { document: { visibilityState: 'visible' } });
  const browser = createBrowserObservabilityPort({ path: 'https://app.test/browser' }, { fetch: server.send, page });
  browser.metric({ name: 'studio.measurement', value: 0 });
  await browser.flush();
  down = false;
  for (let value = 0; value < browserObservabilityBatchSize * 2; value++) browser.metric({ name: 'studio.measurement', value });
  page.dispatchEvent(new Event('pagehide'));
  await vi.waitFor(() => expect(server.answers).toEqual([503, 200, 200]));
  expect(server.losses).toEqual([1]);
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


it('keeps telemetry labels and measurements while protecting generic operation attributes', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const appName = 'telemetry';
  const browser = createBrowserObservabilityPort({ path: '/telemetry' }, { fetch: send, appName });
  const attributes = {
    conversationId: 'session-fixture', completionText: 'private', 'order.price': 21, contactEmail: 'private',
    'prompt.length': 8, input_tokens: 2, output_bytes: 3, text_length: 4,
    category: 'save', 'server.address': 'collector.example', prose: 'arbitrary words',
  };
  const key = createHash('sha256').update(JSON.stringify(['jini.sqlite-trace.conversation.v1', appName])).digest();
  const alias = `~${createHmac('sha256', key).update(attributes.conversationId).digest('base64url')}`;
  const accepted = { conversationId: alias, 'prompt.length': 8, input_tokens: 2, output_bytes: 3, text_length: 4,
    category: 'save', 'server.address': 'collector.example' };
  browser.trackOperation({ name: 'save', attributes }).end({ outcome: 'ok', failed: false, attributes });
  await browser.flush();
  const wire = JSON.parse(String(send.mock.calls[0]?.[1]?.body));
  expect(wire).toMatchObject([{ input: { attributes: accepted }, outcome: { attributes: accepted } }]);
  expect(wire[0].input.attributes).toEqual(accepted);

  wire[0].outcome.attributes = { ...attributes, rejected: { value: 'private' } };
  const batch = batchCheck(Date.now, appName)(wire, 'events');
  expect(batch).toMatchObject([{ outcome: { attributes: accepted } }]);
  expect(JSON.stringify(batch)).not.toContain('private');
  expect(JSON.stringify(batch)).not.toContain(attributes.conversationId);
  expect(warn.mock.calls.filter(([message, meta]) =>
    message === '[observability] Dropped an attribute.' && meta?.name === 'completionText')).toHaveLength(1);
  warn.mockRestore();
});

it('keeps numeric loopback origins parseable and reports only a host and safe failure reason', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/events' }, { fetch: send });
  const origin = 'http://127.0.0.1:8080';
  browser.trackOutboundCall({ method: 'GET', url: origin + '/private?key=hidden' }).end({ error: new TypeError('hidden') });
  await browser.flush();
  const body = String(send.mock.calls[0]?.[1]?.body);
  expect(body).not.toMatch(/hidden|private/);
  expect(JSON.parse(body)[0]).toMatchObject({ input: { url: origin }, outcome: { error: '127.0.0.1: TypeError' } });
});

it('still masks non-loopback addresses, exact secrets and URL details in failed calls', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  const browser = createBrowserObservabilityPort({ path: '/events' }, { fetch: send, exactSecrets: ['127.0.0.2'] });
  for (const host of ['api.example', '192.0.2.1', '127.0.0.2']) {
    browser.trackOutboundCall({ method: 'GET', url: 'https://user:hidden@' + host + '/private?token=hidden' }).end({ statusCode: 503 });
  }
  await browser.flush();
  const body = String(send.mock.calls[0]?.[1]?.body);
  expect(body).not.toMatch(/192\.0\.2\.1|127\.0\.0\.2|hidden|private/);
  expect(body).toContain('api.example: HTTP 503');
});
