import { createServer, type Server } from 'node:http';
import { createToolRegistry } from '@jini-ai/core';
import type { OperationTrackingInput } from '@jini-ai/core/contracts/observability';
import { createNodeDispatcher } from '@jini-ai/http-kit/node-bridge';
import { afterEach, expect, it, vi } from 'vitest';
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from '../../index.js';
import { createNodeCredentialCrypto, createRunScopedCredentials } from '../../run-credentials.js';
import { delegatedToolRoutes } from '../delegated-tools.js';
import { createRouteTestErrors, fakeDaemonRouteHost } from './fakes/route-host.js';
import { withToolCallObservability } from '../../tool-recovery/observability.js';

let server: Server | undefined;
afterEach(async () => {
  const listener = server;
  server = undefined;
  if (listener?.listening) await new Promise<void>((resolve, reject) => {
    listener.close(error => error ? reject(error) : resolve());
    listener.closeAllConnections();
  });
});

async function listen(routes: ReturnType<typeof delegatedToolRoutes>): Promise<string> {
  const dispatcher = createNodeDispatcher({}, { expressCompatible: true });
  for (const route of routes) dispatcher.server.route(route);
  const listener = createServer((incoming, out) => { void dispatcher.handle({ incoming, out }); });
  server = listener;
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  if (address === null || typeof address === 'string') throw new Error('expected an IPv4 listener');
  return `http://127.0.0.1:${address.port}`;
}

async function fixture(_required: Record<string, never> = {}, { failLookup, observe = false }: { failLookup?: Error; observe?: boolean } = {}) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run: own } = await lifecycle.start({ contextRef: 'own' });
  const { run: sibling } = await lifecycle.start({ contextRef: 'sibling' });
  const principal = { id: 'owner' };
  const live = new Map([[own.id, principal.id], [sibling.id, principal.id]]);
  const credentials = createRunScopedCredentials({ crypto: createNodeCredentialCrypto({}), principalOfLiveRun: ({ runId }) => live.get(runId) });
  const authorization = `Bearer ${credentials.mint({ runId: own.id })}`;
  const registry = createToolRegistry({});
  const handler = vi.fn(async ({ input, principal: caller }: { input: unknown; principal: { id: string } }) => ({ input, caller: caller.id }));
  registry.register({ descriptor: { id: 'echo', inputSchema: { type: 'object' } }, policy: { authorize: () => 'allow' }, handler });
  const raw = createToolExecutor({ registry });
  const trackOperation = vi.fn((_input: OperationTrackingInput) => ({ end() {}, run: <T>(fn: () => T) => fn() }));
  const { errors, entries, reportInternalError } = createRouteTestErrors({});
  const toolExecutor = observe ? withToolCallObservability({ inner: raw, reporter: errors.reporter, observability: { trackOperation } }) : raw;
  const resolvePrincipal = vi.fn(() => principal);
  const lookup = vi.spyOn(lifecycle, 'get');
  const list = vi.spyOn(registry, 'list');
  const execute = vi.spyOn(toolExecutor, 'execute');
  const host = fakeDaemonRouteHost({});
  const runScopedCallers = failLookup === undefined ? credentials : { resolveCaller: () => { throw failLookup; } };
  const base = await listen(delegatedToolRoutes({
    deps: { lifecycle, toolExecutor, toolRegistry: registry, resolvePrincipal },
    host: { ...host, context: { ...host.context, errors }, reportInternalError },
  }, { runScopedCallers }));
  const post = ({ path, runId, credential, traceparent }: { path: string; runId: string | undefined; credential?: string | undefined; traceparent?: string | undefined }) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-principal-id': 'not-the-owner', ...(credential ? { authorization: credential } : {}), ...(traceparent ? { traceparent } : {}) },
    body: JSON.stringify({ runId, toolId: 'echo', toolUseId: 'use-1', input: { greeting: 'hello' } }),
  });
  const expectNoEffects = () => {
    for (const spy of [lookup, list, resolvePrincipal, execute, handler]) expect(spy).not.toHaveBeenCalled();
  };
  return { own, sibling, authorization, credentials, post, expectNoEffects, handler, entries, trackOperation, lifecycle };
}

const path = '/api/delegated-tool-calls';

it('uses callback metadata only within the authenticated run’s current trace', async () => {
  const f = await fixture({}, { observe: true });
  const runId = f.own.id;
  const active = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
  const perCall = `00-${'a'.repeat(32)}-${'c'.repeat(16)}-00`;
  const continuation = `00-${'d'.repeat(32)}-${'e'.repeat(16)}-01`;
  f.lifecycle.setActiveTraceparent?.({ runId, traceparent: active });

  const foreign = await f.post({ path, runId: f.sibling.id, credential: f.authorization, traceparent: perCall });
  expect(foreign.status).toBe(403);
  f.expectNoEffects();
  expect(f.trackOperation).not.toHaveBeenCalled();

  const call = async ({ supplied, expected }: { supplied?: string; expected?: string }) => {
    const response = await f.post({ path, runId, credential: f.authorization, traceparent: supplied });
    expect(response.status).toBe(200);
    expect(f.trackOperation).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'tool.call' }));
    expect(f.trackOperation.mock.lastCall?.[0].traceparent).toBe(expected);
  };
  await call({ supplied: perCall, expected: perCall });
  await call({ supplied: `00-${'a'.repeat(32)}-${'0'.repeat(16)}-01`, expected: active });
  await call({ supplied: continuation, expected: active });
  await f.lifecycle.finish({ runId, status: 'failed', code: 1, signal: null, resumable: true });
  await f.lifecycle.resume({ runId });
  await call({ supplied: perCall });
  f.lifecycle.setActiveTraceparent?.({ runId, traceparent: continuation });
  await call({ supplied: perCall, expected: continuation });
  await call({ expected: continuation });
});

it.each([path, `${path}/`, '/API/Delegated-Tool-Calls', '/API/Delegated-Tool-Calls/'])
  ('binds a live bearer to its own run for dispatcher match %s', async (pathname) => {
    const f = await fixture();
    const refused = await f.post({ path: pathname, runId: f.sibling.id, credential: f.authorization });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'credential belongs to a different run' } });
    f.expectNoEffects();
    expect(f.entries).toEqual([]);

    const accepted = await f.post({ path: pathname, runId: f.own.id, credential: f.authorization });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ result: { status: 'completed', output: { input: { greeting: 'hello' }, caller: 'owner' } } });
    expect(f.handler).toHaveBeenCalledTimes(1);
  });

it.each([
  [undefined, 'missing bearer credential'],
  ['Basic value', 'missing bearer credential'],
  ['Bearer proxy-token', 'credential is not valid for any live run'],
] as const)('refuses unauthenticated requests before any lookup (%s)', async (credential, message) => {
  const f = await fixture();
  const response = await f.post({ path, runId: f.own.id, credential });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: { code: 'UNAUTHORIZED', message } });
  f.expectNoEffects();
  expect(f.entries).toEqual([]);
});

it('rechecks a previously admitted bearer on the matched route after revocation', async () => {
  const f = await fixture();
  expect(f.credentials.resolveCaller({ token: f.authorization.slice(7) })?.runId).toBe(f.own.id);
  f.credentials.revoke({ runId: f.own.id });

  const response = await f.post({ path: `${path}/`, runId: f.own.id, credential: f.authorization });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: { code: 'UNAUTHORIZED', message: 'credential is not valid for any live run' } });
  f.expectNoEffects();
});

it('refuses a missing body run even with a live bearer', async () => {
  const f = await fixture();
  const response = await f.post({ path, runId: undefined, credential: f.authorization });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'credential belongs to a different run' } });
  f.expectNoEffects();
});

it('reports an unexpected credential lookup fault once without disclosing it', async () => {
  const marker = 'private resolver diagnostic';
  const f = await fixture({}, { failLookup: new Error(marker) });
  const response = await f.post({ path, runId: f.own.id, credential: f.authorization });
  expect(response.status).toBe(500);
  const body: unknown = await response.json();
  expect(body).toMatchObject({ error: { code: 'INTERNAL_ERROR', requestId: 'ERR-AAAA-BBBB-CCCC-0001' } });
  expect(JSON.stringify(body)).not.toContain(marker);
  expect(f.entries).toHaveLength(1);
  f.expectNoEffects();
});
