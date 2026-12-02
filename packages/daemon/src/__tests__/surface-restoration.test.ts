import { getEventListeners } from 'node:events';
import { expect, test, vi } from 'vitest';
import type { SurfaceEmission, SurfaceEmitter, SurfaceExchangeBinding, SurfaceExchangeStore } from '@jini-ai/core';
import { createSurfaceRestoration } from '../surface-restoration.js';

type Lifetime = NonNullable<SurfaceEmitter['exchangeLifetime']>;
type Delivery = SurfaceExchangeStore['deliver'];
const OLD_CARD: SurfaceEmission = { channel: 'mcp-ui', payload: { surfaceExchange: { exchangeId: 'old' }, text: 'Original form' } };
const NEW_CARD: SurfaceEmission = { channel: 'mcp-ui', payload: { surfaceExchange: { exchangeId: 'replacement' }, text: 'Authorized form' } };

function deferred<T>(_input: Record<string, never>) {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture({ retry }: { retry: Lifetime['retry'] }, {
  deliver = vi.fn<Delivery>(() => ({ ok: true })),
  binding = { principalId: 'owner', toolId: 'credential' },
}: { deliver?: Delivery; binding?: SurfaceExchangeBinding } = {}) {
  const restoration = createSurfaceRestoration({ clock: { nowMs: () => 123 }, defaultChannel: 'mcp-ui', deliver });
  const lifetime: Lifetime = { retry, signal: new AbortController().signal, principalId: 'owner', runId: 'run', toolId: 'credential' };
  const tracked = restoration.track({ id: 'old', binding, lifetime });
  const emit = vi.fn<SurfaceEmitter>(async () => {});
  const request = { exchangeId: 'old', principalId: 'owner', emit };
  return { restoration, tracked, lifetime, request, emit, deliver };
}

test('a pre-aborted restore refuses retained work without replaying a card or restarting', async () => {
  const retry = vi.fn<Lifetime['retry']>(async () => {});
  const f = fixture({ retry });
  await f.tracked.send({ emission: OLD_CARD });
  f.tracked.end();
  const controller = new AbortController();
  controller.abort();
  expect(await f.restoration.restore(f.request, { signal: controller.signal }))
    .toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(f.emit.mock.calls).toEqual([]);
  expect(retry.mock.calls).toEqual([]);
  expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
});

test('leaving a live exchange unsubscribes only that tab, and a later tab can still observe completion', async () => {
  const retry = vi.fn<Lifetime['retry']>(async () => {});
  const f = fixture({ retry });
  const controller = new AbortController();
  const departing = f.restoration.restore(f.request, { signal: controller.signal });
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
  expect(f.emit.mock.calls).toEqual([]);
  controller.abort();
  expect(await departing).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
  await f.tracked.send({ emission: OLD_CARD });
  expect(f.emit.mock.calls).toEqual([]);
  const returning = vi.fn<SurfaceEmitter>(async () => {});
  const watching = f.restoration.restore({ ...f.request, emit: returning });
  f.tracked.end();
  expect(await watching).toEqual({ ok: true });
  expect(returning.mock.calls).toEqual([[OLD_CARD]]);
  expect(retry.mock.calls).toEqual([]);
  expect(f.lifetime.signal.aborted).toBe(false);
});

test('the last departing tab cancels a shared replacement, while the first departure leaves it running', async () => {
  const started = deferred<Parameters<Lifetime['retry']>[0]>({});
  const finish = deferred<void>({});
  const retry = vi.fn<Lifetime['retry']>(async input => { started.resolve(input); await finish.promise; });
  const f = fixture({ retry });
  await f.tracked.send({ emission: OLD_CARD });
  f.tracked.end();
  const first = new AbortController();
  const second = new AbortController();
  const secondEmit = vi.fn<SurfaceEmitter>(async () => {});
  const one = f.restoration.restore(f.request, { signal: first.signal });
  const two = f.restoration.restore({ ...f.request, emit: secondEmit }, { signal: second.signal });
  const replacement = await started.promise;
  await replacement.emit(NEW_CARD);
  expect(f.emit.mock.calls).toEqual([[NEW_CARD]]);
  expect(secondEmit.mock.calls).toEqual([[NEW_CARD]]);
  expect(retry).toHaveBeenCalledTimes(1);
  first.abort();
  expect(await one).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(replacement.signal.aborted).toBe(false);
  expect(getEventListeners(first.signal, 'abort')).toEqual([]);
  expect(getEventListeners(second.signal, 'abort')).toHaveLength(1);
  second.abort();
  expect(await two).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(replacement.signal.aborted).toBe(true);
  expect(getEventListeners(second.signal, 'abort')).toEqual([]);
  expect(f.lifetime.signal.aborted).toBe(false);
  finish.resolve(undefined);
});

test('a tab joining an active replacement immediately receives its current card without another retry', async () => {
  const opened = deferred<void>({});
  const finish = deferred<void>({});
  const retry = vi.fn<Lifetime['retry']>(async ({ emit }) => {
    await emit(NEW_CARD);
    opened.resolve(undefined);
    await finish.promise;
  });
  const f = fixture({ retry });
  await f.tracked.send({ emission: OLD_CARD });
  f.tracked.end();
  const controller = new AbortController();
  const one = f.restoration.restore(f.request, { signal: controller.signal });
  await opened.promise;
  const secondEmit = vi.fn<SurfaceEmitter>(async () => {});
  const two = f.restoration.restore({ ...f.request, emit: secondEmit });
  expect(secondEmit.mock.calls).toEqual([[NEW_CARD]]);
  expect(retry).toHaveBeenCalledTimes(1);
  finish.resolve(undefined);
  expect(await one).toEqual({ ok: true });
  expect(await two).toEqual({ ok: true });
  expect(f.emit.mock.calls).toEqual([[NEW_CARD]]);
  expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
});

test('progress without an exchange id cannot accept a late answer, and a later authorized retry can', async () => {
  const deliver = vi.fn<Delivery>(() => ({ ok: true }));
  const progress: SurfaceEmission = { channel: 'mcp-ui', payload: { text: 'Preparing' } };
  const unbound: SurfaceEmission = { channel: 'mcp-ui', payload: { surfaceExchange: {} } };
  const retry = vi.fn<Lifetime['retry']>()
    .mockImplementationOnce(async ({ emit }) => { await emit(progress); await emit(unbound); })
    .mockImplementationOnce(async ({ emit }) => { await emit(NEW_CARD); });
  const f = fixture({ retry }, { deliver });
  await f.tracked.send({ emission: OLD_CARD });
  f.tracked.end();
  const options = { toolId: 'credential', params: { token: 'human-only' } };
  expect(await f.restoration.restore(f.request, options)).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(deliver.mock.calls).toEqual([]);
  expect(f.emit.mock.calls).toEqual([[progress], [unbound]]);
  expect(await f.restoration.restore(f.request, options)).toEqual({ ok: true });
  expect(retry).toHaveBeenCalledTimes(2);
  expect(deliver.mock.calls).toEqual([[{
    exchangeId: 'replacement', principalId: 'owner', params: { token: 'human-only' },
  }, options]]);
  expect(f.emit.mock.calls).toEqual([[progress], [unbound], [NEW_CARD]]);
});

test('an answer aborted during authorization is never forwarded to the newly opened exchange', async () => {
  const preparing = deferred<void>({});
  const authorized = deferred<void>({});
  const deliver = vi.fn<Delivery>(() => ({ ok: true }));
  const f = fixture({ retry: async ({ emit }) => {
    preparing.resolve(undefined);
    await authorized.promise;
    await emit(NEW_CARD);
  } }, { deliver });
  await f.tracked.send({ emission: OLD_CARD });
  f.tracked.end();
  const controller = new AbortController();
  const restoring = f.restoration.restore(f.request, { signal: controller.signal, params: { token: 'never-deliver' } });
  await preparing.promise;
  controller.abort();
  authorized.resolve(undefined);
  expect(await restoring).toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(deliver.mock.calls).toEqual([]);
  expect(getEventListeners(controller.signal, 'abort')).toEqual([]);
});

test('two late answers waiting on authorization consume the old handle only once', async () => {
  const authorized = deferred<void>({});
  const retry = vi.fn<Lifetime['retry']>(async ({ emit }) => { await authorized.promise; await emit(NEW_CARD); });
  const deliver = vi.fn<Delivery>(() => { f.tracked.answered(); return { ok: true }; });
  const f = fixture({ retry }, { deliver });
  await f.tracked.send({ emission: OLD_CARD });
  f.tracked.end();
  const options = { toolId: 'credential', params: { decision: 'confirm' } };
  const one = f.restoration.restore(f.request, options);
  const two = f.restoration.restore(f.request, { ...options, params: { decision: 'deny' } });
  authorized.resolve(undefined);
  expect(await one).toEqual({ ok: true });
  expect(await two).toEqual({ ok: true });
  expect(retry).toHaveBeenCalledTimes(1);
  expect(deliver.mock.calls).toEqual([[{
    exchangeId: 'replacement', principalId: 'owner', params: { decision: 'confirm' },
  }, options]]);
  expect(await f.restoration.restore(f.request)).toEqual({ ok: false, reason: 'unknown-or-closed' });
});

test('retention evicts the oldest ended card without evicting live calls or the newest 128 ended cards', async () => {
  const retry = vi.fn<Lifetime['retry']>(async ({ emit }) => { await emit(NEW_CARD); });
  const f = fixture({ retry });
  for (let i = 0; i < 129; i += 1) {
    const tracked = f.restoration.track({ id: `ended-${i}`, binding: { toolId: 'credential', principalId: 'owner' }, lifetime: f.lifetime });
    await tracked.send({ emission: OLD_CARD });
    tracked.end();
  }
  expect(await f.restoration.restore({ ...f.request, exchangeId: 'ended-0' }))
    .toEqual({ ok: false, reason: 'unknown-or-closed' });
  expect(retry).not.toHaveBeenCalled();
  expect(await f.restoration.restore({ ...f.request, exchangeId: 'ended-1' })).toEqual({ ok: true });
  expect(await f.restoration.restore({ ...f.request, exchangeId: 'ended-128' })).toEqual({ ok: true });
  const live = f.restoration.restore(f.request);
  f.tracked.end();
  expect(await live).toEqual({ ok: true });
  expect(retry).toHaveBeenCalledTimes(2);
});
