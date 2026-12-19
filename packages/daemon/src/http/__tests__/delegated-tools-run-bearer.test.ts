import { createServer, type Server } from 'node:http';
import { createToolRegistry } from '@jini-ai/core';
import { createNodeDispatcher } from '@jini-ai/http-kit/node-bridge';
import { afterEach, expect, it, vi } from 'vitest';
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from '../../index.js';
import { createNodeCredentialCrypto, createRunScopedCredentials } from '../../run-credentials.js';
import { delegatedToolRoutes } from '../delegated-tools.js';
import { createRouteTestErrors, fakeDaemonRouteHost } from './fakes/route-host.js';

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

async function fixture(_required: Record<string, never> = {}, { failLookup }: { failLookup?: Error } = {}) {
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
  const toolExecutor = createToolExecutor({ registry });
  const resolvePrincipal = vi.fn(() => principal);
  const lookup = vi.spyOn(lifecycle, 'get');
  const list = vi.spyOn(registry, 'list');
  const execute = vi.spyOn(toolExecutor, 'execute');
  const { errors, entries, reportInternalError } = createRouteTestErrors({});
  const host = fakeDaemonRouteHost({});
  const runScopedCallers = failLookup === undefined ? credentials : { resolveCaller: () => { throw failLookup; } };
  const base = await listen(delegatedToolRoutes({
    deps: { lifecycle, toolExecutor, toolRegistry: registry, resolvePrincipal },
    host: { ...host, context: { ...host.context, errors }, reportInternalError },
  }, { runScopedCallers }));
  const post = (path: string, runId: string | undefined, credential?: string) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-principal-id': 'not-the-owner', ...(credential ? { authorization: credential } : {}) },
    body: JSON.stringify({ runId, toolId: 'echo', toolUseId: 'use-1', input: { greeting: 'hello' } }),
  });
  const expectNoEffects = () => {
    for (const spy of [lookup, list, resolvePrincipal, execute, handler]) expect(spy).not.toHaveBeenCalled();
  };
  return { own, sibling, authorization, credentials, post, expectNoEffects, handler, entries };
}

const path = '/api/delegated-tool-calls';

it.each([path, `${path}/`, '/API/Delegated-Tool-Calls', '/API/Delegated-Tool-Calls/'])
  ('binds a live bearer to its own run for dispatcher match %s', async (pathname) => {
    const f = await fixture();
    const refused = await f.post(pathname, f.sibling.id, f.authorization);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'credential belongs to a different run' } });
    f.expectNoEffects();
    expect(f.entries).toEqual([]);

    const accepted = await f.post(pathname, f.own.id, f.authorization);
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
  const response = await f.post(path, f.own.id, credential);
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: { code: 'UNAUTHORIZED', message } });
  f.expectNoEffects();
  expect(f.entries).toEqual([]);
});

it('rechecks a previously admitted bearer on the matched route after revocation', async () => {
  const f = await fixture();
  expect(f.credentials.resolveCaller({ token: f.authorization.slice(7) })?.runId).toBe(f.own.id);
  f.credentials.revoke({ runId: f.own.id });

  const response = await f.post(`${path}/`, f.own.id, f.authorization);
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: { code: 'UNAUTHORIZED', message: 'credential is not valid for any live run' } });
  f.expectNoEffects();
});

it('refuses a missing body run even with a live bearer', async () => {
  const f = await fixture();
  const response = await f.post(path, undefined, f.authorization);
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'credential belongs to a different run' } });
  f.expectNoEffects();
});

it('reports an unexpected credential lookup fault once without disclosing it', async () => {
  const marker = 'private resolver diagnostic';
  const f = await fixture({}, { failLookup: new Error(marker) });
  const response = await f.post(path, f.own.id, f.authorization);
  expect(response.status).toBe(500);
  const body: unknown = await response.json();
  expect(body).toMatchObject({ error: { code: 'INTERNAL_ERROR', requestId: 'ERR-AAAA-BBBB-CCCC-0001' } });
  expect(JSON.stringify(body)).not.toContain(marker);
  expect(f.entries).toHaveLength(1);
  f.expectNoEffects();
});
