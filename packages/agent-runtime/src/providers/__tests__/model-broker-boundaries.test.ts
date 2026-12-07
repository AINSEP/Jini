import { expect, it, vi } from 'vitest';
import { createModelBroker } from '../model-broker.js';
import { call, chatBody, chatDone, chatFinish, chatTool, chatUsage, deferred, event, fixture, nativeResponse, secret, splitBytes } from './model-broker-fixture.js';

it.each(['10.0.0.5', '127.0.0.1', '::1', '169.254.169.254'])('rejects mixed public and nonpublic DNS answers (%s)', async (address) => {
  const f = fixture();
  const lookup = async () => [{ address: '8.8.8.8', family: 4 }, { address, family: address.includes(':') ? 6 : 4 }];
  expect((await createModelBroker(f.ports, { ...f.limits, lookup }).handle(call())).status).toBe(502);
  expect(f.order).toEqual([]);
});

it.each([[302, 'text/event-stream'], [401, 'text/event-stream'], [200, 'text/html']] as const)(
  'does not relay headers or read an unsafe response body (%s, %s)', async (status, contentType) => {
  let reads = 0;
  async function* untrustedBody(): AsyncGenerator<Uint8Array> {
    reads += 1;
    yield* splitBytes(secret);
  }
  const f = fixture({ upstream: async () => ({
    ...nativeResponse(untrustedBody(), status, contentType), location: 'http://127.0.0.1', cookie: secret,
  }) });
  const response = await createModelBroker(f.ports, f.limits).handle(call());
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain(secret);
  expect(response.headers.get('location')).toBeNull();
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(f.order).toEqual(['intent', 'send']);
  expect(f.sent[0]?.init.signal?.aborted).toBe(true);
  expect(reads).toBe(0);
});

it('redacts split credential bytes without damaging UTF-8, framing, or harmless response headers', async () => {
  const f = fixture({ upstream: async () => ({
    ...nativeResponse(splitBytes(event({ choices: [{ delta: { content: '雪 ' + secret + ' host-grant caller-key' } }] }) + chatFinish + chatUsage + chatDone)),
    cookie: secret,
  }) });
  const response = await createModelBroker(f.ports, f.limits).handle(call());
  expect(response.headers.get('set-cookie')).toBeNull();
  const marker = '[REDACTED:exact_secret]';
  expect(await response.text()).toBe(event({ choices: [{ delta: { content: `雪 ${marker} ${marker} ${marker}` } }] }) + chatFinish + chatUsage + chatDone);
});

it('never puts upstream error causes on the downstream readable stream', async () => {
  const f = fixture({ upstream: async () => nativeResponse((async function* () {
    yield* splitBytes(chatTool);
    throw new Error(secret);
  })()) });
  const response = await createModelBroker(f.ports, f.limits).handle(call());
  const error = await response.text().then(() => null, (error: unknown) => error);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).cause).toBeUndefined();
  expect(f.order).toEqual(['intent', 'send']);
});

it.each(['', chatDone.slice(0, -1), chatDone + 'data: partial', chatDone + event({ error: { message: secret } })])(
  'leaves intent alone for truncated or invalid terminal streams (%#)', async (tail) => {
    const f = fixture({ upstream: async () => nativeResponse(splitBytes(chatFinish + tail)) });
    const response = await createModelBroker(f.ports, f.limits).handle(call());
    await expect(response.text()).rejects.toThrow();
    expect(f.order).toEqual(['intent', 'send']);
  },
);

it.each(['duplicate', 'failure'] as const)('withholds terminal delivery on completion %s', async (mode) => {
  const f = fixture();
  let attempts = 0;
  const append = f.ports.ledger.append;
  f.ports.ledger.append = async input => {
    if (input.row.kind === 'intent') return append(input);
    attempts += 1;
    if (mode === 'duplicate') return 'duplicate';
    throw new Error(secret);
  };
  const response = await createModelBroker(f.ports, f.limits).handle(call());
  await expect(response.text()).rejects.toThrow('Model completion could not be recorded');
  expect(attempts).toBe(1);
  expect(f.order).toEqual(['intent', 'send']);
});

it('denies a duplicate intent without sending again', async () => {
  const f = fixture();
  f.ports.ledger.append = async () => 'duplicate';
  const response = await createModelBroker(f.ports, f.limits).handle(call());
  expect(response.status).toBe(409);
  expect(f.sent).toEqual([]);
});

function stalled() {
  const cancelled = deferred<void>();
  const source: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<Uint8Array>>(() => {}),
      return: async () => { cancelled.resolve(); return { done: true, value: undefined }; },
    }),
  };
  return { source, cancelled };
}

it.each(['disconnect', 'consumer cancel', 'idle', 'revoke', 'expire', 'deadline'] as const)(
  'aborts the idle upstream and returns its iterator on %s', async mode => {
    const { source, cancelled } = stalled();
    const controller = new AbortController();
    const f = fixture({ upstream: async () => nativeResponse(source), binding: mode === 'expire' ? { expiresAt: 500 } : {} });
    let revoked = false;
    f.ports.authorize = async () => revoked ? null : f.binding;
    const response = await createModelBroker(f.ports, {
      ...f.limits, now: mode === 'expire' ? () => 400 : f.limits.now, revocationCheckMs: 5,
      idleTimeoutMs: mode === 'idle' ? 50 : 1000, deadlineMs: mode === 'deadline' ? 100 : 2000,
    }).handle(call(chatBody, { signal: controller.signal }));
    const reader = response.body!.getReader();
    const read = reader.read();
    if (mode === 'disconnect') controller.abort();
    if (mode === 'revoke') revoked = true;
    if (mode === 'consumer cancel') { await reader.cancel(); expect((await read).done).toBe(true); }
    else await expect(read).rejects.toThrow();
    await cancelled.promise;
    expect(f.sent[0]?.init.signal?.aborted).toBe(true);
    expect(f.order).toEqual(['intent', 'send']);
  },
);

it('enforces byte, frame and aggregate stream caps', async () => {
  const f = fixture({ upstream: async () => nativeResponse(splitBytes(chatTool + chatFinish + chatUsage + chatDone)) });
  const smallRequest = createModelBroker(f.ports, { ...f.limits, maxRequestBytes: 2 });
  expect((await smallRequest.handle(call())).status).toBe(413);
  expect(f.sent).toEqual([]);
  for (const limits of [{ maxFrameChars: 20 }, { maxStreamBytes: 200 }]) {
    const response = await createModelBroker(f.ports, { ...f.limits, ...limits }).handle(call());
    await expect(response.text()).rejects.toThrow();
  }
  expect(f.rows.map(row => row.kind)).toEqual(['intent', 'intent']);
});

it('keeps an active stream alive beyond three minutes with a thirty-minute total budget', async () => {
  vi.useFakeTimers();
  const timer = vi.spyOn(globalThis, 'setTimeout');
  async function* active() {
    for (;;) {
      yield new TextEncoder().encode(chatTool);
      await new Promise<void>(resolve => { setTimeout(resolve, 10_000); });
    }
  }
  const f = fixture({ upstream: async () => nativeResponse(active()), binding: { expiresAt: 2_000_000 } });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await createModelBroker(f.ports, f.limits).handle(call());
    reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    for (let seconds = 10; seconds <= 190; seconds += 10) {
      const read = reader.read();
      const [chunk] = await Promise.all([read, vi.advanceTimersByTimeAsync(10_000)]);
      expect(chunk.done).toBe(false);
    }
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 30 * 60_000);
  } finally {
    timer.mockRestore();
    vi.useRealTimers();
    await reader?.cancel().catch(() => {});
  }
});

it('rechecks active grants every five seconds by default', async () => {
  vi.useFakeTimers();
  const f = fixture({ upstream: async () => nativeResponse(stalled().source) });
  const authorize = vi.spyOn(f.ports, 'authorize');
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await createModelBroker(f.ports, f.limits).handle(call());
    reader = response.body!.getReader();
    const initial = authorize.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4999);
    expect(authorize).toHaveBeenCalledTimes(initial);
    await vi.advanceTimersByTimeAsync(1);
    expect(authorize).toHaveBeenCalledTimes(initial + 1);
  } finally {
    await reader?.cancel();
    vi.useRealTimers();
  }
});
