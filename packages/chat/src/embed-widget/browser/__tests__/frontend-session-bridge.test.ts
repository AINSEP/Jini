import { afterEach, expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { trackFetch } from '@jini-ai/observability';
import { createFrontendSessionBridge, openFetchFrontendStream } from '../frontend-session-bridge.js';
import type { PageDriver } from '@jini-ai/agentic';
import { createDriverPagePort } from '@jini-ai/agentic/dom';

afterEach(() => { vi.unstubAllGlobals(); });

it('observes one relay refusal and does not acknowledge the invocation', async () => {
  const events = new EventTarget();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 403 }));
  const end = vi.fn();
  const observability = { ...createNoopObservabilityPort({}),
    trackOutboundCall: vi.fn(() => ({ run: <T>(work: () => T): T => work(), end })) };
  const after = vi.fn();
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch,
    openStream: () => ({ addEventListener: events.addEventListener.bind(events) as EventSource['addEventListener'], close() {} }),
  }, { executors: { 'fixture.': async () => 'answer' }, onAfterResponse: after,
    trackFetch: send => trackFetch({ fetch: send, observability }) });
  const frame = (data: unknown) => events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  try {
    frame({ type: 'attached', sessionId: 's', bindToken: 'private-token' });
    await bridge.ready;
    frame({ type: 'invocation', invocationId: 'i', capabilityId: 'fixture.read', input: {} });
    await vi.waitFor(() => expect(end).toHaveBeenCalledExactlyOnceWith({ statusCode: 403 }));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new Headers(fetch.mock.calls[0]![1]?.headers).get('x-frontend-invocation-id')).toBe('i');
    expect(observability.trackOutboundCall).toHaveBeenCalledTimes(1);
    expect(after).not.toHaveBeenCalled();
  } finally { bridge.close(); }
});

function bridgeHarness() {
  const sources: Array<EventTarget & { close: ReturnType<typeof vi.fn> }> = [];
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: vi.fn() as typeof fetch,
    openStream: () => {
      const source = Object.assign(new EventTarget(), { close: vi.fn() });
      sources.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close: source.close };
    },
  });
  const frame = (index: number, data: unknown) => sources[index]!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  return { bridge, sources, frame };
}

it('sends the previous tab proof on reload and keeps the replacement out of the URL', async () => {
  const events = new EventTarget();
  const getItem = vi.fn(() => 'previous-token');
  const setItem = vi.fn();
  const removeItem = vi.fn();
  const getEntriesByType = vi.fn(() => [{ type: 'reload' }]);
  const browser = Object.assign(new EventTarget(), {
    sessionStorage: { getItem, setItem, removeItem }, performance: { getEntriesByType },
  });
  vi.stubGlobal('window', browser);
  const openStream = vi.fn((_request: { url: string; headers?: Record<string, string> }) => ({
    addEventListener: events.addEventListener.bind(events) as EventSource['addEventListener'], close() {},
  }));
  const args = { baseUrl: '', headers: () => ({ 'x-tab': 'tab-id' }), openStream };
  const reloaded = createFrontendSessionBridge(args);
  expect(openStream).toHaveBeenLastCalledWith({
    url: expect.stringContaining('/api/frontend-sessions/stream?'),
    headers: { 'x-tab': 'tab-id', 'x-frontend-bind-token': 'previous-token' },
  });
  expect(openStream.mock.calls[0]?.[0].url).not.toContain('previous-token');
  events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'attached', sessionId: 's', bindToken: 'replacement' }) }));
  await reloaded.ready;
  expect(removeItem).toHaveBeenCalledExactlyOnceWith('frontend-session:/api/frontend-sessions');
  expect(setItem).not.toHaveBeenCalled();
  browser.dispatchEvent(new Event('pagehide'));
  expect(setItem).toHaveBeenCalledExactlyOnceWith('frontend-session:/api/frontend-sessions', 'replacement');
  reloaded.close();

  getEntriesByType.mockReturnValue([{ type: 'navigate' }]);
  const newTab = createFrontendSessionBridge(args);
  expect(openStream).toHaveBeenLastCalledWith({ url: expect.stringContaining('/stream?'), headers: { 'x-tab': 'tab-id' } });
  expect(getItem).toHaveBeenCalledOnce();
  newTab.close();
});

it('park closes the stream and clears the token', async () => {
  vi.useFakeTimers();
  const { bridge, sources, frame } = bridgeHarness();
  try {
    frame(0, { type: 'attached', sessionId: 'old', bindToken: 'old-token' });
    await bridge.ready;
    sources[0]!.dispatchEvent(new MessageEvent('parked', { data: '{}' }));
    expect(sources[0]!.close).toHaveBeenCalledOnce();
    expect(bridge.bindToken()).toBeUndefined();
    // A delayed frame from the closed transport cannot restore a revoked token.
    frame(0, { type: 'attached', sessionId: 'late', bindToken: 'stale-token' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bridge.bindToken()).toBeUndefined();
    expect(sources).toHaveLength(1);
  } finally { bridge.close(); vi.useRealTimers(); }
});

it('rebind waits for a fresh attached frame after prior readiness', async () => {
  const { bridge, sources, frame } = bridgeHarness();
  try {
    frame(0, { type: 'attached', sessionId: 'old', bindToken: 'old-token' });
    await bridge.ready;
    sources[0]!.dispatchEvent(new Event('error'));
    const waiting = bridge.rebind({}, {});
    let settled = false;
    void waiting.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(sources[0]!.close).toHaveBeenCalledOnce();
    expect(sources).toHaveLength(2);
    frame(0, { type: 'attached', sessionId: 'late', bindToken: 'stale-token' });
    expect(bridge.bindToken()).toBeUndefined();
    frame(1, { type: 'attached', sessionId: 'new', bindToken: 'new-token' });
    await expect(waiting).resolves.toEqual({ sessionId: 'new', bindToken: 'new-token' });
    expect(bridge.bindToken()).toBe('new-token');
    await expect(bridge.ready).resolves.toEqual({ sessionId: 'old', bindToken: 'old-token' });
  } finally { bridge.close(); }
});

it('concurrent rebinds share one stream and Stop cancels only its own wait', async () => {
  const { bridge, sources, frame } = bridgeHarness();
  const stop = new AbortController();
  const stopped = bridge.rebind({ signal: stop.signal }, {});
  const rejected = expect(stopped).rejects.toThrow('stopped');
  const waiting = bridge.rebind({}, {});
  stop.abort(new Error('stopped'));
  await rejected;
  expect(sources).toHaveLength(1);
  frame(0, { type: 'attached', sessionId: 'new', bindToken: 'live' });
  await expect(waiting).resolves.toMatchObject({ bindToken: 'live' });
  await expect(bridge.rebind({}, {})).resolves.toMatchObject({ bindToken: 'live' });
  bridge.close();
  await expect(bridge.rebind({}, {})).rejects.toThrow(/closed/);
  expect(sources).toHaveLength(1);
});

it('a visibility suspension invalidates the token and retains transport ownership', async () => {
  const { bridge, sources, frame } = bridgeHarness();
  frame(0, { type: 'attached', sessionId: 'old', bindToken: 'old-token' });
  await bridge.ready;
  sources[0]!.dispatchEvent(new Event('suspended'));
  expect(bridge.bindToken()).toBeUndefined();
  expect(sources[0]!.close).not.toHaveBeenCalled();
  const waiting = bridge.rebind({}, {});
  expect(sources).toHaveLength(1);
  frame(0, { type: 'attached', sessionId: 'visible', bindToken: 'visible-token' });
  await expect(waiting).resolves.toMatchObject({ bindToken: 'visible-token' });
  bridge.close();
});

it('park aborts page work before a fresh attachment can execute it', async () => {
  const events: EventTarget[] = [];
  let approve!: (value: { confirmed: true }) => void;
  let approvalSignal: AbortSignal | undefined;
  const click = vi.fn(async () => {});
  const send = vi.fn(async () => new Response('{"settled":true}'));
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: send as typeof fetch,
    openStream: () => {
      const source = new EventTarget(); events.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close() {} };
    },
  }, { page: createDriverPagePort({ driver: { click } as unknown as PageDriver }), pageApproval: {
    isDirect: () => false,
    request: ({ signal }) => { approvalSignal = signal; return new Promise(resolve => { approve = resolve; }); },
  } });
  const frame = (index: number, data: unknown) => events[index]!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  frame(0, { type: 'attached', sessionId: 'old', bindToken: 'old-token' });
  await bridge.ready;
  frame(0, { type: 'invocation', invocationId: 'pending', capabilityId: 'page.click', input: { handle: 'save' } });
  await vi.waitFor(() => expect(approvalSignal).toBeDefined());
  events[0]!.dispatchEvent(new Event('parked'));
  expect(approvalSignal!.aborted).toBe(true);
  const waiting = bridge.rebind({}, {});
  frame(1, { type: 'attached', sessionId: 'fresh', bindToken: 'fresh-token' });
  await waiting;
  approve({ confirmed: true });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  // Drain the abandoned invocation's continuations; neither a click nor an answer may cross binds.
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(click).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  bridge.close();
});

it('park cannot acknowledge an old result into a fresh session', async () => {
  const events: EventTarget[] = [];
  let finish!: () => void;
  const preparing = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const send = vi.fn(async () => new Response('{"settled":true}'));
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: send as typeof fetch,
    openStream: () => {
      const source = new EventTarget(); events.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close() {} };
    },
  }, { executors: { 'fixture.': async () => 'old-result' }, onBeforeResponse: preparing });
  const frame = (index: number, data: unknown) => events[index]!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  frame(0, { type: 'attached', sessionId: 'old', bindToken: 'old-token' });
  await bridge.ready;
  frame(0, { type: 'invocation', invocationId: 'pending', capabilityId: 'fixture.read', input: {} });
  await vi.waitFor(() => expect(preparing).toHaveBeenCalledOnce());
  events[0]!.dispatchEvent(new Event('parked'));
  const waiting = bridge.rebind({}, {});
  frame(1, { type: 'attached', sessionId: 'fresh', bindToken: 'fresh-token' });
  await waiting;
  finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(send).not.toHaveBeenCalled();
  bridge.close();
});

it.each(['parked', 'error', 'close'])('%s rejects a pending current attachment wait', async kind => {
  const { bridge, sources } = bridgeHarness();
  // This surface never attached; observe ready only to prevent a refusal becoming unhandled.
  const waiting = bridge.rebind({}, {});
  const rejected = expect(waiting).rejects.toThrow(kind === 'close' ? 'the frontend bridge is closed' : kind === 'parked' ? 'the surface is parked' : 'the frontend stream failed');
  if (kind === 'close') bridge.close();
  else sources[0]!.dispatchEvent(new Event(kind));
  await rejected;
  expect(bridge.bindToken()).toBeUndefined();
  bridge.close();
});

it('a parked fetch stream stays closed without scheduling native reconnect', async () => {
  vi.useFakeTimers();
  let streamSignal: AbortSignal | undefined;
  const send = vi.fn<typeof fetch>(async (_url, init) => {
    streamSignal = init?.signal ?? undefined;
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"attached","sessionId":"s","bindToken":"old"}\n\nevent: parked\ndata: {}\n\n'));
      // Keep the server stream open: only delivery of parked may end this connection.
      streamSignal?.addEventListener('abort', () => controller.close(), { once: true });
    } }));
  });
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: send as typeof fetch,
    openStream: ({ url }) => openFetchFrontendStream({ url, headers: () => ({}) }, { fetch: send as typeof fetch }),
  });
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(streamSignal?.aborted).toBe(true);
    expect(send).toHaveBeenCalledOnce();
    expect(bridge.bindToken()).toBeUndefined();
  } finally { bridge.close(); vi.useRealTimers(); }
});

it('fetch transport retains existing named application frames as messages', async () => {
  const send = vi.fn(async () => new Response('event: attached\ndata: {"type":"attached","sessionId":"s","bindToken":"live"}\n\n'));
  const stream = openFetchFrontendStream({ url: '/stream', headers: () => ({}) }, { fetch: send as typeof fetch });
  const frames: string[] = [];
  stream.addEventListener('message', event => frames.push((event as MessageEvent<string>).data));
  try {
    await vi.waitFor(() => expect(frames).toEqual(['{"type":"attached","sessionId":"s","bindToken":"live"}']));
  } finally { stream.close(); }
});

it('retains the published stream fetch default for hosts upgrading within 0.6.x', async () => {
  const send = vi.fn<typeof fetch>(async () => new Response('', { status: 429 }));
  vi.stubGlobal('fetch', send);
  // Deliberately omit injection only in compatibility tests; production hosts inject it.
  const stream = openFetchFrontendStream({ url: '/stream', headers: () => ({ 'x-tab': 'credential' }) });
  try {
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledWith('/stream', expect.objectContaining({ headers: { 'x-tab': 'credential' }, signal: expect.any(AbortSignal) }));
  } finally { stream.close(); }
});

it('fetch streams back off transient failures and stop on 429', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => new Response('', { status: 503 }));
  const stream = openFetchFrontendStream({ url: '/stream', headers: () => ({}) }, { fetch: send as typeof fetch });
  try {
    await vi.advanceTimersByTimeAsync(0); expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000); expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999); expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); expect(send).toHaveBeenCalledTimes(3);
    stream.close();
    const limited = vi.fn(async () => new Response('', { status: 429 }));
    const stopped = openFetchFrontendStream({ url: '/stream', headers: () => ({}) }, { fetch: limited as typeof fetch });
    await vi.advanceTimersByTimeAsync(60_000); expect(limited).toHaveBeenCalledTimes(1);
    stopped.close();
  } finally { stream.close(); vi.useRealTimers(); }
});

it('both widget hosts use explicit claims, header authentication, live tokens and ordered acknowledgement', async () => {
  const events = new EventTarget(); const calls: { url: string; init: RequestInit }[] = []; const order: string[] = [];
  let opened = '';
  const bridge = createFrontendSessionBridge({ baseUrl: '', endpointPrefix: '/public/frontend', headers: () => ({ 'x-tab': 'credential' }),
    openStream: ({ url, headers }) => { opened = url; expect(headers).toEqual({ 'x-tab': 'credential' }); return { addEventListener: events.addEventListener.bind(events) as EventSource['addEventListener'], close() {} }; },
    fetch: vi.fn(async (url, init) => { calls.push({ url: String(url), init: init! }); order.push('acknowledged'); return new Response('{"settled":true}'); }) as typeof fetch,
  }, { capabilityIds: ['page.click'], page: createDriverPagePort({ driver: {
    findElements: async () => [{ handle: 'menu', label: 'Menu', labelTruncated: false }], listPages: async () => [],
    click: async () => { order.push('clicked'); }, scrollTo: async () => {},
  } as unknown as PageDriver }),
    onBeforeResponse: () => { order.push('persisted'); }, onAfterResponse: () => { order.push('after'); },
  });
  expect(opened).toBe('/public/frontend/stream?capability=page.click');
  const frame = (data: unknown) => events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  frame({ type: 'attached', sessionId: 's', bindToken: 'one' }); await bridge.ready;
  frame({ type: 'attached', sessionId: 's2', bindToken: 'two' });
  frame({ type: 'invocation', invocationId: 'i', capabilityId: 'page.click', input: { handle: 'menu' } });
  await vi.waitFor(() => expect(order).toEqual(['clicked', 'persisted', 'acknowledged', 'after']));
  expect(calls[0]!.url).toBe('/public/frontend/s2/responses');
  expect(calls[0]!.init.headers).toMatchObject({ 'x-tab': 'credential', 'x-frontend-bind-token': 'two' });
  frame({ type: 'invocation', invocationId: 'i', capabilityId: 'page.click', input: { handle: 'menu' } });
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  expect(order.filter(item => item === 'clicked')).toHaveLength(1);
  events.dispatchEvent(new Event('error')); expect(bridge.bindToken()).toBeUndefined(); bridge.close();
});

it('a header callback that closes the bridge while a response is built never sends the dead bind token', async () => {
  // The host's header provider runs inside the response request; a host that tears the surface
  // down there (say, its visitor session just ended) must not leak the token it held a moment ago.
  const events = new EventTarget(); const calls: { url: string; init: RequestInit }[] = [];
  let headerCalls = 0;
  const bridge = createFrontendSessionBridge({ baseUrl: '', endpointPrefix: '/public/frontend',
    headers: () => { headerCalls += 1; if (headerCalls === 2) bridge.close(); return { 'x-tab': 'credential' }; },
    openStream: () => ({ addEventListener: events.addEventListener.bind(events) as EventSource['addEventListener'], close() {} }),
    fetch: vi.fn(async (url, init) => { calls.push({ url: String(url), init: init! }); return new Response('{"settled":true}'); }) as typeof fetch,
  }, { capabilityIds: ['page.click'], page: createDriverPagePort({ driver: {
    findElements: async () => [{ handle: 'menu', label: 'Menu', labelTruncated: false }], listPages: async () => [],
    click: async () => {}, scrollTo: async () => {},
  } as unknown as PageDriver }) });
  const frame = (data: unknown) => events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  frame({ type: 'attached', sessionId: 's', bindToken: 'live-one' }); await bridge.ready;
  frame({ type: 'invocation', invocationId: 'i', capabilityId: 'page.click', input: { handle: 'menu' } });
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]!.url).toBe('/public/frontend/s/responses');
  expect(calls[0]!.init.headers).toEqual({ 'content-type': 'application/json', 'x-tab': 'credential', 'x-frontend-bind-token': '' });
  expect(bridge.bindToken()).toBeUndefined();
});

it('oversized output sends valid refusal JSON and cannot trigger an accepted terminal effect', async () => {
  const events = new EventTarget(); const after = vi.fn(); const error = vi.fn();
  const bodies: string[] = [];
  const bridge = createFrontendSessionBridge({ baseUrl: '', headers: () => ({ 'x-tab': 'credential' }),
    openStream: () => ({ addEventListener: events.addEventListener.bind(events) as EventSource['addEventListener'], close() {} }),
    fetch: vi.fn(async (_url, init) => { bodies.push(String(init!.body)); return new Response('{"settled":true}'); }) as typeof fetch,
  }, { capabilityIds: ['fixture.read'], executors: { 'fixture.': async () => 'x'.repeat(1000) }, maxResponseBytes: 180,
    onAfterResponse: after, onError: error });
  const frame = (data: unknown) => events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  frame({ type: 'attached', sessionId: 's', bindToken: 'one' }); await bridge.ready;
  frame({ type: 'invocation', invocationId: 'large', capabilityId: 'fixture.read', input: {} });
  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
  expect(JSON.parse(bodies[0]!)).toMatchObject({ invocationId: 'large', ok: false });
  expect(new TextEncoder().encode(bodies[0]!).length).toBeLessThanOrEqual(180);
  expect(after).not.toHaveBeenCalled(); bridge.close();
});

function runInvocationHarness({ begin, execute }: {
  begin: (required: { runId: string; invocationId: string; signal: AbortSignal }) => Promise<boolean>;
  execute: () => Promise<unknown>;
}) {
  const sources: EventTarget[] = [];
  const send = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('{"settled":true}'));
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: send as typeof fetch,
    openStream: () => {
      const source = new EventTarget(); sources.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close() {} };
    },
  }, { page: { capabilityIds: ['page.click'], execute: vi.fn(execute) }, runInvocations: { begin } });
  const frame = (data: unknown) => sources[0]!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  frame({ type: 'attached', sessionId: 'session', bindToken: 'token' });
  return { bridge, send, frame };
}

it('an AG-UI page action begins before the driver and acknowledges its own invocation', async () => {
  const order: string[] = [];
  let allow!: (begun: boolean) => void;
  const begin = vi.fn((_claim: { runId: string; invocationId: string; signal: AbortSignal }) => { order.push('begin'); return new Promise<boolean>(resolve => { allow = resolve; }); });
  const { bridge, send } = runInvocationHarness({ begin, execute: async () => { order.push('driver'); return 'clicked'; } });
  await bridge.ready;
  // The host projected AG-UI tool call "model-call" into the registry-minted invocation id; only the latter is a claim.
  bridge.acceptRunInvocation!({ runId: 'run', action: { invocationId: 'invocation-1', capabilityId: 'page.click', input: { handle: 'save' } } });
  await vi.waitFor(() => expect(begin).toHaveBeenCalledOnce());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(order, 'Nothing runs while begin is unanswered').toEqual(['begin']);
  allow(true);
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(order).toEqual(['begin', 'driver']);
  expect(begin.mock.calls[0]![0]).toMatchObject({ runId: 'run', invocationId: 'invocation-1' });
  expect(begin.mock.calls[0]![0].signal).toBeInstanceOf(AbortSignal);
  expect(String(send.mock.calls[0]![0])).toBe('/api/frontend-sessions/session/responses');
  expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toEqual({ invocationId: 'invocation-1', ok: true, output: 'clicked' });
  bridge.close();
});

it('refused begin never enters the page driver', async () => {
  const execute = vi.fn(async () => 'clicked');
  const answers = [false, true];
  let claimed!: () => void;
  const begin = vi.fn(async () => {
    const begun = answers.shift()!;
    if (begun) await new Promise<void>(resolve => { claimed = resolve; });
    return begun;
  });
  const { bridge, send, frame } = runInvocationHarness({ begin, execute });
  await bridge.ready;
  bridge.acceptRunInvocation!({ runId: 'run', action: { invocationId: 'invocation-1', capabilityId: 'page.click', input: {} } });
  await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
  bridge.acceptRunInvocation!({ runId: 'run', action: { invocationId: 'invocation-2', capabilityId: 'page.click', input: {} } });
  await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(2));
  frame({ type: 'cancelled', invocationId: 'invocation-2' });
  claimed();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(execute, 'Neither a refused claim nor one cancelled while claiming reaches the driver').not.toHaveBeenCalled();
  expect(send, 'An unpermitted invocation has nothing to acknowledge').not.toHaveBeenCalled();

  const unclaimed = createFrontendSessionBridge({ baseUrl: '', fetch: send as typeof fetch, openStream: () => ({ addEventListener() {}, close() {} }) });
  expect(() => unclaimed.acceptRunInvocation!({ runId: 'run', action: { invocationId: 'i', capabilityId: 'page.click', input: {} } })).toThrow('needs an injected begin');
  unclaimed.close();
  bridge.close();
});

function pageBridgeHarness(options: Parameters<typeof createFrontendSessionBridge>[1], send: (url: string | URL | Request, init?: RequestInit) => Promise<Response>) {
  const sources: EventTarget[] = [];
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: vi.fn(send) as typeof fetch,
    openStream: () => {
      const source = new EventTarget(); sources.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close() {} };
    },
  }, options);
  const frame = (data: unknown) => sources[0]!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  frame({ type: 'attached', sessionId: 'session', bindToken: 'token' });
  return { bridge, frame };
}

it('a claim that throws is reported to the host and never enters the page driver', async () => {
  const claimFailure = new Error('claim store offline');
  const execute = vi.fn(async () => 'clicked');
  const onError = vi.fn();
  const bodies: unknown[] = [];
  const { bridge } = pageBridgeHarness({ page: { capabilityIds: ['page.click'], execute }, onError,
    runInvocations: { begin: async () => { throw claimFailure; } } },
  async (_url, init) => { bodies.push(JSON.parse(String(init!.body))); return new Response('{"settled":true}'); });
  await bridge.ready;
  bridge.acceptRunInvocation!({ runId: 'run', action: { invocationId: 'invocation-1', capabilityId: 'page.click', input: { handle: 'save' } } });
  await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(onError).toHaveBeenCalledWith(claimFailure);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(execute).not.toHaveBeenCalled();
  expect(bodies, 'An unclaimed invocation has nothing to acknowledge').toEqual([]);
  bridge.close();
});

it('the page driver receives the host-prepared input instead of the relayed envelope', async () => {
  const execute = vi.fn(async (_args: { capabilityId: string; input: Record<string, unknown> }) => 'clicked');
  const prepared: unknown[] = [];
  const bodies: unknown[] = [];
  const { bridge, frame } = pageBridgeHarness({ page: { capabilityIds: ['page.click'], execute },
    preparePageInput: ({ action }) => { prepared.push(action.input); return { handle: 'checked-save' }; } },
  async (_url, init) => { bodies.push(JSON.parse(String(init!.body))); return new Response('{"settled":true}'); });
  await bridge.ready;
  frame({ type: 'invocation', invocationId: 'invocation-1', capabilityId: 'page.click', input: { handle: 'save', envelope: 7 } });
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  expect(prepared).toEqual([{ handle: 'save', envelope: 7 }]);
  expect(execute).toHaveBeenCalledOnce();
  expect(execute.mock.calls[0]![0]).toEqual({ capabilityId: 'page.click', input: { handle: 'checked-save' } });
  expect(bodies).toEqual([{ invocationId: 'invocation-1', ok: true, output: 'clicked' }]);
  bridge.close();
});

it('queues claimed navigation verbs with page context and preserves typed refusals in the relay output', async () => {
  let resolve!: (output: unknown) => void;
  const promise = new Promise<unknown>(done => { resolve = done; });
  const refusal = { ok: false, error: { code: 'unknown_item', reason: 'That item is not available.', validIds: ['r1'] } };
  const execute = vi.fn(async ({ capabilityId }: { capabilityId: string }) => capabilityId === 'navigation.open' ? promise : { route: '/records' });
  const preparePageInput = vi.fn(({ action }: { action: { input: Record<string, unknown> } }) => action.input);
  const bodies: unknown[] = [];
  const { bridge, frame } = pageBridgeHarness({ page: { capabilityIds: ['navigation.open', 'page.context'], execute }, preparePageInput },
    async (_url, init) => { bodies.push(JSON.parse(String(init!.body))); return new Response('{"settled":true}'); });
  try {
    await bridge.ready;
    frame({ type: 'invocation', invocationId: 'open', capabilityId: 'navigation.open', input: { page: 'records', item: 'missing' } });
    frame({ type: 'invocation', invocationId: 'read', capabilityId: 'page.context', input: {} });
    await vi.waitFor(() => expect(execute).toHaveBeenCalled());
    expect(execute.mock.calls.map(([args]) => args.capabilityId)).toEqual(['navigation.open']);
    expect(preparePageInput).toHaveBeenCalledTimes(1);
    resolve(refusal);
    await vi.waitFor(() => expect(bodies).toEqual([
      { invocationId: 'open', ok: true, output: refusal },
      { invocationId: 'read', ok: true, output: { route: '/records' } },
    ]));
  } finally {
    resolve(refusal);
    bridge.close();
  }
});

it('a cancel that lands while the approval decision is being reported leaves the page untouched', async () => {
  const execute = vi.fn(async () => 'clicked');
  const onError = vi.fn();
  const bodies: Array<Record<string, unknown>> = [];
  let releaseDecision!: () => void;
  const { bridge, frame } = pageBridgeHarness({ page: { capabilityIds: ['page.click'], execute }, onError,
    pageApproval: { isDirect: () => false, request: async () => ({ confirmed: true }) } },
  async (_url, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    bodies.push(body);
    if (JSON.stringify(body).includes('execution-started')) await new Promise<void>(resolve => { releaseDecision = resolve; });
    return new Response('{"settled":true}');
  });
  await bridge.ready;
  frame({ type: 'invocation', invocationId: 'invocation-1', capabilityId: 'page.click', input: { handle: 'delete' } });
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(JSON.stringify(bodies[1])).toContain('approved');
  frame({ type: 'cancelled', invocationId: 'invocation-1' });
  releaseDecision();
  await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect((onError.mock.calls[0]![0] as Error).name).toBe('AbortError');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(execute, 'An approved action cancelled before it ran is never executed').not.toHaveBeenCalled();
  expect(bodies, 'No success is reported for work that did not run').toHaveLength(2);
  bridge.close();
});

it('a reopen that throws rejects the rebind and retires run work claimed while detached', async () => {
  const sources: EventTarget[] = [];
  const reopenFailure = new Error('stream refused');
  let opens = 0;
  let claimSignal: AbortSignal | undefined;
  let allowClaim!: (begun: boolean) => void;
  const execute = vi.fn(async () => 'clicked');
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: vi.fn(async () => new Response('{"settled":true}')) as typeof fetch,
    openStream: () => {
      opens += 1;
      if (opens > 1) throw reopenFailure;
      const source = new EventTarget(); sources.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close() {} };
    },
  }, { page: { capabilityIds: ['page.click'], execute }, onError: () => {}, runInvocations: { begin: ({ signal }) => {
    claimSignal = signal; return new Promise<boolean>(resolve => { allowClaim = resolve; });
  } } });
  sources[0]!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'attached', sessionId: 'session', bindToken: 'token' }) }));
  await bridge.ready;
  sources[0]!.dispatchEvent(new Event('error'));
  bridge.acceptRunInvocation!({ runId: 'run', action: { invocationId: 'invocation-1', capabilityId: 'page.click', input: {} } });
  await vi.waitFor(() => expect(claimSignal).toBeDefined());
  expect(claimSignal!.aborted).toBe(false);
  await expect(bridge.rebind({}, {})).rejects.toBe(reopenFailure);
  expect(opens).toBe(2);
  expect(claimSignal!.aborted, 'The failed reopen invalidates the session, so the claim is retired').toBe(true);
  allowClaim(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(execute).not.toHaveBeenCalled();
  expect(bridge.bindToken()).toBeUndefined();
  bridge.close();
});

it('closes the attachment whose answer was forbidden, so the waiting call ends, then attaches again', async () => {
  const { bridge, sources, frame } = forbiddenHarness();
  try {
    frame(0, { type: 'attached', sessionId: 's', bindToken: 'token' });
    await bridge.ready;
    frame(0, { type: 'invocation', invocationId: 'i', capabilityId: 'fixture.read', input: {} });
    await vi.waitFor(() => expect(sources).toHaveLength(2));
    expect(sources[0]!.close).toHaveBeenCalledTimes(1);
    expect(bridge.bindToken()).toBeUndefined();
  } finally { bridge.close(); }
});

function forbiddenHarness() {
  const sources: Array<EventTarget & { close: ReturnType<typeof vi.fn> }> = [];
  const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: vi.fn<typeof fetch>(async () => new Response(null, { status: 403 })),
    openStream: () => {
      const source = Object.assign(new EventTarget(), { close: vi.fn() });
      sources.push(source);
      return { addEventListener: source.addEventListener.bind(source) as EventSource['addEventListener'], close: source.close };
    },
  }, { executors: { 'fixture.': async () => 'answer' }, onError: () => {} });
  const frame = (index: number, data: unknown) => sources[index]!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  return { bridge, sources, frame };
}
