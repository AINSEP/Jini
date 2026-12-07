import { expect, it, vi } from 'vitest';
import { createModelBroker } from '../model-broker.js';
import { call, chatDone, chatFinish, chatUsage, deferred, event, fixture, nativeResponse, utf8 } from './model-broker-fixture.js';

it('finishes an active stream that keeps producing tokens past the old three-minute deadline', async () => {
  vi.useFakeTimers();
  const timer = vi.spyOn(globalThis, 'setTimeout');
  const token = event({ choices: [{ index: 0, delta: { content: 'progress' } }] });
  const tail = chatFinish + chatUsage + chatDone;
  async function* active(): AsyncGenerator<Uint8Array> {
    for (let frame = 0; frame < 11; frame++) {
      yield utf8(token);
      // Stay inside the idle timeout while running for 200 seconds overall.
      if (frame < 10) await new Promise<void>(resolve => { setTimeout(resolve, 20_000); });
    }
    yield utf8(tail);
  }
  const f = fixture({ upstream: async () => nativeResponse(active()) });
  try {
    const response = await createModelBroker(f.ports, f.limits).handle(call());
    // Capture rejection before advancing fake time so an early abort fails the wire assertion.
    const body = response.text().then(text => text, () => null);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(await body).toBe(token.repeat(11) + tail);
    expect(f.order).toEqual(['intent', 'send', 'completion']);
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 30 * 60_000);
  } finally {
    timer.mockRestore();
    vi.useRealTimers();
  }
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
