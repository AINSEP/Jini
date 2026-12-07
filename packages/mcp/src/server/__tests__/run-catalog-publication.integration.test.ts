import { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { createRunToolViews, type RunToolView } from '@jini-ai/daemon/host';
import { expect, it } from 'vitest';
import { assembleRunToolHost } from '../run-tool-host.js';
import { createMcpToolServer, type McpTransportLike } from '../tool-server.js';
import { createToolServerCapture } from './tool-server-capture.fixture.js';

async function viewsFixture() {
  const localRegistry = createToolRegistry({});
  localRegistry.register({ descriptor: { id: 'private_tool', description: 'Private tool', readOnly: true, inputSchema: { type: 'object' } },
    policy: { authorize: () => 'allow' }, handler: async () => 'ok' });
  const localExecutor = createToolExecutor({ registry: localRegistry });
  const views = createRunToolViews({ localRegistry, localExecutor,
    catalogFor: ({ scope, registry }) => ({
      search: () => scope === 'b' ? [{ id: 'private_tool', description: 'Private tool', source: 'scope', score: 1 }] : [],
      describe: ({ id }) => scope === 'b' && id === 'private_tool'
        ? { ...registry.list({})[0]!, id, description: 'Private tool', source: 'scope' } : null,
    }),
  });
  for (const runId of ['a', 'b']) await views.prepare({ runId, scope: runId, principal: { id: 'owner' } });
  return views;
}

// Mock only the HTTP transport; catalog omission and MCP publication both use production code.
function catalogFetch({ view, token }: { view: RunToolView; token: string }): typeof fetch {
  return async (input, init) => {
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${token}`) return Response.json({}, { status: 401 });
    const url = new URL(String(input));
    if (url.pathname === '/api/tools/search') return Response.json({ hits: view.catalog!.search({ query: url.searchParams.get('q')! }) });
    const entry = view.catalog!.describe({ id: decodeURIComponent(url.pathname.slice('/api/tools/'.length)) });
    return entry ? Response.json(entry) : Response.json({ error: { code: 'NOT_FOUND', message: 'tool not found' } }, { status: 404 });
  };
}

async function mcpFixture({ view, runId }: { view: RunToolView; runId: string }) {
  const token = `token-${runId}`;
  const fetchImpl = catalogFetch({ view, token });
  const input = { runId, resolveBaseUrl: () => 'http://daemon.invalid' };
  const assembled = await assembleRunToolHost(input, { credential: token, fetchImpl });
  const capture = createToolServerCapture();
  const transport: McpTransportLike = { close: async () => { transport.onclose?.(); } };
  const server = createMcpToolServer(assembled.required, { ...assembled.options,
    stdin: new EventEmitter() as Readable,
    createServer: () => capture.server, createTransport: () => transport });
  const running = server.run({});
  await capture.ready;
  return { ...capture, input, fetchImpl, token, close: async () => { await transport.close({}); await running; } };
}

it('cannot publish a hidden tool through describe or startup ids while another run can publish it', async () => {
  const views = await viewsFixture();
  const a = await mcpFixture({ view: views.get({ runId: 'a' })!, runId: 'a' });
  const b = await mcpFixture({ view: views.get({ runId: 'b' })!, runId: 'b' });
  try {
    const before = (await a.list()).tools.map(tool => tool.name);
    expect(before).not.toContain('private_tool');
    const search = await a.call('search_tools', { query: 'private' });
    expect(search.isError).toBeUndefined();
    const guidance = { matched: false, nearest: [], hint: 'This capability is not available here. Tell the user instead of searching again.' };
    expect(search.content).toEqual([{ type: 'text', text: '[]' }, { type: 'text', text: JSON.stringify(guidance) }]);
    expect(search.structuredContent).toEqual(guidance);
    expect((await a.call('describe_tool', { id: 'private_tool' })).isError).toBe(true);
    expect((await a.list()).tools.map(tool => tool.name)).toEqual(before);
    expect((await b.call('describe_tool', { id: 'private_tool' })).isError).toBeUndefined();
    expect((await b.list()).tools.find(tool => tool.name === 'private_tool')?.inputSchema).toEqual({ type: 'object' });
    expect((await a.list()).tools.map(tool => tool.name)).not.toContain('private_tool');
    await expect(assembleRunToolHost(a.input, { credential: a.token, fetchImpl: a.fetchImpl, startupToolIds: ['private_tool'] }))
      .rejects.toThrow();
  } finally { await Promise.all([a.close(), b.close()]); await views.close({}); }
});
