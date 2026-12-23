import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFrontendSessionBridge } from '../../../embed-widget/browser/frontend-session-bridge.js';
import type { PageDriver } from '@jini-ai/agentic';
import { createDriverPagePort } from '@jini-ai/agentic/dom';

/**
 * The browser half of agent control, against a scripted daemon.
 *
 * Everything interesting here is about what happens when the connection misbehaves — a reattach,
 * a redelivered invocation, a frame the daemon has not taught this build about. None of that is
 * observable from the happy path, and all of it decides whether a real page ends up double-clicking
 * a button or silently unreachable.
 */

/** Stands in for the browser's own EventSource, so a test can deliver frames on demand. */
class FakeEventSource {
  static last: FakeEventSource | undefined;
  static opened: string[] = [];
  readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  closed = false;

  constructor(readonly url: string) {
    FakeEventSource.last = this;
    FakeEventSource.opened.push(url);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  close(): void {
    this.closed = true;
  }

  /** Delivers one server-sent frame. */
  emit(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const listener of this.listeners.get('message') ?? []) listener({ data });
  }

  fail(event: unknown = new Error('stream down')): void {
    for (const listener of this.listeners.get('error') ?? []) listener(event);
  }
}

let fetchMock: ReturnType<typeof vi.fn>;

/** Every response body this suite POSTs back, in order. */
function postedBodies(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls.map(([, init]) =>
    JSON.parse((init as RequestInit).body as string) as Record<string, unknown>);
}

function createDriver(overrides: Partial<PageDriver> = {}): PageDriver {
  return {
    findElements: vi.fn(async () => [
      { handle: 'save-button', role: 'button' as const, label: 'Save', labelTruncated: false, page: 'home' },
    ]),
    listPages: vi.fn(async () => [{ id: 'home', label: 'Home' }]),
    selectOption: vi.fn(async () => undefined),
    describeField: vi.fn(async () => null),
    highlight: vi.fn(async () => undefined),
    scrollTo: vi.fn(async () => undefined),
    click: vi.fn(async () => undefined),
    fill: vi.fn(async () => undefined),
    navigate: vi.fn(async () => undefined),
    ...overrides,
  };
}

/** Lets the bridge's own promise chains run to completion. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  FakeEventSource.last = undefined;
  FakeEventSource.opened = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('capability claims', () => {
  it('claims only the chat verbs for a surface with no page driver', () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    const url = FakeEventSource.opened[0] ?? '';
    expect(url).toContain('capability=chat.send_message');
    expect(url).not.toContain('capability=page.click');
  });

  it('claims the page verbs once a driver is wired', () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }) });
    expect(FakeEventSource.opened[0]).toContain('capability=page.click');
  });

  it('claims a product prefix so a consumer can expose verbs the engine never heard of', () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { executors: { 'cms.': async () => undefined } });
    expect(FakeEventSource.opened[0]).toContain(`capability=${encodeURIComponent('cms.')}`);
  });

  it('connects to a host-supplied origin when given one', () => {
    createFrontendSessionBridge({ baseUrl: 'http://daemon.test:4317', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, {  });
    expect(FakeEventSource.opened[0]).toMatch(/^http:\/\/daemon\.test:4317\/api\/frontend-sessions\/stream\?/);
  });
});

describe('attachment', () => {
  it('resolves ready with the first attachment', async () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    await expect(bridge.ready).resolves.toEqual({ sessionId: 's1', bindToken: 't1' });
  });

  it('reports no bind token before the daemon has attached the surface', () => {
    expect(createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }).bindToken()).toBeUndefined();
  });

  it('replaces the bind token on every reattach, because a stale one binds nothing', async () => {
    // Each attachment replaces the token. A host that captured `ready`'s token would keep sending
    // the pre-reconnect one, and every later run would fail to bind with nothing to see in the UI.
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    expect(bridge.bindToken()).toBe('t1');

    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's2', bindToken: 't2' });
    expect(bridge.bindToken()).toBe('t2');
    // `ready` is a one-shot "is it live" signal and deliberately keeps its original value.
    await expect(bridge.ready).resolves.toMatchObject({ bindToken: 't1' });
  });

  it('answers to the session it is currently attached as, not the one it first attached as', async () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's2', bindToken: 't2' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/api/frontend-sessions/s2/responses');
  });

  it('rejects ready when the daemon refuses the surface outright', async () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'error', message: 'capability not permitted' });
    await expect(bridge.ready).rejects.toThrow('capability not permitted');
  });

  it('drops the bind token the moment the stream errors, because the daemon already has', async () => {
    // The registry deletes a session's token as soon as its connection goes; keeping it here
    // until the next `attached` frame leaves a gap where a run binds to a surface that is gone.
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.fail();
    expect(bridge.bindToken()).toBeUndefined();
    await expect(bridge.bridgeAccess.respondSuccess('i1', {})).rejects.toThrow(/not attached yet/);
  });

  it('picks the new token up when the host rebinds after a failure', async () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.fail();
    const waiting = bridge.rebind({}, {});
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's2', bindToken: 't2' });
    await waiting;
    expect(bridge.bindToken()).toBe('t2');
    bridge.close();
  });

  it('surrenders its bind token when closed, so a torn-down surface cannot strand a run', () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    bridge.close();
    expect(bridge.bindToken()).toBeUndefined();
    expect(FakeEventSource.last?.closed).toBe(true);
  });
});

describe('routing invocations', () => {
  it('runs a page verb through the driver and answers with its result', async () => {
    const driver = createDriver();
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver }) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();

    expect(driver.click).toHaveBeenCalledWith({ handle: 'save-button' });
    expect(postedBodies()[0]).toMatchObject({ invocationId: 'i1', ok: true, output: { clicked: 'save-button' } });
    void bridge;
  });

  it('hands chat verbs to the pane instead of serving them here', async () => {
    const seen: string[] = [];
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }) });
    bridge.bridgeAccess.subscribe((action) => seen.push(action.capabilityId));
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'chat.set_draft', input: { text: 'hi' } });
    await flush();

    expect(seen).toEqual(['chat.set_draft']);
    // The pane answers it; the bridge must not have answered on its behalf.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops delivering to a pane that unsubscribed', async () => {
    const seen: string[] = [];
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    bridge.bridgeAccess.subscribe((action) => seen.push(action.capabilityId))();
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'chat.set_draft', input: {} });
    await flush();
    expect(seen).toEqual([]);
  });

  it('routes a product capability to the executor registered for its prefix', async () => {
    const cms = vi.fn(async () => ({ published: true }));
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { executors: { 'cms.': cms } });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'cms.publish', input: { id: 7 } });
    await flush();

    expect(cms).toHaveBeenCalledWith('cms.publish', { id: 7 }, { signal: expect.any(AbortSignal) });
    expect(postedBodies()[0]).toMatchObject({ ok: true, output: { published: true } });
  });

  it('refuses by name when nothing on the page serves the capability', async () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'cms.publish', input: {} });
    await flush();
    expect(postedBodies()[0]).toMatchObject({ ok: false, message: 'nothing on this page serves "cms.publish"' });
  });

  it('reports a refusal from the executor rather than swallowing it', async () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: {} });
    await flush();
    // Substring, not exact-equality: `executePageCapability` now appends the capability's input
    // schema to a validation-error message (ai-control-plane.md §29.4's "schema-on-error"), so the
    // real refusal text is longer than this test's original snapshot — the intent here is "the
    // executor's refusal propagates unmodified", not "the message never changes shape".
    expect(postedBodies()[0]).toMatchObject({ ok: false, message: expect.stringContaining('page.click: "handle" is required') });
    void bridge;
  });

  it('defaults a missing input to an empty object rather than failing on the frame', async () => {
    const driver = createDriver();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver }) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.find_elements' });
    await flush();
    expect(driver.findElements).toHaveBeenCalledWith({}, {});
  });

  it('announces every invocation before running it, which is what a user sees as an activity trail', async () => {
    const onInvocation = vi.fn();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }), onInvocation });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();
    expect(onInvocation).toHaveBeenCalledWith({ invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } });
  });
});

describe('replay suppression', () => {
  it('never runs the same invocation twice, because a button is not idempotent', async () => {
    // The daemon redelivers when an answer never arrived. The click already happened.
    const driver = createDriver();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver }) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    const frame = { type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } };
    FakeEventSource.last?.emit(frame);
    await flush();
    FakeEventSource.last?.emit(frame);
    await flush();

    expect(driver.click).toHaveBeenCalledTimes(1);
    expect(postedBodies()[1]).toMatchObject({ ok: false, message: 'already executed on this surface' });
  });

  it('does not announce a redelivery as a fresh action', async () => {
    const onInvocation = vi.fn();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }), onInvocation });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    const frame = { type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } };
    FakeEventSource.last?.emit(frame);
    FakeEventSource.last?.emit(frame);
    await flush();
    expect(onInvocation).toHaveBeenCalledTimes(1);
  });

  it('forgets the oldest ids rather than growing without bound on a long-lived tab', async () => {
    const driver = createDriver();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver }) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    for (let index = 0; index < 300; index += 1) {
      FakeEventSource.last?.emit({ type: 'invocation', invocationId: `i${index}`, capabilityId: 'page.click', input: { handle: 'save-button' } });
    }
    await flush();
    // The very first id has aged out, so its redelivery runs again — the deliberate trade for a
    // bounded set. Recent ids, which are the ones a retry actually concerns, are still protected.
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i0', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();
    expect(driver.click).toHaveBeenCalledTimes(301);

    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i299', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();
    expect(driver.click).toHaveBeenCalledTimes(301);
  });
});

describe('malformed and unexpected frames', () => {
  it('reports unparseable data instead of throwing inside the event listener', () => {
    const onError = vi.fn();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { onError });
    FakeEventSource.last?.emit('not json');
    expect(onError).toHaveBeenCalledOnce();
  });

  it('reports a bare JSON null frame through onError, rather than throwing inside the event listener', () => {
    // `JSON.parse('null')` is valid JSON and returns `null` without throwing, so the try/catch
    // around the parse never runs — the very next `frame['type']` read then threw a raw TypeError
    // outside any catch, bypassing onError entirely. `null` is not "unparseable"; it parses fine
    // and is simply not the object shape every frame handler after it assumes.
    const onError = vi.fn();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { onError });
    expect(() => FakeEventSource.last?.emit('null')).not.toThrow();
    expect(onError).toHaveBeenCalledOnce();
  });

  it('ignores a frame type this build has never heard of, so the daemon can grow its vocabulary', async () => {
    const onError = vi.fn();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }), onError });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'heartbeat', at: 1 });
    await flush();
    expect(onError).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops an invocation frame missing invocationId instead of colliding under the string "undefined"', async () => {
    // `String(undefined)` produces the literal string `"undefined"`, indistinguishable from a
    // second frame that also omits the field -- the replay-dedupe set then wrongly refused the
    // second as "already executed" when it never ran. Both malformed frames must now be dropped
    // via onError instead, and neither may reach the driver.
    const driver = createDriver();
    const onError = vi.fn();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver }), onError });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', capabilityId: 'page.click', input: { handle: 'a' } });
    await flush();
    FakeEventSource.last?.emit({ type: 'invocation', capabilityId: 'page.click', input: { handle: 'b' } });
    await flush();
    expect(driver.click).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('reports a stream error to the host', () => {
    const onError = vi.fn();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { onError });
    FakeEventSource.last?.fail();
    expect(onError).toHaveBeenCalledOnce();
  });

  it('tolerates a stream error with no host listener at all', () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    expect(() => FakeEventSource.last?.fail()).not.toThrow();
  });
});

describe('answering the daemon', () => {
  it('refuses to answer before the surface has attached, rather than posting to no session', async () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    await expect(bridge.bridgeAccess.respondSuccess('i1', {})).rejects.toThrow(/not attached yet/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports the status when the daemon rejects an answer', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 410 });
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    await expect(bridge.bridgeAccess.respondError('i1', 'nope')).rejects.toThrow(/answering "i1" failed: 410/);
  });

  it('routes a failed answer to onError rather than leaving an unhandled rejection', async () => {
    const onError = vi.fn();
    fetchMock.mockRejectedValue(new Error('offline'));
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }), onError });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();
    expect(onError).toHaveBeenCalled();
  });

  it('swallows a failed answer when the host registered no error sink', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await expect(flush()).resolves.toBeUndefined();
  });

  it('describes a non-Error throw rather than posting "[object Object]"', async () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { executors: { 'cms.': async () => { throw 'plain string blew up'; } } });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'cms.publish', input: {} });
    await flush();
    expect(postedBodies()[0]).toMatchObject({ ok: false, message: 'plain string blew up' });
  });

  it('swallows a failed refusal post when the host registered no error sink', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: {} });
    await expect(flush()).resolves.toBeUndefined();
  });

  it('reports a driver refusal even when posting that refusal also fails', async () => {
    const onError = vi.fn();
    fetchMock.mockRejectedValue(new Error('offline'));
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }), onError });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: {} });
    await flush();
    expect(onError).toHaveBeenCalled();
  });

  it('drops chat listeners on close, so a stale pane cannot keep receiving actions', async () => {
    const seen: string[] = [];
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    bridge.bridgeAccess.subscribe((action) => seen.push(action.capabilityId));
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    bridge.close();
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'chat.set_draft', input: {} });
    await flush();
    expect(seen).toEqual([]);
  });
});

// REGRESSION: fails if createFrontendSessionBridge ignores its injected fetch when request is omitted.
it('posts a response through native fetch with the quick deadline', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 200 }));
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch });
  FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
  await bridge.bridgeAccess.respondSuccess('i1', { ok: true });
  expect(fetch).toHaveBeenCalledWith('/api/frontend-sessions/s1/responses', expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) }));
  expect(timeout).toHaveBeenCalledWith(15_000);
  bridge.close();
});

// PARITY
it('lets a host request implementation override the native fetch default', async () => {
  const request = vi.fn(async () => new Response(null, { status: 200 }));
  const fetch = vi.fn<typeof globalThis.fetch>();
  const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), request, fetch });
  FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
  await bridge.bridgeAccess.respondSuccess('i1', {});
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 15_000 }));
  expect(fetch).not.toHaveBeenCalled();
  bridge.close();
});

describe('frame and transport boundaries', () => {
  it('falls back to the global fetch when the host supplies neither fetch nor request', async () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url) });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    await bridge.bridgeAccess.respondSuccess('i1', 'done');
    expect(fetchMock).toHaveBeenCalledWith('/api/frontend-sessions/s1/responses', expect.objectContaining({ method: 'POST' }));
  });

  it('names the offending value when a frame is valid JSON but not an object', () => {
    const onError = vi.fn<(error: unknown) => void>();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { onError });
    FakeEventSource.last?.emit('42');
    expect(onError).toHaveBeenCalledWith(new Error('malformed frame: expected a JSON object, got 42'));
  });

  it('tolerates an unparseable frame with no host error sink', () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    expect(() => FakeEventSource.last?.emit('not json')).not.toThrow();
  });

  it('tolerates a non-object frame with no host error sink', () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    expect(() => FakeEventSource.last?.emit('"text"')).not.toThrow();
  });

  it('reports an empty invocationId with the same message as a missing one', () => {
    const onError = vi.fn<(error: unknown) => void>();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { onError });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: '', capabilityId: 'page.click' });
    expect(onError).toHaveBeenCalledWith(new Error('invocation frame missing invocationId'));
  });

  it('tolerates an invocation without an id when no host error sink is registered', () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    expect(() => FakeEventSource.last?.emit({ type: 'invocation', capabilityId: 'page.click' })).not.toThrow();
  });

  it('stringifies non-string attachment fields rather than storing them raw', async () => {
    const bridge = createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 7, bindToken: 9 });
    await expect(bridge.ready).resolves.toEqual({ sessionId: '7', bindToken: '9' });
  });

  it('does not report a failed "already executed" refusal post to onError', async () => {
    const onError = vi.fn<(error: unknown) => void>();
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { page: createDriverPagePort({ driver: createDriver() }), onError });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    const frame = { type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: { handle: 'save-button' } };
    FakeEventSource.last?.emit(frame);
    await flush();
    fetchMock.mockRejectedValue(new Error('offline'));
    FakeEventSource.last?.emit(frame);
    await flush();
    expect(onError).not.toHaveBeenCalled();
  });

  it('routes a page.* id to a "page." executor when no page driver is wired', async () => {
    const executor = vi.fn(async () => 'from executor');
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch }, { executors: { 'page.': executor } });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'page.click', input: {} });
    await flush();
    expect(executor).toHaveBeenCalledWith('page.click', {}, { signal: expect.any(AbortSignal) });
    expect(postedBodies()[0]).toMatchObject({ ok: true, output: 'from executor' });
  });

  it('does not post an answer for a chat verb, leaving that to the pane', async () => {
    createFrontendSessionBridge({ baseUrl: '', openStream: ({ url }) => new EventSource(url), fetch: globalThis.fetch });
    FakeEventSource.last?.emit({ type: 'attached', sessionId: 's1', bindToken: 't1' });
    FakeEventSource.last?.emit({ type: 'invocation', invocationId: 'i1', capabilityId: 'chat.set_draft', input: {} });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('page actions through the app approval channel', () => {
  it.each([true, false])('uses one frozen proposal and one decision, approved=%s', async confirmed => {
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ settled: true }) }));
    let decide!: (answer: { confirmed: true } | { confirmed: false; reason: 'declined' }) => void;
    const request = vi.fn((_args: { capabilityId: string; input: Record<string, unknown>; signal: AbortSignal }) => new Promise<{ confirmed: true } | { confirmed: false; reason: 'declined' }>(resolve => { decide = resolve; }));
    const driver = createDriver();
    const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: globalThis.fetch, openStream: ({ url }) => new EventSource(url) }, {
      page: createDriverPagePort({ driver }), pageApproval: { isDirect: () => false, request },
    });
    const source = FakeEventSource.last!;
    source.emit({ type: 'attached', sessionId: 'tab', bindToken: 'token' });
    const input = { handle: 'save-button' };
    source.emit({ type: 'invocation', invocationId: 'protected', capabilityId: 'page.click', input });
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(driver.click).not.toHaveBeenCalled();
    // Neither the caller nor a mutable description can replace the input the effect will use.
    input.handle = 'different-button';
    request.mock.calls[0]![0].input.handle = 'forged-button';
    decide(confirmed ? { confirmed: true } : { confirmed: false, reason: 'declined' });
    await flush();
    expect(driver.click).toHaveBeenCalledTimes(confirmed ? 1 : 0);
    if (confirmed) expect(driver.click).toHaveBeenCalledWith({ handle: 'save-button' });
    expect(postedBodies().filter(body => body.phase === 'approval-pending')).toHaveLength(1);
    expect(postedBodies().filter(body => body.phase === 'execution-started'))
      .toEqual([expect.objectContaining({ decision: confirmed ? 'approved' : 'declined' })]);
    expect(postedBodies().at(-1)).toMatchObject(confirmed ? { ok: true, output: { clicked: 'save-button' } } : { ok: true, output: { executed: false, reason: 'declined' } });
    source.emit({ type: 'invocation', invocationId: 'protected', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(driver.click).toHaveBeenCalledTimes(confirmed ? 1 : 0);
    bridge.close();
  });

  it.each(['cancelled', 'disconnect', 'close'])('a late approval after %s cannot click', async mode => {
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ settled: true }) }));
    let approve!: () => void;
    const driver = createDriver();
    const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: globalThis.fetch, openStream: ({ url }) => new EventSource(url) }, {
      page: createDriverPagePort({ driver }), pageApproval: { isDirect: () => false, request: () => new Promise(resolve => { approve = () => resolve({ confirmed: true }); }) },
    });
    const source = FakeEventSource.last!;
    source.emit({ type: 'attached', sessionId: 'tab', bindToken: 'token' });
    source.emit({ type: 'invocation', invocationId: 'protected', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();
    if (mode === 'cancelled') source.emit({ type: 'cancelled', invocationId: 'protected' });
    if (mode === 'disconnect') source.fail();
    if (mode === 'close') bridge.close();
    approve(); await flush();
    expect(driver.click).not.toHaveBeenCalled();
    bridge.close();
  });

  it('does not open a dialog or act for an already expired server invocation', async () => {
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ settled: false }) }));
    const request = vi.fn(); const driver = createDriver();
    const bridge = createFrontendSessionBridge({ baseUrl: '', fetch: globalThis.fetch, openStream: ({ url }) => new EventSource(url) }, {
      page: createDriverPagePort({ driver }), pageApproval: { isDirect: () => false, request },
    });
    FakeEventSource.last!.emit({ type: 'attached', sessionId: 'tab', bindToken: 'token' });
    FakeEventSource.last!.emit({ type: 'invocation', invocationId: 'expired', capabilityId: 'page.click', input: { handle: 'save-button' } });
    await flush();
    expect(request).not.toHaveBeenCalled(); expect(driver.click).not.toHaveBeenCalled();
    bridge.close();
  });
});
