import { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { createToolRegistry } from '@jini-ai/core';
import { buildMcpBridgeDelivery, computeChildEnv, createToolExecutor } from '@jini-ai/daemon';
import { createRunToolViews, describeEngineCapabilities, type RunToolViews } from '@jini-ai/daemon/host';
import { createRunScopedCredentials, type RunScopedCredentials } from '@jini-ai/daemon/run-credentials';
import { expect, it, vi } from 'vitest';
import { serve } from '../../bin/serve.js';
import { assembleRunToolHost } from '../run-tool-host.js';
import { createMcpToolServer, type McpTransportLike } from '../tool-server.js';
import { createToolServerCapture } from './tool-server-capture.fixture.js';

const principal = { id: 'owner' };
const features = { dataCards: ['ui.render'], externalWebTools: ['weather.get'] };
const agy = { id: 'antigravity', externalMcpInjection: 'env-passthrough' as const };

async function scopes() {
  const localRegistry = createToolRegistry({});
  for (const id of ['weather.get', 'ui.render']) localRegistry.register({
    descriptor: { id, description: id, readOnly: true, inputSchema: { type: 'object' } },
    policy: { authorize: () => 'allow' }, handler: async () => ({
      content: [{ type: 'text', text: JSON.stringify({ tool: id, delivered: true }) }],
    }),
  });
  const localExecutor = createToolExecutor({ registry: localRegistry });
  const views = createRunToolViews<string>({ localRegistry, localExecutor, catalogFor: ({ scope, registry }) => ({
    search: () => scope === 'visible' ? registry.list({}).map(tool => ({ id: tool.id, description: tool.id, source: 'host', score: 1 })) : [],
    describe: ({ id }) => scope === 'visible' && registry.list({}).some(tool => tool.id === id)
      ? { ...registry.list({}).find(tool => tool.id === id)!, description: id, source: 'host' } : null,
  }) });
  await views.prepare({ runId: 'a', scope: 'visible', principal });
  await views.prepare({ runId: 'b', scope: 'hidden', principal });
  const live = new Set(['a', 'b']);
  let next = 0;
  const credentials = createRunScopedCredentials({
    principalOfLiveRun: ({ runId }) => live.has(runId) ? principal.id : undefined,
    crypto: { mintToken: () => `fixture-${++next}`, digest: ({ token }) => `digest:${token}` },
  });
  return { views, credentials, live };
}

/** Only HTTP is simulated: credential ownership, scoped discovery, and execution use real owners. */
function daemonFetch({ views, credentials }: { views: RunToolViews<string>; credentials: RunScopedCredentials }): typeof fetch {
  return async (input, init) => {
    const token = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
    const caller = credentials.resolveCaller({ token });
    if (!caller) return Response.json({}, { status: 401 });
    const view = views.get({ runId: caller.runId })!;
    const url = new URL(String(input));
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.runId !== caller.runId || !view.registry.has({ toolId: body.toolId })) return Response.json({}, { status: 404 });
      const result = await view.executor.execute({ principal, run: { id: caller.runId }, toolId: body.toolId, input: body.input });
      return Response.json({ result });
    }
    if (url.pathname === '/api/tools/search') return Response.json({ hits: view.catalog!.search({ query: url.searchParams.get('q')! }) });
    const entry = view.catalog!.describe({ id: decodeURIComponent(url.pathname.slice('/api/tools/'.length)) });
    return entry ? Response.json(entry) : Response.json({}, { status: 404 });
  };
}

const bridgeOptions = { command: 'node', args: ['/bridge/serve.js'], daemonUrl: 'http://127.0.0.1:4321', componentCatalog: true };

async function deliveredHost({ runId, credentials, fetchImpl }: { runId: string; credentials: RunScopedCredentials; fetchImpl: typeof fetch }) {
  const delivery = buildMcpBridgeDelivery({ cwd: '/work', runId, mechanism: 'env-passthrough',
    options: bridgeOptions, credential: credentials.mint({ runId }),
  });
  const env = computeChildEnv({ spawnEnv: { HOME: '/operator/home' }, mcpBridge: delivery });
  return hostFrom({ env, fetchImpl });
}

/** Run the tool server exactly as a CLI would start it: everything it knows comes from `env`. */
async function hostFrom({ env, fetchImpl }: { env: NodeJS.ProcessEnv; fetchImpl: typeof fetch }) {
  const assembled = await assembleRunToolHost({ runId: env.JINI_RUN_ID!, resolveBaseUrl: () => env.JINI_DAEMON_URL! }, {
    credential: env.JINI_DAEMON_TOKEN!, componentCatalog: env.JINI_COMPONENT_CATALOG === '1', fetchImpl,
  });
  const capture = createToolServerCapture();
  const transport: McpTransportLike = { close: async () => { transport.onclose?.(); } };
  const server = createMcpToolServer(assembled.required, { ...assembled.options,
    stdin: new EventEmitter() as Readable, createServer: () => capture.server, createTransport: () => transport,
  });
  const running = server.run({});
  await capture.ready;
  return { ...capture, env, close: async () => { await transport.close({}); await running; } };
}

it('gives an agy ACP session its own server settings, so a leftover global entry cannot act for the run', async () => {
  const f = await scopes();
  const token = f.credentials.mint({ runId: 'a' });
  const delivery = buildMcpBridgeDelivery({ cwd: '/work', runId: 'a', mechanism: 'acp-merge', options: bridgeOptions, credential: token });
  if (delivery?.kind !== 'acp-merge') throw new Error('expected a session delivery');
  const agyEnv = computeChildEnv({ spawnEnv: { HOME: '/operator/home' }, mcpBridge: delivery });
  expect(agyEnv).toEqual({ HOME: '/operator/home' });

  // `agy` starts an entry from its global config with its own env: no run id, so it stops at once.
  const writeErr = vi.fn();
  const exit = vi.fn();
  const fetchImpl = vi.fn();
  await serve({}, { env: agyEnv, writeErr, exit: exit as unknown as (args: { code: number }) => never, fetchImpl });
  expect(exit).toHaveBeenCalledExactlyOnceWith({ code: 1 });
  expect(writeErr).toHaveBeenCalledExactlyOnceWith({ text: expect.stringContaining('missing required JINI_RUN_ID') });
  expect(fetchImpl).not.toHaveBeenCalled();

  const env = delivery.mcpServers[0]!.env as Record<string, string>;
  expect(env).toMatchObject({ JINI_RUN_ID: 'a', JINI_DAEMON_URL: bridgeOptions.daemonUrl, JINI_DAEMON_TOKEN: token, JINI_COMPONENT_CATALOG: '1' });
  const session = await hostFrom({ env, fetchImpl: daemonFetch(f) });
  try {
    expect((await session.call('describe_tool', { id: 'weather.get' })).isError).toBeUndefined();
  } finally { await session.close(); await f.views.close({}); }
});

it('delivers scoped host web/card tools through the agy environment without widening another run', async () => {
  const f = await scopes();
  const fetchImpl = daemonFetch(f);
  const a = await deliveredHost({ runId: 'a', credentials: f.credentials, fetchImpl });
  const b = await deliveredHost({ runId: 'b', credentials: f.credentials, fetchImpl });
  const publishedNames = new Map<string, string>();
  try {
    expect(a.env.HOME).toBe('/operator/home');
    expect(a.env.JINI_RUN_ID).toBe('a');
    expect(b.env.JINI_RUN_ID).toBe('b');
    expect(a.env.JINI_DAEMON_TOKEN).not.toBe(b.env.JINI_DAEMON_TOKEN);
    for (const id of ['weather.get', 'ui.render']) {
      expect((await a.call('describe_tool', { id })).isError).toBeUndefined();
      const published = (await a.list()).tools.find(tool => tool.annotations?.title === id)!;
      expect(published.name).toMatch(new RegExp(`^tool_${id.replace('.', '_')}_[0-9a-f]{8}$`));
      publishedNames.set(id, published.name);
      expect((await b.call('describe_tool', { id })).isError).toBe(true);
      expect((await b.list()).tools.some(tool => tool.annotations?.title === id)).toBe(false);
      expect((await a.call(published.name, {})).content).toEqual([{ type: 'text', text: JSON.stringify({ tool: id, delivered: true }) }]);
      expect((await b.call('execute_delegated_tool', { toolId: id, input: {} })).isError).toBe(true);
    }
    const metadata = (runId: string) => describeEngineCapabilities({ def: agy }, {
      toolIds: features, visibleToolIds: f.views.get({ runId })!.registry.list({}).map(tool => tool.id),
    });
    expect(metadata('a').dataCards).toEqual({ state: 'available', toolIds: ['ui.render'] });
    expect(metadata('b').externalWebTools).toEqual({ state: 'unavailable', toolIds: [] });
    f.live.delete('a');
    f.credentials.revoke({ runId: 'a' });
    expect((await a.call(publishedNames.get('weather.get')!, {})).isError).toBe(true);
  } finally { await Promise.all([a.close(), b.close()]); await f.views.close({}); }
});
