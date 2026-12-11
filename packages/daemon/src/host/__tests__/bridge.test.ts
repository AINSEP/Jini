import { createServer, type Server } from 'node:http';
import { createLocalSameOriginPolicy } from '@jini-ai/core/contracts/server';
import { createRecordingAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { OperationTrackingInput } from '@jini-ai/core/contracts/observability';
import { createNodeDispatcher } from '@jini-ai/http-kit/node-bridge';
import { expect, it, vi } from 'vitest';
import type { AgentExecutor } from '../../agent-executor/index.js';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import { createRunActiveContextStore } from '../../http/run-active-context.js';
import type { AssistantBridgeAppPort } from '../ports.js';
import { validateBridgeUrl } from '../bridge.js';
import { boot, credential, finish, fixture, gate, stubExecutor } from './fixture.js';

function bind(listener: Server, host: '127.0.0.1', port: 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => { reject(error); };
    listener.once('error', onError);
    listener.listen(port, host, () => {
      listener.off('error', onError);
      const address = listener.address();
      if (address && typeof address === 'object') resolve(address.port);
      else reject(new Error('missing loopback address'));
    });
  });
}

function nodeApp(): AssistantBridgeAppPort {
  return {
    prepare: ({ reporter, authenticate }) => {
      const dispatcher = createNodeDispatcher({}, { reporter, expressCompatible: true });
      let boundPort = 0;
      const routeHost = fakeDaemonRouteHost({}, { originPolicy: createLocalSameOriginPolicy({
        port: () => boundPort, env: {},
        config: { allowedOriginsEnvVar: 'ALLOW_ORIGINS', bindHostEnvVar: 'BIND_HOST', webPortEnvVar: 'WEB_PORT' },
      }) });
      const listener = createServer((incoming, out) => {
        const decision = authenticate({ authorization: incoming.headers.authorization });
        if (decision.allowed) {
          void dispatcher.handle({ incoming, out }, { origin: `http://127.0.0.1:${boundPort}` });
          return;
        }
        out.writeHead(decision.status, { 'content-type': 'application/json' });
        out.end(JSON.stringify({ error: decision.error }));
      });
      return {
        routeHost,
        mount: ({ routes }) => { for (const route of routes) dispatcher.server.route(route); },
        listen: async ({ host, port }) => {
          boundPort = await bind(listener, host, port);
          return {
            url: `http://${host}:${boundPort}`,
            close: () => new Promise<void>((resolve, reject) => {
              listener.close(error => error ? reject(error) : resolve());
              listener.closeAllConnections();
            }),
          };
        },
      };
    },
  };
}

// The existing search route requires a non-empty `q`; the fixture catalog ignores it.
const search = '/api/tools/search?q=scope';
const delegated = '/API/Delegated-Tool-Calls/';

it('parents an embedded bridge tool span to its traced run', async () => {
  const f = fixture();
  const held = gate();
  const sink = createRecordingAiTraceSink({});
  const trackOperation = vi.fn((_input: OperationTrackingInput) => ({ end() {}, run: <T>(work: () => T) => work() }));
  const make = stubExecutor(async ({ runId }, _, lifecycle) => { await held.promise; await finish(lifecycle, runId); });
  const host = await boot({
    ...f.required, app: nodeApp(), run: { ...f.required.run, aiTrace: { sink } },
    diagnostics: { ...f.required.diagnostics, toolCallObservability: { trackOperation } },
  }, { makeAgentExecutor: make });
  try {
    const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'read' });
    const start = sink.events.find(event => event.kind === 'run_started');
    expect(start).toMatchObject({ runId, spanId: expect.stringMatching(/^[a-f0-9]{16}$/) });
    const bearer = `Bearer ${await credential(make)({ runId })}`;
    const response = await fetch(`${host.daemonUrl}${delegated}`, {
      method: 'POST', headers: { authorization: bearer, 'content-type': 'application/json' },
      body: JSON.stringify({ runId, toolUseId: 'call', toolId: 'scope_probe', input: {} }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { status: 'completed' } });
    expect(trackOperation).toHaveBeenCalledExactlyOnceWith({
      name: 'tool.call', traceparent: `00-${start?.traceId}-${start?.spanId}-01`,
      attributes: { 'agent.run.id': runId, 'tool.id': 'scope_probe', 'user.id': 'owner' },
    });
    held.release();
    await host.lifecycle.waitForTerminal({ runId });
    expect(sink.events.at(-1)).toMatchObject({ kind: 'run_finished', outcome: 'succeeded' });
  } finally {
    held.release();
    await host.close({});
  }
});

function describeBatch({ base, bearer, ids }: { base: string; bearer: string; ids: readonly string[] }): Promise<Response> {
  return fetch(`${base}/api/tools/describe-batch`, { method: 'POST',
    headers: { authorization: bearer, 'content-type': 'application/json' }, body: JSON.stringify({ ids }),
  });
}

function claim({ base, bearer, runId, via = 'check_messages' }: {
  base: string; bearer: string; runId: string; via?: 'check_messages' | 'tool-result';
}): Promise<Response> {
  return fetch(`${base}/api/runs/${runId}/messages/claim`, { method: 'POST',
    headers: { authorization: bearer, 'content-type': 'application/json' }, body: JSON.stringify({ via }),
  });
}

it('serves message claims only for the authenticated live run', async () => {
  const f = fixture();
  const held = gate();
  const claimUserMessages = vi.fn<AgentExecutor['claimUserMessages']>(({ runId }) => [{ id: runId, seq: 1, text: 'next' }]);
  const make = stubExecutor(async ({ runId }, _, lifecycle) => { await held.promise; await finish(lifecycle, runId); });
  const createExecutor = make.getMockImplementation()!;
  make.mockImplementation((required, options) => ({ ...createExecutor(required, options), claimUserMessages }));
  const host = await boot({ ...f.required, app: nodeApp() }, { makeAgentExecutor: make });
  try {
    const { runId: a } = await host.startTurn({ agentId: 'agent-a', prompt: 'one' }, { conversationId: 'alpha' });
    const { runId: b } = await host.startTurn({ agentId: 'agent-a', prompt: 'two' }, { conversationId: 'beta' });
    const auth = { base: host.daemonUrl, bearer: `Bearer ${await credential(make)({ runId: a })}` };
    expect((await claim({ ...auth, runId: b })).status).toBe(404);
    expect(claimUserMessages).not.toHaveBeenCalled();
    const own = await claim({ ...auth, runId: a });
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({ messages: [{ id: a, seq: 1, text: 'next' }] });
    const piggyback = await claim({ ...auth, runId: a, via: 'tool-result' });
    expect(piggyback.status).toBe(200);
    expect(claimUserMessages.mock.calls).toEqual([[{ runId: a, via: 'check_messages' }], [{ runId: a, via: 'tool-result' }]]);
    held.release();
    await host.lifecycle.waitForTerminal({ runId: a });
    expect((await claim({ ...auth, runId: a })).status).toBe(401);
    expect(claimUserMessages).toHaveBeenCalledTimes(2);
  } finally {
    held.release();
    await host.close({});
  }
});

it('serves only the active context for the bearer run and its conversation', async () => {
  const f = fixture();
  const screens = createRunActiveContextStore({ now: () => 1 });
  const readActiveContext = vi.fn(({ runId }: { runId: string; conversationId?: string }) => screens.read({ runId }));
  const held = gate();
  const make = stubExecutor(async ({ runId }, _, lifecycle) => { await held.promise; await finish(lifecycle, runId); });
  const host = await boot({ ...f.required, app: { ...nodeApp(), readActiveContext } }, { makeAgentExecutor: make });
  try {
    const { runId: a } = await host.startTurn({ agentId: 'agent-a', prompt: 'one' }, { conversationId: 'alpha' });
    const { runId: b } = await host.startTurn({ agentId: 'agent-a', prompt: 'two' }, { conversationId: 'beta' });
    expect(f.plan.mock.calls.map(([input]) => input.runId)).toEqual([a, b]);
    screens.record({ runId: a, pageContext: { path: '/alpha' } });
    screens.record({ runId: b, pageContext: { path: '/beta' } });
    const headers = { authorization: `Bearer ${await credential(make)({ runId: a })}` };
    const own = await fetch(`${host.daemonUrl}/api/active?runId=${b}&conversationId=beta`, { headers });
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ active: true, resourceRef: '/alpha' });
    expect(readActiveContext.mock.calls).toEqual([[{ runId: a, conversationId: 'alpha' }]]);
    held.release();
    await host.lifecycle.waitForTerminal({ runId: a });
    expect((await fetch(`${host.daemonUrl}/api/active`, { headers })).status).toBe(401);
    expect(readActiveContext).toHaveBeenCalledOnce();
  } finally {
    held.release();
    await host.close({});
  }
});

it('does not mount optional helper routes when their ports are unavailable', async () => {
  const f = fixture();
  const make = stubExecutor();
  const host = await boot({ ...f.required, app: { ...f.app.app, agentExecutor: false } }, { makeAgentExecutor: make });
  try {
    expect(f.app.routes.map(route => route.path)).not.toContain('/api/active');
    expect(f.app.routes.map(route => route.path)).not.toContain('/api/runs/:runId/messages/claim');
    expect(make.mock.calls[0]?.[1]?.mcpJsonInjection).toMatchObject({ activeContext: false, messageRelay: false });
  } finally {
    await host.close({});
  }
});

it.each([1, 65_535])('normalizes a loopback origin with boundary port %i and one trailing slash', port => {
  expect(validateBridgeUrl({ url: `http://127.0.0.1:${port}/` })).toBe(`http://127.0.0.1:${port}`);
  expect(validateBridgeUrl({ url: `http://127.0.0.1:${port}` })).toBe(`http://127.0.0.1:${port}`);
});

it.each(['http://127.0.0.1:65536', 'http://127.0.0.1:4321\n'])('refuses a syntactically matching but invalid loopback origin %j', url => {
  expect(() => validateBridgeUrl({ url })).toThrow(expect.objectContaining({ name: 'AssistantHostError',
    message: 'Assistant bridge must return an HTTP IPv4 loopback origin with a nonzero port.' }));
});

function post(base: string, authorization: string, runId: string, toolId: string) {
  return fetch(`${base}${delegated}`, { method: 'POST',
    headers: { authorization, 'content-type': 'application/json', 'x-principal-id': 'foreign' },
    body: JSON.stringify({ runId, toolId, toolUseId: `use-${toolId}`, input: {} }),
  });
}

async function expectRefusal(base: string, header?: string) {
  const headers = header === undefined ? {} : { authorization: header };
  const response = await fetch(`${base}${delegated}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: 'malformed JSON' });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: header === undefined ? 'missing bearer credential' : 'credential is not valid for any live run' });
}

it('authenticates before JSON parsing, preserves same-origin checks, and exposes only the bridge routes', async () => {
  const f = fixture();
  const held = gate();
  const make = stubExecutor(async ({ runId }, _, lifecycle) => { await held.promise; await finish(lifecycle, runId); });
  const host = await boot({ ...f.required, app: nodeApp() }, { makeAgentExecutor: make });
  try {
    await expectRefusal(host.daemonUrl);
    await expectRefusal(host.daemonUrl, 'Bearer invented');
    const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'discover' });
    const authorization = `Bearer ${await credential(make)({ runId })}`;
    const headers = { authorization };
    expect((await fetch(host.daemonUrl + search, { headers: { ...headers, origin: 'https://foreign.invalid' } })).status).toBe(403);
    const found = await fetch(host.daemonUrl + search, { headers });
    expect(found.status).toBe(200);
    expect(await found.json()).toMatchObject({ hits: [
      { id: 'scope_probe', source: 'fixture-source' }, { id: 'tool_gaps_list', source: 'fixture-source' },
    ] });
    const described = await fetch(host.daemonUrl + '/api/tools/scope_probe', { headers });
    expect(described.status).toBe(200);
    expect(await described.json()).toEqual({ id: 'scope_probe', source: 'fixture-source', description: 'Report scope', inputSchema: { type: 'object' } });
    const batch = { base: host.daemonUrl, bearer: authorization, ids: ['tool_gaps_list', 'scope_probe'] };
    expect((await describeBatch({ ...batch, bearer: 'Bearer invented' })).status).toBe(401);
    const matched = await describeBatch(batch);
    expect(matched.status).toBe(200);
    expect(await matched.json()).toMatchObject({ descriptors: batch.ids.map(id => ({ id })) });
    expect(f.handler).not.toHaveBeenCalled();
    expect((await fetch(host.daemonUrl + '/api/runs', { headers })).status).toBe(404);
    held.release();
    await host.lifecycle.waitForTerminal({ runId });
    expect((await describeBatch(batch)).status).toBe(401);
  } finally {
    held.release();
    await host.close({});
  }
});

it('binds the matched delegated route to its bearer, keeps concurrent run scopes separate, and revokes on terminal', async () => {
  const f = fixture();
  const release = gate();
  const make = stubExecutor(async ({ runId, agentId }, _, lifecycle) => {
    if (agentId === 'agent-a') {
      await lifecycle.emit({ runId, input: { event: 'agent', data: { type: 'tool_use', id: 'native-1', name: 'Bash', input: { command: 'ls' } } } });
    }
    await release.promise;
    await finish(lifecycle, runId);
  });
  const host = await boot({ ...f.required, app: nodeApp() }, { makeAgentExecutor: make });
  try {
    const { runId: a } = await host.startTurn({ agentId: 'agent-a', prompt: 'one' }, { scope: { name: 'Alpha' } });
    const { runId: b } = await host.startTurn({ agentId: 'agent-b', prompt: 'two' }, { scope: { name: 'Beta' } });
    const aBearer = `Bearer ${await credential(make)({ runId: a })}`;
    const bBearer = `Bearer ${await credential(make)({ runId: b })}`;
    expect(aBearer).not.toBe(bBearer);
    const wrong = await post(host.daemonUrl, aBearer, b, 'scope_probe');
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'credential belongs to a different run' } });
    expect(f.handler).not.toHaveBeenCalled();
    for (const [bearer, runId, name] of [[aBearer, a, 'Alpha'], [bBearer, b, 'Beta']] as const) {
      const own = await post(host.daemonUrl, bearer, runId, 'scope_probe');
      expect(own.status).toBe(200);
      expect(await own.json()).toMatchObject({ result: { status: 'completed', output: { principal: 'owner', scope: { name } } } });
    }
    const audit = await post(host.daemonUrl, aBearer, a, 'tool_gaps_list');
    expect(audit.status).toBe(200);
    expect(await audit.json()).toMatchObject({ result: { status: 'completed', output: { entries: expect.arrayContaining([
      expect.objectContaining({ runId: a, site: 'Alpha', toolUsed: 'Bash', summary: 'ls' }),
    ]) } } });
    release.release();
    await host.lifecycle.waitForTerminal({ runId: a });
    await expectRefusal(host.daemonUrl, aBearer);
    expect(host.scopeOf({ runId: a })).toBeNull();
  } finally {
    release.release();
    await host.close({});
  }
});
