import { describe, expect, it } from 'vitest';
import type { AuthorizeFn } from '@jini-ai/core/contracts/events';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { RouteRefusalError } from '@jini-ai/core/errors/route-refusal';
import {
  observabilityStatusRoute, observabilitySelfTestRoute,
  type AdminObservabilityStatusRouteDeps, type AdminObservabilitySelfTestRouteDeps,
} from '../observability-status.js';

const RAW = { body: {}, query: {}, params: { workspaceId: 'ws' } };
const configured = {} as ObservabilityPort;

function statusDeps(overrides: Partial<AdminObservabilityStatusRouteDeps> = {}): AdminObservabilityStatusRouteDeps {
  return { workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'owner' }), observability: configured, serviceName: 'svc', ...overrides };
}

async function refusal(promise: unknown): Promise<RouteRefusalError> {
  const error = await Promise.resolve(promise).then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(RouteRefusalError);
  return error as RouteRefusalError;
}

function getStatus(deps: AdminObservabilityStatusRouteDeps, { deny = false }: { deny?: boolean } = {}) {
  const asked: unknown[] = [];
  const authorize = async (args: { permission: string; entityType: string }) => {
    asked.push(args);
    if (deny) throw new RouteRefusalError({ status: 403, body: { error: 'denied' } });
  };
  const parsed = observabilityStatusRoute.parse(RAW);
  if (!parsed.ok) throw new Error('parse must be total');
  return { asked, result: observabilityStatusRoute.handle({ input: parsed.value, deps, context: { id: 'owner' }, authorize }, {}) };
}

function postSelfTest(deps: AdminObservabilitySelfTestRouteDeps) {
  const parsed = observabilitySelfTestRoute.parse(RAW);
  if (!parsed.ok) throw new Error('parse must be total');
  return observabilitySelfTestRoute.handle({ input: parsed.value, deps, context: { id: 'owner' } }, {});
}

describe('observabilityStatusRoute', () => {
  it('keeps the methods and byte-identical paths', () => {
    expect([observabilityStatusRoute.method, observabilityStatusRoute.path]).toEqual(['get', '/api/admin/v1/workspaces/:workspaceId/system/observability-status']);
    expect([observabilitySelfTestRoute.method, observabilitySelfTestRoute.path]).toEqual(['post', '/api/admin/v1/workspaces/:workspaceId/system/observability/self-test']);
  });

  it('authorizes system.read and reports a configured port under the injected service name', async () => {
    const { asked, result } = getStatus(statusDeps());
    expect(await result).toEqual({ ok: true, value: { enabled: true, serviceName: 'svc' } });
    expect(asked).toEqual([{ permission: 'system.read', entityType: 'observability' }]);
  });

  it('reports the no-op port as disabled with a null service name', async () => {
    const { result } = getStatus(statusDeps({ observability: createNoopObservabilityPort({}) }));
    expect(await result).toEqual({ ok: true, value: { enabled: false, serviceName: null } });
  });

  it('prefers the bound enabled probe and adds provider status and the self-test permission', async () => {
    const raw: Parameters<AuthorizeFn>[0][] = [];
    const { result } = getStatus(statusDeps({
      observability: createNoopObservabilityPort({}), observabilityEnabled: () => true,
      telemetryStatus: () => [{ id: 'p' }], runSelfTest: async () => { throw new Error('a read never runs it'); },
      authorize: async (args) => { raw.push(args); return { allowed: false, reason: 'read-only' }; },
    }));
    expect(await result).toEqual({ ok: true, value: { enabled: true, serviceName: 'svc', providers: [{ id: 'p' }], canRunSelfTest: false } });
    expect(raw).toEqual([{ principalId: 'owner', permission: 'system.write', workspaceId: 'ws', entityType: 'observability' }]);
  });

  it('never reads the provider state when system.read is refused', async () => {
    let reads = 0;
    const { result } = getStatus(statusDeps({ observabilityEnabled: () => { reads++; return true; } }), { deny: true });
    await refusal(result);
    expect(reads).toBe(0);
  });
});

describe('observabilitySelfTestRoute', () => {
  it('answers its own 403 copy when system.write is refused, before any run', async () => {
    let runs = 0;
    const error = await refusal(postSelfTest({ workspaceId: 'ws', authorize: async () => ({ allowed: false, reason: 'no' }), runSelfTest: async () => { runs++; return {}; } }));
    expect(error.response).toEqual({ status: 403, body: { error: 'not authorized to run the observability self-test', code: 'FORBIDDEN' } });
    expect(runs).toBe(0);
  });

  it('answers 503 when no self-test is bound', async () => {
    const error = await refusal(postSelfTest({ workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'owner' }) }));
    expect(error.response).toEqual({ status: 503, body: { error: 'observability self-test is unavailable' } });
  });

  it('relays the bound self-test result', async () => {
    let runs = 0;
    const result = await postSelfTest({ workspaceId: 'ws', authorize: async () => ({ allowed: true, reason: 'owner' }),
      runSelfTest: async () => { runs++; return { saved: 'pass' }; } });
    expect(result).toEqual({ ok: true, value: { saved: 'pass' } });
    expect(runs).toBe(1);
  });
});

it('does not read provider status when the route authorizer is unwired', async () => {
  let reads = 0;
  const deps = statusDeps({ telemetryStatus: () => { reads++; return 'private provider status'; } });
  await expect(observabilityStatusRoute.handle({ input: {}, deps, context: { id: 'owner' } }))
    .rejects.toThrow('observability-status route has no authorizer');
  expect(reads).toBe(0);
});

it('cannot run the self-test without an authenticated principal', async () => {
  let runs = 0;
  const deps = statusDeps({ runSelfTest: async () => { runs++; return {}; } });
  await expect(observabilitySelfTestRoute.handle({ input: {}, deps })).rejects.toThrow('observability route has no authenticated principal');
  expect(runs).toBe(0);
});
