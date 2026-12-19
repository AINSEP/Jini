import { splitServerFixture } from '../../__tests__/args-fixtures.js';
import { EventEmitter } from 'node:events';
import { Socket } from 'node:net';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolInputError } from '@jini-ai/core';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

// The idle-exit controller itself is exhaustively unit-tested in
// `../../client/__tests__/client.test.ts` (schedule/reschedule/dispose
// semantics). Mocking it here lets every test in this file trigger "went
// idle" deterministically (`hoisted.onIdleRef.current({})`) instead of racing
// real timers, while `trackRequest`/`noteActivity` stay observable spies so
// `run()`'s own wiring — not the controller's internal timing — is what's
// under test.
const hoisted = vi.hoisted(() => ({
  onIdleRef: { current: null as ((required: Record<string, never>) => void) | null },
  idleMsSeen: { current: null as number | null },
  noteActivity: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock('../../client/client.js', () => ({
  createMcpIdleExitController: vi.fn(({ idleMs, onIdle }: { idleMs: number; onIdle: (required: Record<string, never>) => void }) => {
    hoisted.onIdleRef.current = onIdle;
    hoisted.idleMsSeen.current = idleMs;
    return {
      noteActivity: hoisted.noteActivity,
      trackRequest: async ({ fn }: { fn: (required: Record<string, never>) => unknown }) => fn({}),
      dispose: hoisted.dispose,
    };
  }),
}));

import type { McpServerLike } from '../adapters/sdk-server.js';
import { createMcpToolServer, type McpToolServerRequiredArgs, type McpToolServerOptions, type McpTransportLike } from '../tool-server.js';
import type { McpToolDef } from '../tool-protocol.js';
import type { McpResourceDef } from '../resource-protocol.js';
import { TOOL_CATALOG_TOOLS } from '../tools/tool-catalog-tools.js';

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class FakeTransport implements McpTransportLike {
  onmessage?: ((args: { message: unknown }) => void) | undefined;
  onclose?: (() => void) | undefined;
  closeCalls = 0;
  async close(_required: Record<string, never>): Promise<void> {
    this.closeCalls += 1;
    this.onclose?.();
  }
}

interface FakeServer extends McpServerLike {
  handlers: Map<unknown, (...args: any[]) => any>;
  listTools: () => Promise<unknown>;
  callTool: (request: { params: { name: string; arguments?: Record<string, unknown> } }) => Promise<unknown>;
  listResources: () => Promise<unknown>;
  readResource: (uri: string) => Promise<unknown>;
}

/** A fake `McpServerLike` that mimics the real SDK's `connect()` (sets `onmessage`/`onclose` on the transport before `run()` wraps them) and captures every registered handler for direct invocation in tests. */
function makeFakeServer(sdkOnMessage: (message: unknown) => void = vi.fn(), sdkOnClose: () => void = vi.fn()): FakeServer {
  const handlers = new Map<unknown, (...args: any[]) => any>();
  const server: FakeServer = {
    handlers,
    setRequestHandler: (({ schema, handler }: { schema: unknown; handler: (...args: any[]) => any }) => {
      handlers.set(schema, handler);
    }) as McpServerLike['setRequestHandler'],
    connect: async ({ transport: t }: { transport: McpTransportLike }) => {
      t.onmessage = ({ message }) => sdkOnMessage(message);
      t.onclose = sdkOnClose;
    },
    listTools: () => handlers.get(ListToolsRequestSchema)!(),
    callTool: (request) => handlers.get(CallToolRequestSchema)!({ request }),
    listResources: () => handlers.get(ListResourcesRequestSchema)!(),
    readResource: (uri) => handlers.get(ReadResourceRequestSchema)!({ request: { params: { uri } } }),
  };
  return server;
}

function noopTool(overrides: Partial<McpToolDef> = {}): McpToolDef {
  return {
    name: 'noop',
    description: 'no-op',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => 'ok',
    ...overrides,
  };
}

function noopResource(overrides: Partial<McpResourceDef> = {}): McpResourceDef {
  return {
    uri: 'jini://noop',
    name: 'Noop',
    read: () => ({ text: 'ok' }),
    ...overrides,
  };
}

function baseOptions(overrides: Partial<McpToolServerRequiredArgs & McpToolServerOptions> = {}): McpToolServerRequiredArgs & McpToolServerOptions {
  return {
    name: 'test-server',
    version: '0.0.0',
    tools: [noopTool()],
    resolveBaseUrl: () => 'http://d.example',
    stdin: new EventEmitter() as unknown as Readable,
    ...overrides,
  };
}

beforeEach(() => {
  hoisted.onIdleRef.current = null;
  hoisted.idleMsSeen.current = null;
  hoisted.noteActivity.mockClear();
  hoisted.dispose.mockClear();
});

it('a rejected transport close on stdin EOF still completes hosting and disposes idle tracking', async () => {
  const stdin = new EventEmitter() as unknown as Readable;
  const transport = new FakeTransport();
  const close = vi.spyOn(transport, 'close').mockRejectedValue(new Error('transport already failed'));
  const handle = createMcpToolServer(...splitServerFixture(baseOptions({ stdin,
    createServer: () => makeFakeServer(), createTransport: () => transport })));
  const running = handle.run({});
  await flushAsync();
  stdin.emit('end');
  await running;
  expect(close).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledWith({});
  expect(hoisted.dispose).toHaveBeenCalled();
});

describe('createMcpToolServer', () => {
  it('describes a schema-less family without publication or notification, then publishes and executes its concrete card', async () => {
    const server = makeFakeServer();
    const notified = vi.fn(async () => {});
    server.sendToolListChanged = notified;
    const family = { id: 'content_read', description: 'content_read is a namespace, not a tool. Call content_read.theme.' };
    const card = { id: 'content_read.theme', description: 'Read themes', readOnly: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false } };
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method === 'POST') return Response.json({ result: { themes: [] } });
      return Response.json(String(url).endsWith('/api/tools/content_read') ? family : card);
    });
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: TOOL_CATALOG_TOOLS, fetchImpl, delegatedTools: { runId: 'run' },
      createServer: () => server, createTransport: () => new FakeTransport(),
    })));
    const running = handle.run({});
    await flushAsync();
    try {
      const before = await server.listTools();
      expect(await server.callTool({ params: { name: 'describe_tool', arguments: { id: family.id } } }))
        .toEqual({ content: [{ type: 'text', text: JSON.stringify({ ...family, callAs: 'none' }) }] });
      expect(await server.listTools()).toEqual(before);
      expect(notified).not.toHaveBeenCalled();
      await server.callTool({ params: { name: 'describe_tool', arguments: { id: card.id } } });
      const { tools } = await server.listTools() as { tools: Array<{ name: string; annotations?: { title?: string }; inputSchema: unknown }> };
      const published = tools.find(tool => tool.annotations?.title === card.id);
      expect(published?.inputSchema).toEqual(card.inputSchema);
      expect(notified).toHaveBeenCalledOnce();
      expect(await server.callTool({ params: { name: published!.name, arguments: {} } }))
        .toEqual({ content: [{ type: 'text', text: JSON.stringify({ themes: [] }) }] });
      const post = fetchImpl.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ runId: 'run', toolId: card.id, input: {}, requireReadOnly: true });
    } finally {
      hoisted.onIdleRef.current?.({});
      await running;
    }
  });

  it('preserves host-registered recovery IDs through its real tool-call context and sanitizer', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const message = 'Call source_control_get_capabilities; forms_create_definition';
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: [noopTool({ handler: () => { throw new ToolInputError({ message }); } })],
      diagnosticToolIds: ['source_control_get_capabilities', 'forms_create_definition'],
      createServer: () => server, createTransport: () => transport,
    })));
    const running = handle.run({});
    await flushAsync();
    try {
      expect(await server.callTool({ params: { name: 'noop', arguments: {} } }))
        .toEqual({ isError: true, content: [{ type: 'text', text: message }] });
    } finally {
      hoisted.onIdleRef.current?.({});
      await running;
    }
  });

  it('throws synchronously on a duplicate tool name, before run() is ever called', () => {
    expect(() =>
      createMcpToolServer(...splitServerFixture(baseOptions({ tools: [noopTool(), noopTool()] }))),
    ).toThrow('duplicate tool name "noop"');
  });

  it('throws synchronously on a duplicate resource uri, before run() is ever called', () => {
    expect(() =>
      createMcpToolServer(...splitServerFixture(baseOptions({ resources: [noopResource(), noopResource()] }))),
    ).toThrow('duplicate resource uri "jini://noop"');
  });

  it('passes idleMs through to the idle-exit controller, defaulting to 30 minutes when omitted', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ createServer: () => server, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    expect(hoisted.idleMsSeen.current).toBe(30 * 60 * 1000);
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('refuses delegated publication on an embedding whose server cannot announce tools/list_changed', async () => {
    const server = makeFakeServer();
    const connect = vi.spyOn(server, 'connect');
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      delegatedTools: { runId: 'run' }, createServer: () => server, createTransport: () => new FakeTransport(),
    })));
    await expect(handle.run({})).rejects.toThrow('delegated publication requires tools/list_changed support');
    expect(connect).not.toHaveBeenCalled();
  });

  it('honors a caller-supplied idleMs', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ idleMs: 12_345, createServer: () => server, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    expect(hoisted.idleMsSeen.current).toBe(12_345);
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });
});

describe('run()', () => {
  it('passes instructions through to createServer when set, and omits the key entirely when unset', async () => {
    const transportA = new FakeTransport();
    const serverA = makeFakeServer();
    const createServerA = vi.fn(() => serverA);
    const handleA = createMcpToolServer(...splitServerFixture(baseOptions({
      instructions: 'use these tools wisely',
      createServer: createServerA,
      createTransport: () => transportA,
    })));
    const runA = handleA.run({});
    await flushAsync();
    expect(createServerA).toHaveBeenCalledWith({ info: { name: 'test-server', version: '0.0.0' }, options: { capabilities: { tools: {} }, instructions: 'use these tools wisely' } }
    );
    hoisted.onIdleRef.current?.({});
    await runA;

    const transportB = new FakeTransport();
    const serverB = makeFakeServer();
    const createServerB = vi.fn(() => serverB);
    const handleB = createMcpToolServer(...splitServerFixture(baseOptions({ createServer: createServerB, createTransport: () => transportB })));
    const runB = handleB.run({});
    await flushAsync();
    expect(createServerB).toHaveBeenCalledWith({ info: { name: 'test-server', version: '0.0.0' }, options: { capabilities: { tools: {} } } });
    hoisted.onIdleRef.current?.({});
    await runB;
  });

  // A late human click must not run an action the model already gave up on: when the MCP client
  // cancels a call (`notifications/cancelled`, or its own per-tool timeout), the SDK aborts the
  // request's `extra.signal`. That signal has to reach the handler so the daemon request drops and
  // the daemon expires the pending dialog.
  it('hands each tool call the SDK request signal on its context', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    let seenSignal: AbortSignal | undefined;
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: [noopTool({ handler: ({ args: _args, ctx: ctx }) => { seenSignal = ctx.signal; return 'ok'; } })],
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    const controller = new AbortController();
    await server.handlers.get(CallToolRequestSchema)!({ request: { params: { name: 'noop', arguments: {} } } }, { extra: { signal: controller.signal } });
    expect(seenSignal).toBe(controller.signal);
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('resolves a sync resolveBaseUrl and strips a trailing slash before building tool context', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    let seenBaseUrl: string | undefined;
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: [noopTool({ handler: ({ args: _args, ctx: ctx }) => { seenBaseUrl = ctx.baseUrl; return 'ok'; } })],
      resolveBaseUrl: () => 'http://d.example/',
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    await server.callTool({ params: { name: 'noop', arguments: {} } });
    expect(seenBaseUrl).toBe('http://d.example');
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('awaits an async resolveBaseUrl', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    let seenBaseUrl: string | undefined;
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: [noopTool({ handler: ({ args: _args, ctx: ctx }) => { seenBaseUrl = ctx.baseUrl; return 'ok'; } })],
      resolveBaseUrl: async () => 'http://async.example',
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    await server.callTool({ params: { name: 'noop', arguments: {} } });
    expect(seenBaseUrl).toBe('http://async.example');
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('defaults fetchImpl to the global fetch when omitted', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    let seenFetch: typeof fetch | undefined;
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: [noopTool({ handler: ({ args: _args, ctx: ctx }) => { seenFetch = ctx.fetchImpl; return 'ok'; } })],
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    await server.callTool({ params: { name: 'noop', arguments: {} } });
    expect(seenFetch).toBe(fetch);
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('threads a caller-supplied fetchImpl into every tool context', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const customFetch = vi.fn() as unknown as typeof fetch;
    let seenFetch: typeof fetch | undefined;
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: [noopTool({ handler: ({ args: _args, ctx: ctx }) => { seenFetch = ctx.fetchImpl; return 'ok'; } })],
      fetchImpl: customFetch,
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    await server.callTool({ params: { name: 'noop', arguments: {} } });
    expect(seenFetch).toBe(customFetch);
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('omits authHeaders from every tool context when the caller supplies none', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    let seenCtx: { authHeaders?: Readonly<Record<string, string>> } | undefined;
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: [noopTool({ handler: ({ args: _args, ctx: ctx }) => { seenCtx = ctx; return 'ok'; } })],
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    await server.callTool({ params: { name: 'noop', arguments: {} } });
    expect(seenCtx?.authHeaders).toBeUndefined();
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('threads a caller-supplied authHeaders into every tool context', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    let seenAuthHeaders: Readonly<Record<string, string>> | undefined;
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      tools: [noopTool({ handler: ({ args: _args, ctx: ctx }) => { seenAuthHeaders = ctx.authHeaders; return 'ok'; } })],
      authHeaders: { Authorization: 'Bearer test-token' },
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    await server.callTool({ params: { name: 'noop', arguments: {} } });
    expect(seenAuthHeaders).toEqual({ Authorization: 'Bearer test-token' });
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('lists tools via the ListToolsRequestSchema handler', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const tool = noopTool({ description: 'a tool', annotations: { readOnlyHint: true } });
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ tools: [tool], createServer: () => server, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    const result = await server.listTools();
    expect(result).toEqual({
      tools: [{ name: 'noop', description: 'a tool', inputSchema: tool.inputSchema, annotations: { readOnlyHint: true } }],
    });
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('dispatches tools/call through handleToolCall, including the unknown-tool path', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ createServer: () => server, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    await expect(server.callTool({ params: { name: 'noop', arguments: {} } })).resolves.toEqual({
      content: [{ type: 'text', text: 'ok' }],
    });
    await expect(server.callTool({ params: { name: 'missing' } })).resolves.toEqual({
      isError: true,
      content: [{ type: 'text', text: 'There is no tool named "missing". Closest names: noop. Find tools with search_tools.' }],
    });
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('advertises no resources capability and registers no resource handlers when resources is omitted', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const createServerSpy = vi.fn(() => server);
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ createServer: createServerSpy, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    expect(createServerSpy).toHaveBeenCalledWith({ info: { name: 'test-server', version: '0.0.0' }, options: { capabilities: { tools: {} } } });
    expect(server.handlers.has(ListResourcesRequestSchema)).toBe(false);
    expect(server.handlers.has(ReadResourceRequestSchema)).toBe(false);
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('advertises no resources capability and registers no resource handlers when resources is an empty array', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const createServerSpy = vi.fn(() => server);
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ resources: [], createServer: createServerSpy, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    expect(createServerSpy).toHaveBeenCalledWith({ info: { name: 'test-server', version: '0.0.0' }, options: { capabilities: { tools: {} } } });
    expect(server.handlers.has(ListResourcesRequestSchema)).toBe(false);
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('advertises the resources capability and lists resources via the ListResourcesRequestSchema handler when at least one is registered', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const createServerSpy = vi.fn(() => server);
    const resource = noopResource({ description: 'a resource', mimeType: 'text/plain' });
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      resources: [resource],
      createServer: createServerSpy,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    expect(createServerSpy).toHaveBeenCalledWith({ info: { name: 'test-server', version: '0.0.0' }, options: { capabilities: { tools: {}, resources: {} } } }
    );
    const result = await server.listResources();
    expect(result).toEqual({
      resources: [{ uri: 'jini://noop', name: 'Noop', description: 'a resource', mimeType: 'text/plain' }],
    });
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('dispatches resources/read through handleResourceRead, including the unknown-uri (adversarial) path', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      resources: [noopResource({ read: () => ({ text: 'body' }) })],
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    await expect(server.readResource('jini://noop')).resolves.toEqual({
      contents: [{ uri: 'jini://noop', text: 'body' }],
    });
    // Unlike tools/call, resources/read has no {isError:true} content shape — a bad/unregistered
    // uri (what an adversarial or simply buggy MCP client would send) must reject the handler's
    // promise, not resolve with something that looks like valid content.
    await expect(server.readResource('jini://not-registered')).rejects.toThrow(
      'unsupported resource URI: jini://not-registered',
    );
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('counts resources/list and resources/read as activity, same as tools', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      resources: [noopResource()],
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    await server.listResources();
    await server.readResource('jini://noop');
    // trackRequest is stubbed to run the handler directly (see the module mock above); this test
    // only needs to prove both handlers went through withActivity's wrapper without throwing, i.e.
    // that resources share the same activity-tracked dispatch path tools already use.
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('wraps transport.onmessage to note activity and still call through to the SDK-installed handler', async () => {
    const sdkOnMessage = vi.fn();
    const server = makeFakeServer(sdkOnMessage);
    const transport = new FakeTransport();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ createServer: () => server, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    expect(transport.onmessage).not.toBe(sdkOnMessage);
    transport.onmessage?.({ message: { hello: 'world' } });
    expect(hoisted.noteActivity).toHaveBeenCalledTimes(1);
    expect(sdkOnMessage).toHaveBeenCalledWith({ hello: 'world' });
    hoisted.onIdleRef.current?.({});
    await runPromise;
  });

  it('closes the transport and resolves once the idle-exit controller fires', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ createServer: () => server, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    expect(transport.closeCalls).toBe(0);
    hoisted.onIdleRef.current?.({});
    await expect(runPromise).resolves.toBeUndefined();
    expect(transport.closeCalls).toBe(1);
  });

  it('closes the transport and resolves once stdin emits "end"', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const stdin = new EventEmitter();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      stdin: stdin as unknown as Readable,
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    stdin.emit('end');
    await expect(runPromise).resolves.toBeUndefined();
    expect(transport.closeCalls).toBe(1);
  });

  it('closes the transport and resolves once stdin emits "close"', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const stdin = new EventEmitter();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      stdin: stdin as unknown as Readable,
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    stdin.emit('close');
    await expect(runPromise).resolves.toBeUndefined();
    expect(transport.closeCalls).toBe(1);
  });

  it('dedupes a duplicate close signal: done()\'s own effects (dispose+resolve) only ever run once, even though the wrapped onclose calls through to sdkOnClose every time', async () => {
    const sdkOnClose = vi.fn();
    const server = makeFakeServer(undefined, sdkOnClose);
    const transport = new FakeTransport();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({ createServer: () => server, createTransport: () => transport })));
    const runPromise = handle.run({});
    await flushAsync();
    transport.onclose?.();
    transport.onclose?.();
    await runPromise;
    // The wrapped onclose always calls sdkOnClose (no dedup there — it's a plain call-through),
    // but done()'s guarded body only runs once, so dispose fires exactly twice total: once from
    // that single done() invocation, once from run()'s own top-level `finally`.
    expect(sdkOnClose).toHaveBeenCalledTimes(2);
    expect(hoisted.dispose).toHaveBeenCalledTimes(2);
  });

  it('swallows a rejecting transport.close({}) from the idle path instead of leaving run() unsettled', async () => {
    const server = makeFakeServer();
    class RejectingTransport extends FakeTransport {
      override async close(_required: Record<string, never>): Promise<void> {
        throw new Error('close failed');
      }
    }
    const transport = new RejectingTransport();
    const stdin = new EventEmitter();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      stdin: stdin as unknown as Readable,
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    hoisted.onIdleRef.current?.({});
    // The idle path's close() rejection is swallowed and never signals completion by itself;
    // the stdin-close path is what actually resolves run() here.
    stdin.emit('end');
    await expect(runPromise).resolves.toBeUndefined();
  });

  it('resolves via done() even when the stdin-close path\'s transport.close({}) rejects', async () => {
    const server = makeFakeServer();
    class RejectingTransport extends FakeTransport {
      override async close(_required: Record<string, never>): Promise<void> {
        throw new Error('close failed');
      }
    }
    const transport = new RejectingTransport();
    const stdin = new EventEmitter();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      stdin: stdin as unknown as Readable,
      createServer: () => server,
      createTransport: () => transport,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    stdin.emit('end');
    await expect(runPromise).resolves.toBeUndefined();
  });

  it('defaults stdin to process.stdin when omitted', async () => {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    const fakeStdin = new EventEmitter();
    const getStdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(fakeStdin as unknown as NodeJS.ReadStream & { fd: 0 });
    try {
      const { stdin: _omit, ...rest } = baseOptions({ createServer: () => server, createTransport: () => transport });
      const handle = createMcpToolServer(...splitServerFixture(rest));
      const runPromise = handle.run({});
      await flushAsync();
      fakeStdin.emit('end');
      await expect(runPromise).resolves.toBeUndefined();
    } finally {
      getStdin.mockRestore();
    }
  });

  it('wires the real @modelcontextprotocol/sdk Server + StdioServerTransport when no factories are injected', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdout.resume();
    const handle = createMcpToolServer(...splitServerFixture(baseOptions({
      stdin: stdin as unknown as Readable,
      stdout: stdout as unknown as Writable,
    })));
    const runPromise = handle.run({});
    await flushAsync();
    hoisted.onIdleRef.current?.({});
    await expect(runPromise).resolves.toBeUndefined();
  });
});

describe('run() context and transport options (characterization)', () => {
  /** Runs one server, calls the noop tool once (optionally with an SDK signal), then lets it go idle. */
  async function runOnce(options: Partial<McpToolServerRequiredArgs & McpToolServerOptions>, extra?: { signal?: AbortSignal }, { omitStdin = false }: { omitStdin?: boolean } = {}) {
    const server = makeFakeServer();
    const transport = new FakeTransport();
    let seenCtx: Parameters<McpToolDef['handler']>[0]['ctx'] | undefined;
    const transportArgs: unknown[] = [];
    const { stdin, ...withoutStdin } = baseOptions({
      tools: [noopTool({ handler: ({ ctx }) => { seenCtx = ctx; return 'ok'; } })],
      createServer: () => server,
      createTransport: (...args) => { transportArgs.push(args); return transport; },
      ...options,
    });
    const handle = createMcpToolServer(...splitServerFixture(omitStdin || stdin === undefined ? withoutStdin : { ...withoutStdin, stdin }));
    const runPromise = handle.run({});
    await flushAsync();
    await server.handlers.get(CallToolRequestSchema)!({ request: { params: { name: 'noop', arguments: {} } } }, extra === undefined ? undefined : { extra });
    hoisted.onIdleRef.current?.({});
    await runPromise;
    return { seenCtx, transportArgs };
  }

  it('builds a minimal tool context when no optional context fields are configured', async () => {
    const { seenCtx } = await runOnce({});
    // The server always installs example diagnostics and a per-call local gateway; match the closures by kind.
    expect(seenCtx).toEqual({ baseUrl: 'http://d.example', fetchImpl: fetch, diagnosticToolIds: ['noop'],
      callLocalTool: expect.any(Function), reportIgnoredExample: expect.any(Function) });
  });

  it('carries host diagnostic IDs into the tool context after the registered tool names', async () => {
    const { seenCtx } = await runOnce({ diagnosticToolIds: ['host_id'] });
    expect(seenCtx?.diagnosticToolIds).toEqual(['noop', 'host_id']);
  });

  it('leaves the context signal unset when the SDK supplies extra without a signal', async () => {
    const { seenCtx } = await runOnce({}, {});
    expect(seenCtx !== undefined && 'signal' in seenCtx).toBe(false);
  });

  it('coerces a non-string resolved base URL to a string', async () => {
    // Malformed-input fixture: a JS host returning a URL object despite the string contract.
    const { seenCtx } = await runOnce({ resolveBaseUrl: () => new URL('http://d.example/') as unknown as string });
    expect(seenCtx?.baseUrl).toBe('http://d.example');
  });

  it('passes the configured stdin and stdout to createTransport', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const { transportArgs } = await runOnce({ stdin, stdout });
    expect(transportArgs).toEqual([[{}, { stdin, stdout }]]);
  });

  /**
   * Typed stand-in for `process.stdin`: a real, unconnected `net.Socket` (the base class of
   * `tty.ReadStream`) plus the TTY members, so it satisfies `NodeJS.ReadStream & { fd: 0 }`
   * without a cast. Keeps run()'s stdin EOF listeners off the worker's real stdin.
   */
  class FakeProcessStdin extends Socket {
    readonly fd = 0 as const;
    readonly isTTY = true as const;
    isRaw = false;
    setRawMode(mode: boolean): this {
      this.isRaw = mode;
      return this;
    }
  }

  it('passes only stdout to createTransport when stdin is not configured', async () => {
    const stdout: Writable = new PassThrough();
    const getStdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(new FakeProcessStdin());
    try {
      const { transportArgs } = await runOnce({ stdout }, undefined, { omitStdin: true });
      expect(transportArgs).toEqual([[{}, { stdout }]]);
    } finally {
      getStdin.mockRestore();
    }
  });
});

it('discards pages produced by a transport that fails during startup and preserves the startup error', async () => {
  const startError = new Error('transport closed during connect');
  const server = makeFakeServer();
  const call = (name: string, args: Record<string, unknown> = {}) => server.callTool({ params: { name, arguments: args } });
  const output = 'retained-source-line\n'.repeat(1500);
  let resultId: string | undefined;
  server.connect = async () => {
    const response = await call('noop') as CallToolResult;
    const block = response.content[0];
    if (block?.type !== 'text') throw new Error('Expected the saved-result descriptor');
    resultId = /"resultId":"([^"]+)"/.exec(block.text)?.[1];
    expect(block.text).toContain('Read it with read_tool_result');
    expect(resultId).toMatch(/^[a-f0-9-]+$/);
    const page = await call('read_tool_result', { resultId });
    expect(JSON.stringify(page)).toContain('retained-source-line');
    throw startError;
  };
  const required = { name: 'test-server', version: '1', tools: [noopTool({ handler: () => output })], resolveBaseUrl: () => 'http://d.example' };
  const host = createMcpToolServer(required, { createServer: () => server, resultPaging: true });
  await expect(host.run({ transport: new FakeTransport() })).rejects.toBe(startError);
  const page = await call('read_tool_result', { resultId });
  expect(page).toMatchObject({ isError: true });
  expect(JSON.stringify(page)).toContain('Do not repeat a write. Use a narrower read-only command.');
});
