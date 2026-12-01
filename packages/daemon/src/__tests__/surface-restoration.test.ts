import { expect, test, vi } from 'vitest';
import type { SurfaceEmitter, SurfaceEmission, SurfaceExchangeStore } from '@jini-ai/core';
import { createSurfaceRestoration } from '../surface-restoration.js';

type Lifetime = NonNullable<SurfaceEmitter['exchangeLifetime']>;
const original: SurfaceEmission = { channel: 'ui', payload: { card: 'original' } };
const replacement: SurfaceEmission = { channel: 'ui', payload: { surfaceExchange: { exchangeId: 'new' }, card: 'replacement' } };

function fixture({ retry }: { retry: Lifetime['retry'] }) {
  const deliver = vi.fn<SurfaceExchangeStore['deliver']>(() => ({ ok: true }));
  const restoration = createSurfaceRestoration({ clock: { nowMs: () => 100 }, defaultChannel: 'ui', deliver });
  const track = restoration.track({ id: 'old', binding: { principalId: 'owner', toolId: 'save' },
    lifetime: { runId: 'run', principalId: 'owner', toolId: 'save', signal: new AbortController().signal, retry } });
  return { ...restoration, track, deliver };
}

test('a departing live observer leaves the original card available to another tab', async () => {
  const retry = vi.fn<Lifetime['retry']>(async () => {});
  const f = fixture({ retry });
  await f.track.send({ emission: original });
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  const emit = vi.fn<SurfaceEmitter>(async () => {});
  const watching = f.restore({ exchangeId: 'old', principalId: 'owner', emit }, { signal: controller.signal });
  controller.abort();
  expect(await watching).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(emit.mock.calls).toEqual([[original]]);
  expect(remove.mock.calls.map(([event]) => event)).toEqual(['abort']);
  remove.mockRestore();
  const second = vi.fn<SurfaceEmitter>(async () => {});
  const returning = f.restore({ exchangeId: 'old', principalId: 'owner', emit: second });
  f.track.end();
  expect(await returning).toEqual({ ok: true });
  expect(second.mock.calls).toEqual([[original]]);
  expect(retry).not.toHaveBeenCalled();
  expect(f.deliver).not.toHaveBeenCalled();
});

test('a live exchange without an emitted card can be observed but cannot be restarted later', async () => {
  const retry = vi.fn<Lifetime['retry']>(async () => {});
  const f = fixture({ retry });
  const emit = vi.fn<SurfaceEmitter>(async () => {});
  const watching = f.restore({ exchangeId: 'old', principalId: 'owner', emit });
  f.track.end();
  expect(await watching).toEqual({ ok: true });
  expect(await f.restore({ exchangeId: 'old', principalId: 'owner', emit }))
    .toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(emit).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
});

test('a channel mismatch or pre-aborted request cannot start restoration', async () => {
  const retry = vi.fn<Lifetime['retry']>(async () => {});
  const f = fixture({ retry });
  await f.track.send({ emission: original });
  f.track.end();
  const emit = vi.fn<SurfaceEmitter>(async () => {});
  const request = { exchangeId: 'old', principalId: 'owner', emit };
  expect(await f.restore(request, { channel: 'other' })).toEqual({ ok: false, reason: 'binding-mismatch' });
  const controller = new AbortController();
  controller.abort();
  expect(await f.restore(request, { signal: controller.signal })).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(retry).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
  expect(f.deliver).not.toHaveBeenCalled();
});

test.each([undefined, { card: 'not-an-exchange' }, { surfaceExchange: {} }])
  ('a retry that opens no replacement cannot accept a late answer (%j)', async payload => {
    const retry = vi.fn<Lifetime['retry']>(async ({ emit }) => {
      if (payload) await emit({ channel: 'ui', payload });
    });
    const f = fixture({ retry });
    await f.track.send({ emission: original });
    f.track.end();
    const emit = vi.fn<SurfaceEmitter>(async () => {});
    expect(await f.restore({ exchangeId: 'old', principalId: 'owner', emit }, { params: { answer: 'human' } }))
      .toEqual({ ok: false, reason: 'unknown-or-closed' });
    expect(retry).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls).toEqual(payload ? [[{ channel: 'ui', payload }]] : []);
    expect(f.deliver).not.toHaveBeenCalled();
  });

test('two tabs share one retry and only the last departure aborts its replacement', async () => {
  let signal: AbortSignal | undefined;
  let opened!: () => void;
  const ready = new Promise<void>(resolve => { opened = resolve; });
  let finish!: () => void;
  const completed = new Promise<void>(resolve => { finish = resolve; });
  const retry = vi.fn<Lifetime['retry']>(async required => {
    signal = required.signal;
    await required.emit(replacement);
    opened();
    await completed;
  });
  const f = fixture({ retry });
  await f.track.send({ emission: original });
  f.track.end();
  const one = new AbortController();
  const two = new AbortController();
  const firstEmit = vi.fn<SurfaceEmitter>(async () => {});
  const secondEmit = vi.fn<SurfaceEmitter>(async () => {});
  const first = f.restore({ exchangeId: 'old', principalId: 'owner', emit: firstEmit }, { signal: one.signal });
  await ready;
  const second = f.restore({ exchangeId: 'old', principalId: 'owner', emit: secondEmit }, { signal: two.signal });
  one.abort();
  expect(await first).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(signal?.aborted).toBe(false);
  two.abort();
  expect(await second).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(signal?.aborted).toBe(true);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(firstEmit.mock.calls).toEqual([[replacement]]);
  expect(secondEmit.mock.calls).toEqual([[replacement]]);
  finish();
  await completed;
});

test('an answer aborted while replacement authorization is pending is never delivered', async () => {
  let authorize!: () => void;
  const authorized = new Promise<void>(resolve => { authorize = resolve; });
  const controller = new AbortController();
  const retry = vi.fn<Lifetime['retry']>(async ({ emit }) => { await authorized; await emit(replacement); });
  const f = fixture({ retry });
  await f.track.send({ emission: original });
  f.track.end();
  const emit = vi.fn<SurfaceEmitter>(async () => {});
  const result = f.restore({ exchangeId: 'old', principalId: 'owner', emit }, {
    signal: controller.signal, params: { secret: 'human-only' },
  });
  controller.abort();
  authorize();
  expect(await result).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(f.deliver).not.toHaveBeenCalled();
  expect(emit.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ payload: { secret: 'human-only' } }));
});

test('a replacement already answered by another tab cannot receive the waiting late answer', async () => {
  const retry = vi.fn<Lifetime['retry']>(async ({ emit }) => { await emit(replacement); });
  const f = fixture({ retry });
  await f.track.send({ emission: original });
  f.track.end();
  const emit = vi.fn<SurfaceEmitter>(async () => { f.track.answered(); });
  expect(await f.restore({ exchangeId: 'old', principalId: 'owner', emit }, { params: { decision: 'confirm' } }))
    .toEqual({ ok: true });
  expect(emit.mock.calls).toEqual([[replacement]]);
  expect(f.deliver).not.toHaveBeenCalled();
  expect(await f.restore({ exchangeId: 'old', principalId: 'owner', emit }))
    .toEqual({ ok: false, reason: 'unknown-or-closed' });
});

test.each([
  { count: 127, firstResult: { ok: true }, retries: 3 },
  { count: 128, firstResult: { ok: true }, retries: 3 },
  { count: 129, firstResult: { ok: false, reason: 'unknown-or-closed' }, retries: 2 },
])('retains the newest 128 unanswered cards when $count calls have ended', async ({ count, firstResult, retries }) => {
  const retry = vi.fn<Lifetime['retry']>(async ({ emit }) => { await emit(replacement); });
  const deliver = vi.fn<SurfaceExchangeStore['deliver']>(() => ({ ok: true }));
  const restoration = createSurfaceRestoration({ clock: { nowMs: () => 100 }, defaultChannel: 'ui', deliver });
  for (let index = 0; index < count; index++) {
    const card = restoration.track({ id: `card-${index}`, binding: { principalId: 'owner', toolId: 'save' },
      lifetime: { runId: `run-${index}`, principalId: 'owner', toolId: 'save', signal: new AbortController().signal, retry } });
    await card.send({ emission: original });
    card.end();
  }
  const emit = vi.fn<SurfaceEmitter>(async () => {});
  expect(await restoration.restore({ exchangeId: 'card-0', principalId: 'owner', emit })).toEqual(firstResult);
  expect(await restoration.restore({ exchangeId: 'card-1', principalId: 'owner', emit })).toEqual({ ok: true });
  expect(await restoration.restore({ exchangeId: `card-${count - 1}`, principalId: 'owner', emit })).toEqual({ ok: true });
  expect(retry).toHaveBeenCalledTimes(retries);
  expect(emit.mock.calls).toEqual(Array.from({ length: retries }, () => [replacement]));
  expect(deliver).not.toHaveBeenCalled();
});
