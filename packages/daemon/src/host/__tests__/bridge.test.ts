import { createServer, type Server } from 'node:http';
import { createLocalSameOriginPolicy } from '@jini-ai/core/contracts/server';
import { createNodeDispatcher } from '@jini-ai/http-kit/node-bridge';
import { expect, it } from 'vitest';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import type { AssistantBridgeAppPort } from '../ports.js';
import { validateBridgeUrl } from '../bridge.js';
import { createDelegatedResultCorrelation } from '../../delegated-result-correlation.js';
import { createNodeCredentialCrypto } from '../../run-credentials.js';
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

it('normalizes the optional root slash and rejects ports above the TCP limit', () => {
  expect(validateBridgeUrl({ url: 'http://127.0.0.1:65535/' })).toBe('http://127.0.0.1:65535');
  expect(validateBridgeUrl({ url: 'http://127.0.0.1:1' })).toBe('http://127.0.0.1:1');
  expect(() => validateBridgeUrl({ url: 'http://127.0.0.1:65536' })).toThrow(
    Object.assign(new Error('Assistant bridge must return an HTTP IPv4 loopback origin with a nonzero port.'), { name: 'AssistantHostError' }));
});

it('records delegated results in the correlation store supplied by the host', async () => {
  const f = fixture();
  const held = gate();
  const correlation = createDelegatedResultCorrelation({ crypto: createNodeCredentialCrypto({}) });
  const content = [{ type: 'image', mimeType: 'image/png', data: 'PIXELS' }];
  const make = stubExecutor(async ({ runId }, _, lifecycle) => { await held.promise; await finish(lifecycle, runId); });
  const host = await boot({ ...f.required, app: nodeApp(),
    run: { ...f.required.run, executorOptions: { ...f.required.run.executorOptions, delegatedResultCorrelation: correlation } },
    tools: { ...f.required.tools, build: () => [{ descriptor: { id: 'capture' },
      policy: { authorize: () => 'allow' }, handler: async () => ({ content }) }] },
  }, { makeAgentExecutor: make });
  try {
    const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'capture' });
    const response = await post(host.daemonUrl, `Bearer ${await credential(make)({ runId })}`, runId, 'capture');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { status: 'completed', output: { content } } });
    expect(correlation.matches({ runId, toolUseId: 'use-capture', content, isError: false })).toBe(true);
    expect(correlation.matches({ runId, toolUseId: 'another-call', content, isError: false })).toBe(false);
  } finally { held.release(); await host.close({}); }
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
    expect((await fetch(host.daemonUrl + '/api/runs', { headers })).status).toBe(404);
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
