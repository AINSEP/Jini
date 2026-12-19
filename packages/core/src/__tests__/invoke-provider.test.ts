import { expect, test, vi } from 'vitest';
import { defineProviderEntry, invokeProvider, ProviderRejection, type ProviderSpan } from '../provider-entry.js';
import { providerOk, providerRejected, providerUnknown } from '../provider-registry.js';
import { ToolInputError } from '../tool-input-errors.js';

function makeEntry(load = async () => ({ read: async () => providerOk({ value: 'sensitive' }) })) {
  return { id: 'demo', provider: defineProviderEntry({
    contract: 'read', port: { kind: 'operation', methods: ['read'] }, version: 1, capabilities: ['read'], credentialKeys: ['secret'], load,
  }) };
}

test('returns the port result and emits a correlated metadata-only span even with failing observers', async () => {
  const spans: ProviderSpan[] = [];
  const onError = vi.fn();
  const result = await invokeProvider(makeEntry(), 'read', port => port.read(), {
    onStart(span) { spans.push(span); throw new Error('tracker down'); },
    async onEnd(span) { spans.push(span); throw new Error('tracker down'); },
    onError,
  });
  expect(result).toEqual({ status: 'ok', value: 'sensitive' });
  expect(onError).not.toHaveBeenCalled();
  expect(spans).toHaveLength(2);
  expect(spans[0]!.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(spans[0]).toEqual({ operation: 'read', contract: 'read', providerId: 'demo', correlationId: spans[0]!.correlationId, durationMs: 0 });
  expect(spans[1]!.durationMs).toBeGreaterThanOrEqual(0);
  expect(spans[1]).toEqual({ ...spans[0], durationMs: spans[1]!.durationMs });
});

test('known refusals are definitive, and peer installation instructions survive invocation', async () => {
  expect(await invokeProvider(makeEntry(), 'read', () => { throw new ProviderRejection('forbidden', 'Denied'); }))
    .toEqual(providerRejected({ code: 'forbidden', message: 'Denied' }));
  expect(await invokeProvider(makeEntry(), 'read', () => { throw new ToolInputError({ message: 'private' }); }))
    .toEqual(providerRejected({ code: 'invalid_request', message: 'Invalid provider input.' }));
  const entry = makeEntry(async () => { throw Object.assign(new Error("Cannot find module 'vendor'"), { code: 'MODULE_NOT_FOUND' }); });
  const fn = vi.fn(() => providerOk({ value: true }));
  expect(await invokeProvider(entry, 'read', fn)).toEqual(providerRejected({ code: 'not_configured', message: 'Install vendor to use this provider.' }));
  expect(fn).not.toHaveBeenCalled();
});

test('never retries ambiguous writes or sends failures to hooks', async () => {
  const events: string[] = [];
  const spans: ProviderSpan[] = [];
  const record = (name: string) => (span: ProviderSpan) => { events.push(name); spans.push(span); };
  const fn = vi.fn(async () => { throw new Error('private payload'); });
  const result = await invokeProvider(makeEntry(), 'write', fn, {
    correlationId: 'corr', onStart: record('start'), onEnd: record('end'), onError: record('error'),
  });
  expect(result.status).toBe('unknown');
  expect(fn).toHaveBeenCalledTimes(1);
  expect(events).toEqual(['start', 'error', 'end']);
  for (const span of spans) {
    expect(span).toEqual({ operation: 'write', providerId: 'demo', contract: 'read', correlationId: 'corr', durationMs: span.durationMs });
  }
  expect(JSON.stringify(result)).not.toContain('private');
  const unknown = providerUnknown({ code: 'network', message: 'offline' });
  expect(await invokeProvider(makeEntry(), 'read', () => unknown)).toBe(unknown);
});

test('pre-abort skips load and dispatch, late abort stops waiting without claiming a write failed', async () => {
  const load = vi.fn(async () => ({ read: async () => providerOk({ value: 'private' }) }));
  const controller = new AbortController();
  const fn = vi.fn(() => providerOk({ value: true }));
  controller.abort();
  const entry = makeEntry(load);
  expect((await invokeProvider(entry, 'write', fn, { signal: controller.signal })).status).toBe('rejected');
  expect(load).not.toHaveBeenCalled();
  expect(fn).not.toHaveBeenCalled();
  const active = new AbortController();
  let received: AbortSignal | undefined;
  const result = await invokeProvider(entry, 'write', (_, opts) => {
    received = opts.signal;
    active.abort('private');
    return new Promise<never>(() => {});
  }, { signal: active.signal });
  expect(received).toBe(active.signal);
  expect(result.status).toBe('unknown');
  expect(JSON.stringify(result)).not.toContain('private');
});

test('uses the host clock, ends returned refusals, and never exposes thrown proxies', async () => {
  const clock = vi.fn().mockReturnValueOnce(10).mockReturnValueOnce(28);
  const onEnd = vi.fn();
  const onError = vi.fn();
  const refusal = providerRejected({ code: 'conflict', message: 'Already exists' });
  expect(await invokeProvider(makeEntry(), 'write', () => refusal, {
    now: clock, correlationId: 'request-7', onEnd, onError,
  })).toBe(refusal);
  const span = { operation: 'write', providerId: 'demo', contract: 'read', correlationId: 'request-7', durationMs: 18 };
  expect(onEnd).toHaveBeenCalledExactlyOnceWith(span);
  expect(onError).toHaveBeenCalledExactlyOnceWith(span);
  const hostile = new Proxy({}, { getPrototypeOf() { throw new Error('private'); } });
  const result = await invokeProvider(makeEntry(), 'read', () => { throw hostile; });
  expect(result).toEqual(providerUnknown({ code: 'unexpected_response', message: 'Provider outcome unknown. Reconcile before retrying.' }));
});

test('unreadable plugin metadata stops dispatch and a broken result cannot escape the boundary', async () => {
  const bad = makeEntry();
  const provider = { ...bad.provider, get contract(): string { throw new Error('private'); } };
  const fn = vi.fn(() => providerOk({ value: 'ok' }));
  expect(await invokeProvider({ ...bad, provider }, 'read', fn))
    .toEqual(providerRejected({ code: 'not_configured', message: 'Invalid provider configuration.' }));
  expect(fn).not.toHaveBeenCalled();
  const result = await invokeProvider(makeEntry(), 'read', () => ({
    get status(): 'ok' { throw new Error('private'); }, value: 'sensitive',
  }));
  expect(result).toEqual(providerUnknown({ code: 'unexpected_response', message: 'Provider outcome unknown. Reconcile before retrying.' }));
});
