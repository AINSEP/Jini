import { afterEach, expect, test, vi } from 'vitest';
import { startBrowserFetchWorker, type WorkerFetchRequest } from '../index.js';

const request: WorkerFetchRequest = { method: 'GET', body: '', path: '/local', contentType: 'text/plain' };
const response = { status: 200, body: 'local', contentType: 'text/plain' };
const source = '/* </script> private source */';
const title = '<script>private title</script>';
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.useRealTimers();
});

function fixture() {
  let control: MessagePort;
  const calls: MessageEvent[] = [];
  const postMessage = vi.fn((_source: string, _target: string, ports: MessagePort[]) => {
    control = ports[0]!;
    control.onmessage = event => calls.push(event);
    cleanups.push(() => control.close());
  });
  const frame = Object.assign(new EventTarget(), {
    sandbox: { supports: vi.fn(() => true), add: vi.fn() },
    contentWindow: { postMessage }, remove: vi.fn(), hidden: false, title: '', srcdoc: '',
  });
  const appendChild = vi.fn(() => frame.dispatchEvent(new Event('load')));
  const document = { createElement: vi.fn(() => frame), body: { appendChild } } as unknown as Document;
  const boot = { document, title, source, bootMs: 3000, requestMs: 3000 };
  async function ready() {
    const pending = startBrowserFetchWorker(boot);
    control.postMessage('ready');
    const worker = await pending;
    cleanups.push(worker.dispose);
    return worker;
  }
  async function next() {
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    const event = calls.shift()!;
    const port = event.ports[0]!;
    cleanups.push(() => port.close());
    return { port, data: event.data };
  }
  return { boot, frame, calls, postMessage, appendChild, ready, next, control: () => control };
}

test('one opaque frame receives the source only once, with nonce-only scripts and blob-only workers', async () => {
  const { ready, frame, postMessage } = fixture();
  const worker = await ready();
  frame.dispatchEvent(new Event('load'));
  expect(postMessage).toHaveBeenCalledTimes(1);
  expect(postMessage.mock.calls[0]?.slice(0, 2)).toEqual([source, '*']);
  expect(postMessage.mock.calls[0]?.[2]).toHaveLength(1);
  expect(frame.sandbox.add.mock.calls).toEqual([['allow-scripts']]);
  expect(frame.hidden).toBe(true);
  expect(frame.title).toBe(title);
  expect(frame.srcdoc).not.toContain(title);
  expect(frame.srcdoc).not.toContain(source);
  expect(frame.srcdoc).toContain("default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'");
  expect(frame.srcdoc).toMatch(/script-src 'nonce-([a-zA-Z0-9+/]{32})'; worker-src blob:">\s*<script nonce="\1">/);
  worker.dispose();
  worker.dispose();
  expect(frame.remove).toHaveBeenCalledTimes(1);
  await expect(worker.request(request)).rejects.toThrow('closed');
});

test('rejects invalid timers, unsupported sandbox, overlong UTF-8 and pre-abort before mounting', async () => {
  const { boot, frame, appendChild } = fixture();
  for (const value of [0, -1, NaN, Infinity, 60_001]) {
    await expect(startBrowserFetchWorker({ ...boot, bootMs: value })).rejects.toThrow(RangeError);
    await expect(startBrowserFetchWorker({ ...boot, requestMs: value })).rejects.toThrow(RangeError);
  }
  await expect(startBrowserFetchWorker({ ...boot, source: 'é'.repeat(524289) })).rejects.toThrow(RangeError);
  await expect(startBrowserFetchWorker(boot, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  frame.sandbox.supports.mockReturnValue(false);
  await expect(startBrowserFetchWorker(boot)).rejects.toThrow('Unsupported');
  expect(appendChild).not.toHaveBeenCalled();
});

test('boot timeout, abort and setup errors remove frames and clear timers', async () => {
  vi.useFakeTimers();
  const timed = fixture();
  const pending = startBrowserFetchWorker(timed.boot);
  vi.advanceTimersByTime(3000);
  await expect(pending).rejects.toThrow('failed');
  expect(timed.frame.remove).toHaveBeenCalledTimes(1);
  const aborted = fixture();
  const controller = new AbortController();
  const booting = startBrowserFetchWorker(aborted.boot, { signal: controller.signal });
  controller.abort();
  await expect(booting).rejects.toMatchObject({ name: 'AbortError' });
  expect(aborted.frame.remove).toHaveBeenCalledTimes(1);
  const broken = fixture();
  broken.appendChild.mockImplementationOnce(() => { throw Error('private'); });
  await expect(startBrowserFetchWorker(broken.boot)).rejects.toThrow(/^Browser worker failed$/);
  expect(broken.frame.remove).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('validates the local URL and UTF-8 budget before assigning a reply port', async () => {
  const { ready, next } = fixture();
  const worker = await ready();
  for (const path of ['bad', '//evil', '/x#fragment', '/\\evil', '/\0', '/\u0080', '/a/..//evil', '/' + 'a'.repeat(4096)]) {
    await expect(worker.request({ ...request, path })).rejects.toThrow(TypeError);
  }
  await expect(worker.request({ ...request, body: 'GET payload' })).rejects.toThrow(TypeError);
  await expect(worker.request({ ...request, method: 'POST', body: 'é'.repeat(32769) })).rejects.toThrow(TypeError);
  await expect(worker.request(request, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  const safe = { ...request, method: 'POST', path: '/?q=1', body: 'é'.repeat(32768) } as const;
  const extra = { ...safe, requestId: 'private', authorization: 'private' };
  const result = worker.request(extra);
  const { port, data } = await next();
  expect(data).toEqual(safe);
  port.postMessage({ ...response, extra: 'ignored' });
  expect(await result).toEqual(response);
});

test('capacity is released immediately by abort and late replies do not settle another call', async () => {
  const { ready, next } = fixture();
  const worker = await ready();
  const controller = new AbortController();
  const first = worker.request(request, { signal: controller.signal });
  const others = Promise.allSettled(Array.from({ length: 15 }, () => worker.request(request)));
  const { port } = await next();
  await expect(worker.request(request)).rejects.toThrow(RangeError);
  controller.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  port.postMessage(response);
  const last = worker.request(request);
  worker.dispose();
  await expect(last).rejects.toThrow('disposed');
  expect((await others).map(r => r.status)).toEqual(Array(15).fill('rejected'));
});

test('a reply callback already queued for an aborted call cannot close the live worker', async () => {
  const hostPorts: MessagePort[] = [];
  const NativeMessageChannel = MessageChannel;
  vi.stubGlobal('MessageChannel', class extends NativeMessageChannel {
    constructor() {
      super();
      hostPorts.push(this.port1);
    }
  });
  try {
    const { ready, next, frame } = fixture();
    const worker = await ready();
    const controller = new AbortController();
    const aborted = worker.request(request, { signal: controller.signal });
    await next();
    const latePort = hostPorts[1]!;
    const queued = latePort.onmessage!;
    expect(queued).toBeTypeOf('function');

    const active = worker.request(request);
    const { port } = await next();
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    // Deliver a callback captured before abort. Posting to a closed port alone would
    // never exercise the worker's guard for a dispatch that was already queued.
    queued.call(latePort, new MessageEvent('message', { data: null }));
    port.postMessage(response);

    expect(await active).toEqual(response);
    expect(frame.remove).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([
  null, 'bad', { ...response, status: 204 }, { ...response, status: 205 },
  { ...response, status: 302 }, { ...response, status: 200.5 }, { ...response, status: 199 }, { ...response, status: 600 },
  { ...response, contentType: 'text/html' }, { ...response, body: 'é'.repeat(32769) },
])('malformed broker reply kills the instance and rejects all calls %#', async invalid => {
  const { ready, frame, next } = fixture();
  const worker = await ready();
  const pending = Promise.allSettled([worker.request(request), worker.request(request)]);
  const { port } = await next();
  port.postMessage(invalid);
  expect((await pending).map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(frame.remove).toHaveBeenCalledTimes(1);
});

test('accepts empty no-content responses and tears down on a subsequent control fault', async () => {
  const { ready, next, control } = fixture();
  const worker = await ready();
  const pending = worker.request(request);
  const empty = { status: 204, body: '', contentType: 'application/json' };
  (await next()).port.postMessage(empty);
  expect(await pending).toEqual(empty);
  const rejected = worker.request(request);
  control().postMessage('failed');
  await expect(rejected).rejects.toThrow('failed');
});

test('request deadline closes the instance and releases all timers', async () => {
  const { ready, frame } = fixture();
  const worker = await ready();
  vi.useFakeTimers();
  const pending = Promise.allSettled([worker.request(request), worker.request(request)]);
  vi.advanceTimersByTime(3000);
  expect((await pending).map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(frame.remove).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('missing browsing contexts and failed transfers cannot fall back to host execution', async () => {
  const missing = fixture();
  Object.defineProperty(missing.frame, 'contentWindow', { value: null });
  await expect(startBrowserFetchWorker(missing.boot)).rejects.toThrow('failed');
  expect(missing.frame.remove).toHaveBeenCalledTimes(1);
  const failed = fixture();
  failed.postMessage.mockImplementationOnce(() => { throw Error('private'); });
  await expect(startBrowserFetchWorker(failed.boot)).rejects.toThrow(/^Browser worker failed$/);
  expect(failed.frame.remove).toHaveBeenCalledTimes(1);
});

test('a request port transfer failure rejects siblings and closes the instance', async () => {
  const { ready, frame } = fixture();
  const worker = await ready();
  const first = worker.request(request);
  const send = vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementationOnce(() => { throw Error('private'); });
  try {
    const results = await Promise.allSettled([first, worker.request(request)]);
    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(frame.remove).toHaveBeenCalledTimes(1);
  } finally {
    send.mockRestore();
  }
});
