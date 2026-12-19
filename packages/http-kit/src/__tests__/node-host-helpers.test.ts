import { expect, it, vi } from 'vitest';
import { resolveTraceIds } from '@jini-ai/http-kit/request-id';
import { isTrustedOrigin } from '@jini-ai/http-kit';
import * as health from '@jini-ai/http-kit/health';
import * as coreServer from '@jini-ai/core/contracts/server';
import { createMemoryCounterStore, createRateLimiter } from '@jini-ai/http-kit/rate-limit';

it('trusts only the configured Host and matching optional Origin, limiting the public host to approved routes', () => {
  const policy = {
    listenerOrigin: 'http://127.0.0.1:4321',
    publicOrigin: 'https://public.example',
    publicRoute: ({ method, path }: { method: string; path: string }) => method === 'GET' && path === '/public',
  };
  const own = { host: '127.0.0.1:4321', method: 'POST', path: '/owner' };
  const publicGet = { host: 'public.example', method: 'GET', path: '/public' };
  expect(isTrustedOrigin(own, policy)).toBe(true);
  expect(isTrustedOrigin({ ...own, origin: 'http://127.0.0.1:4321' }, policy)).toBe(true);
  expect(isTrustedOrigin({ ...own, origin: 'https://public.example' }, policy)).toBe(false);
  expect(isTrustedOrigin({ ...own, host: '127.0.0.1:4321/owner' }, policy)).toBe(false);
  expect(isTrustedOrigin({ ...own, origin: 'http://127.0.0.1:4321?' }, policy)).toBe(false);
  expect(isTrustedOrigin(publicGet, policy)).toBe(true);
  expect(isTrustedOrigin({ ...publicGet, origin: 'https://public.example' }, policy)).toBe(true);
  expect(isTrustedOrigin({ ...publicGet, path: '/owner' }, policy)).toBe(false);
  expect(isTrustedOrigin({ ...publicGet, method: 'POST' }, policy)).toBe(false);
  expect(isTrustedOrigin({ ...publicGet, origin: 'null' }, policy)).toBe(false);
  expect(isTrustedOrigin(publicGet, { listenerOrigin: policy.listenerOrigin, publicOrigin: policy.publicOrigin })).toBe(false);
});

it('rejects parser-normalized origin configuration and still compares the wire Host exactly', () => {
  const own = { host: '127.0.0.1:4321', method: 'GET', path: '/' };
  expect(isTrustedOrigin(own, { listenerOrigin: 'http://127.1:4321' })).toBe(false);
  expect(isTrustedOrigin({ ...own, host: '127.1:4321' }, { listenerOrigin: 'http://127.0.0.1:4321' })).toBe(false);
  expect(isTrustedOrigin({ ...own, host: 'example.test' }, { listenerOrigin: 'http://example.test:80' })).toBe(false);
});

it('keeps bounded safe trace ids and mints invalid or repeated ids independently', () => {
  const mint = vi.fn().mockReturnValueOnce('first').mockReturnValueOnce('second');
  const traceId = 'a'.repeat(256);
  expect(resolveTraceIds({
    'x-request-id': ['one', 'two'],
    'x-correlation-id': 'bad value',
    'x-trace-id': traceId,
  }, { mint })).toEqual({ requestId: 'first', correlationId: 'second', traceId });
  expect(mint).toHaveBeenCalledTimes(2);
  expect(resolveTraceIds(new Headers({
    'x-request-id': 'client-1', 'x-correlation-id': 'correlation:2', 'x-trace-id': 'trace.3',
  }), { mint })).toEqual({ requestId: 'client-1', correlationId: 'correlation:2', traceId: 'trace.3' });
  expect(mint).toHaveBeenCalledTimes(2);
});

it('sweeps expired counter keys under capacity pressure without evicting active keys', async () => {
  const store = createMemoryCounterStore({}, { maxKeys: 2 });
  const state = { count: 1, windowStartMs: 0 };
  await store.set({ key: 'early', state }, { nowMs: 0, expiresAtMs: 10 });
  await store.set({ key: 'later', state }, { nowMs: 0, expiresAtMs: 20 });
  await expect(store.set({ key: 'new', state }, { nowMs: 9, expiresAtMs: 30 })).rejects.toThrow(/capacity/);
  await store.set({ key: 'new', state }, { nowMs: 10, expiresAtMs: 30 });
  expect([...await store.entries({})].map(([key]) => key)).toEqual(['later', 'new']);
});

it('retains the budget for active clients when the limiter runs out of key slots', async () => {
  const store = createMemoryCounterStore({}, { maxKeys: 1 });
  let time = 0;
  const limiter = createRateLimiter({ store, clock: { nowMs: () => time }, profile: { max: 2, windowSeconds: 1, burst: 0 } });
  expect(await limiter.check({ key: 'first' })).toEqual({ allowed: true });
  await expect(limiter.check({ key: 'second' })).rejects.toThrow(/capacity/);
  expect(await limiter.check({ key: 'first' })).toEqual({ allowed: true });
  expect(await limiter.check({ key: 'first' })).toEqual({ allowed: false, retryAfterSeconds: 1 });
  time = 1000;
  expect(await limiter.check({ key: 'second' })).toEqual({ allowed: true });
  expect(await limiter.size({})).toBe(1);
});

it('serves plain health probes as route data and keeps readiness failure details', async () => {
  const { livenessRoute, readinessRoute, versionRoute } = health;
  const args = { request: new Request('http://localhost/'), locals: {}, params: {} };
  const getVersion = async () => '1.2.3';
  const checkReadiness = vi.fn().mockResolvedValueOnce({ ok: true, checks: { db: true } })
    .mockResolvedValueOnce({ ok: false, checks: { db: false } });
  const deps = { getVersion, checkReadiness };
  const live = livenessRoute({ deps });
  const ready = readinessRoute({ deps });
  const version = versionRoute({ deps });
  expect([live.path, ready.path, version.path]).toEqual(['/health', '/ready', '/version']);
  expect(await (await live.handler(args)).json()).toEqual({ ok: true, version: '1.2.3' });
  expect(checkReadiness).not.toHaveBeenCalled();
  expect(await (await ready.handler(args)).json()).toEqual({ ok: true, ready: true, version: '1.2.3', checks: { db: true } });
  const failure = await ready.handler(args);
  expect(failure.status).toBe(503);
  expect(await failure.json()).toEqual({ error: { code: 'SERVICE_UNAVAILABLE', message: 'service not ready', details: { checks: { db: false } } } });
  expect(await (await version.handler(args)).json()).toEqual({ version: '1.2.3' });
});


it('owns the shared probe factories in HTTP Kit, not in the Core server contract', () => {
  for (const factory of ['defineLivenessRoute', 'defineReadinessRoute', 'defineVersionRoute']) {
    expect(coreServer).not.toHaveProperty(factory);
    expect(health).toHaveProperty(factory, expect.any(Function));
  }
});
