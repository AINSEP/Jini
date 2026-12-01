import { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { assembleRunToolHost } from '../run-tool-host.js';
import { createMcpToolServer, type McpTransportLike } from '../tool-server.js';
import { createToolServerCapture } from './tool-server-capture.fixture.js';

async function publishedHost(componentCatalog: boolean, fetchImpl: typeof fetch) {
  const assembled = await assembleRunToolHost({ runId: 'run', resolveBaseUrl: () => 'http://daemon.invalid' }, {
    credential: 'run-credential', componentCatalog, fetchImpl,
  });
  const capture = createToolServerCapture();
  const transport: McpTransportLike = { close: async () => { transport.onclose?.(); } };
  const server = createMcpToolServer(assembled.required, { ...assembled.options,
    stdin: new EventEmitter() as Readable,
    createServer: () => capture.server, createTransport: () => transport,
  });
  const running = server.run({});
  await capture.ready;
  return { ...capture, close: async () => { await transport.close({}); await running; } };
}

it('omits unusable component tools from tools/list and refuses their calls without daemon I/O', async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  const host = await publishedHost(false, fetchImpl);
  try {
    const names = (await host.list()).tools.map(tool => tool.name);
    expect(names).not.toContain('search_components');
    expect(names).not.toContain('describe_component');
    expect(names).toContain('search_tools');
    expect(names).toContain('describe_tool');
    expect((await host.call('search_components', { query: 'forecast' })).isError).toBe(true);
    expect((await host.call('describe_component', { id: 'forecast.view' })).isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  } finally { await host.close(); }
});

it('proxies enabled component discovery with the run credential and preserves the renderer schema', async () => {
  const entry = { id: 'forecast.view', provider: 'host', capabilities: ['forecast'],
    propsSchema: { type: 'object', required: ['days'], properties: { days: { type: 'integer', minimum: 1, maximum: 10 } } } };
  const { propsSchema: _schema, ...metadata } = entry;
  const hit = { ...metadata, score: 1 };
  const fetchImpl = vi.fn<typeof fetch>(async input => new URL(String(input)).pathname.endsWith('/search')
    ? Response.json({ hits: [hit] }) : Response.json(entry));
  const host = await publishedHost(true, fetchImpl);
  try {
    expect((await host.list()).tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['search_components', 'describe_component']));
    expect((await host.call('search_components', { query: 'daily forecast', limit: 2 })).content)
      .toEqual([{ type: 'text', text: JSON.stringify([hit]) }]);
    expect((await host.call('describe_component', { id: entry.id })).content)
      .toEqual([{ type: 'text', text: JSON.stringify(entry) }]);
    expect(fetchImpl.mock.calls.map(([url, init]) => ({ url: String(url), auth: new Headers(init?.headers).get('authorization') }))).toEqual([
      { url: 'http://daemon.invalid/api/components/search?q=daily+forecast&limit=2', auth: 'Bearer run-credential' },
      { url: 'http://daemon.invalid/api/components/forecast.view', auth: 'Bearer run-credential' },
    ]);
  } finally { await host.close(); }
});
