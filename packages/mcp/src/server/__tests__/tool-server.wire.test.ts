import { ToolInputError } from '@jini-ai/core';
import { statusForError } from '@jini-ai/core/contracts/server';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { createApiError } from '@jini-ai/protocol';
import { splitServerFixture } from '../../__tests__/args-fixtures.js';
/**
 * @module @jini/mcp/server/__tests__/tool-server.wire
 *
 * Wire-level companion to `./tool-server.test.ts`. That file drives
 * `createMcpToolServer` entirely against a hand-written `FakeTransport` +
 * `McpServerLike` stand-in — it thoroughly proves `run()`'s own wiring
 * (idleMs threading, capability-object construction, activity tracking,
 * every shutdown path) but never sends a single byte of real JSON-RPC, and
 * never runs a response through the SDK's own schema validation. This file
 * instead boots a real `@modelcontextprotocol/sdk` `Server` (via
 * `createMcpToolServer` with no `createServer` override — the exact "wires
 * the real SDK Server" case `tool-server.test.ts` only smoke-tests for
 * construction/shutdown) and connects a real SDK `Client` to it over a real,
 * in-process `InMemoryTransport.createLinkedPair()` — the SDK's own
 * in-memory transport pairing, not a hand-rolled fake. Every call below is
 * therefore dispatched through the SDK's real `Protocol` layer, which
 * zod-parses each inbound request against `CallToolRequestSchema` (etc.)
 * before any handler sees it — see the "not identity-shared" assertion — and
 * every response is parsed by the client against the SDK's real
 * `*ResultSchema` zod schemas (`Client.callTool`'s default `resultSchema`
 * argument), exactly as a real MCP host would validate it. A hand-rolled
 * `{isError:true, content:[...]}` object handed straight to a fake never
 * crosses that schema-conformance boundary at all — that is precisely the gap
 * this file closes.
 *
 * Known limit of this harness: `InMemoryTransport.send` hands the peer's
 * `onmessage` the *same* object it was given (SDK 1.29.0 — no `JSON`
 * round trip, no `structuredClone`). So nothing here exercises
 * JSON-serializability of a payload; a handler returning a `Date`, `Map`,
 * `BigInt`, or a circular structure would pass this file and still break over
 * a real stdio transport. Covering that needs a genuinely serializing
 * transport, not this pair.
 */
import { adaptSdkTransport } from '../adapters/sdk-transport.js';
import { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ErrorCode, McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createToolRegistrationScope, createToolRegistry, type ToolDescriptor, type ToolRegistration } from '@jini-ai/core';
// Exercise the existing daemon owners without adding a production MCP -> daemon dependency.
// This checkout's prebuilt daemon is the same one a packed consumer uses; no build runs here.
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor, type ExecutionDelegate } from '@jini-ai/daemon';
import { delegatedToolExecuteRoute } from '@jini-ai/daemon/http';
import { defaultDaemonMessages, withReadOnlyToolConstraint } from '@jini-ai/daemon/read-only-tools';
import { federateSession } from '../../federation/registrations.js';
import { defaultFederationMessages } from '../../federation/messages.js';
import { InMemoryMcpSession } from '../../federation/testing/adapter.memory.js';

// Same isolation rationale as tool-server.test.ts: the idle-exit
// controller's own scheduling semantics (schedule/reschedule/dispose) are
// exhaustively unit-tested in `../../client/__tests__/client.test.ts`.
// Mocking it here lets every test in this file deterministically fire "went
// idle" (`hoisted.onIdleRef.current({})`) to wind the *real* transport pair
// down, instead of racing — or actually waiting out — a real 30-minute
// timer just to end a test.
const hoisted = vi.hoisted(() => ({
  onIdleRef: { current: null as ((required: Record<string, never>) => void) | null },
  noteActivity: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock('../../client/client.js', () => ({
  createMcpIdleExitController: vi.fn(({ onIdle }: { idleMs: number; onIdle: (required: Record<string, never>) => void }) => {
    hoisted.onIdleRef.current = onIdle;
    return {
      noteActivity: hoisted.noteActivity,
      trackRequest: async ({ fn }: { fn: (required: Record<string, never>) => unknown }) => fn({}),
      dispose: hoisted.dispose,
    };
  }),
}));

import { createMcpToolServer, type McpToolServerRequiredArgs, type McpToolServerOptions, type McpTransportLike } from '../tool-server.js';
import type { McpToolDef } from '../tool-protocol.js';
import type { McpResourceDef } from '../resource-protocol.js';
import { assembleRunToolHost, type RunToolHostOptions } from '../run-tool-host.js';
import { TOOL_CATALOG_TOOLS } from '../tools/tool-catalog-tools.js';
import { createExecuteDelegatedToolTool, createExecuteReadonlyDelegatedToolTool } from '../tools/delegated-tool.js';

beforeEach(() => {
  hoisted.onIdleRef.current = null;
  hoisted.noteActivity.mockClear();
  hoisted.dispose.mockClear();
});

function echoTool(overrides: Partial<McpToolDef> = {}): McpToolDef {
  return {
    name: 'echo',
    description: 'echoes its arguments back',
    inputSchema: { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false },
    handler: ({ args: args }) => args,
    ...overrides,
  };
}

function throwingTool(overrides: Partial<McpToolDef> = {}): McpToolDef {
  return {
    name: 'boom',
    description: 'always throws',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: () => {
      throw new Error('handler exploded');
    },
    ...overrides,
  };
}

function helloResource(overrides: Partial<McpResourceDef> = {}): McpResourceDef {
  return {
    uri: 'jini://hello',
    name: 'Hello',
    read: () => ({ text: 'hello world' }),
    ...overrides,
  };
}

function throwingResource(overrides: Partial<McpResourceDef> = {}): McpResourceDef {
  return {
    uri: 'jini://boom',
    name: 'Boom',
    read: () => {
      throw new Error('read exploded');
    },
    ...overrides,
  };
}

/**
 * Wires a real `createMcpToolServer` handle to one half of a real
 * `InMemoryTransport.createLinkedPair()` (the SDK's own in-memory transport,
 * not a fake) and connects a real, genuine SDK `Client` on the other half.
 * `createServer` is deliberately never overridden — every test in this file
 * runs against the actual `@modelcontextprotocol/sdk` `Server` class.
 * Returns the connected client plus `run()`'s own promise, which stays
 * pending until a caller winds it down via {@link closeDown}.
 */
async function bootWireServer(
  overrides: Partial<McpToolServerRequiredArgs & McpToolServerOptions> = {},
  clientOptions?: ConstructorParameters<typeof Client>[1],
): Promise<{ client: Client; runPromise: Promise<void>; serverTransport: InMemoryTransport }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = createMcpToolServer(...splitServerFixture({
    name: 'wire-test-server',
    version: '1.2.3',
    tools: [echoTool()],
    resolveBaseUrl: () => 'http://d.example',
    stdin: new EventEmitter() as unknown as Readable,
    // Same cast `tool-server.ts`'s own `defaultCreateTransport` uses to hand a real SDK transport
    // (whose `onmessage`/`onclose` are typed against concrete SDK message types) through the
    // narrower, test-friendly `McpTransportLike` seam (`message: unknown`).
    createTransport: () => adaptSdkTransport({ transport: serverTransport }),
    ...overrides,
  }));
  const runPromise = handle.run({});
  const client = new Client({ name: 'wire-test-client', version: '0.0.0' }, clientOptions);
  try {
    await Promise.race([client.connect(clientTransport), runPromise.then(() => { throw new Error('MCP server closed before connecting'); })]);
  } catch (error) {
    await serverTransport.close();
    await client.close();
    throw error;
  }
  onTestFinished(async () => { await serverTransport.close(); await runPromise; });
  return { client, runPromise, serverTransport };
}

it('starts the batch tool host with only descriptors that can be called', async () => {
  const descriptor = { id: 'a', inputSchema: { type: 'object' } };
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ descriptors: [descriptor, { id: 'g' }] }));
  const host = await assembleRunToolHost({ runId: 'run', resolveBaseUrl: () => 'http://d.example' }, {
    credential: 'callback', startupToolIds: ['a', 'g'], batchToolDescriptors: true, fetchImpl,
  });
  expect(fetchImpl).toHaveBeenCalledExactlyOnceWith('http://d.example/api/tools/describe-batch', expect.objectContaining({ method: 'POST' }));
  const { client } = await bootWireServer({ ...host.required, ...host.options, tools: [], resultPaging: false });
  expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['a']);
});

it.each([true, false])('retains a daemon-unavailable startup descriptor without publishing it (batch=%s)', async batch => {
  const bad = { id: 'blocked', unavailableReason: 'Command blocked is unavailable: fix its input example.' };
  const good = { id: 'ready', inputSchema: { type: 'object' }, inputExample: {} };
  const fetchImpl = vi.fn<typeof fetch>(async url => {
    if (String(url).endsWith('/describe-batch')) return Response.json({ descriptors: [bad, good] });
    return Response.json(String(url).endsWith('/blocked') ? bad : good);
  });
  const { reporter } = createRecordingReporter({ ids: ['ERR-0163-0000-0000-0000'], iso: '2026-12-01T00:00:00Z' });
  const host = await assembleRunToolHost({ runId: 'run', resolveBaseUrl: () => 'http://d.example' }, {
    credential: 'callback', startupToolIds: [bad.id, good.id], batchToolDescriptors: batch, fetchImpl,
  });
  expect(host.options.delegatedTools?.initialTools).toEqual([bad, good]);
  const { client } = await bootWireServer({ ...host.required, ...host.options, reporter, resultPaging: false });
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  expect(tools).toContain(good.id);
  expect(tools).not.toContain(bad.id);
  const refused = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: bad.id } });
  expect(refused).toMatchObject({ isError: true, content: [{ type: 'text', text: bad.unavailableReason }] });
});

/** Fires the (mocked) idle-exit controller to close the real transport pair down, and awaits `run()`'s resolution. */
async function closeDown(runPromise: Promise<void>): Promise<void> {
  hoisted.onIdleRef.current?.({});
  await runPromise;
}

describe('createMcpToolServer — wire-level (real SDK Client + Server + InMemoryTransport)', () => {
  it('negotiates a real tools-only capability set over the wire when no resources are registered', async () => {
    const { client, runPromise } = await bootWireServer();
    expect(client.getServerCapabilities()).toEqual({ tools: {} });
    await closeDown(runPromise);
  });

  it('negotiates both tools and resources capabilities over the wire once at least one resource is registered', async () => {
    const { client, runPromise } = await bootWireServer({ resources: [helloResource()] });
    expect(client.getServerCapabilities()).toEqual({ tools: {}, resources: {} });
    await closeDown(runPromise);
  });

  it('lists tools via a real tools/list JSON-RPC request, shaped and schema-validated by the real client', async () => {
    const tool = echoTool({ description: 'echoes back', annotations: { readOnlyHint: true } });
    const { client, runPromise } = await bootWireServer({ tools: [tool] });
    const result = await client.listTools();
    expect(result.tools).toEqual([
      { name: 'echo', description: 'echoes back', inputSchema: tool.inputSchema, annotations: { readOnlyHint: true } },
    ]);
    await closeDown(runPromise);
  });

  it('round-trips a tools/call result through the real SDK request-dispatch path, with the handler observing a schema-parsed (not identity-shared) arguments object', async () => {
    let seenArgs: unknown;
    const tool = echoTool({
      handler: ({ args: args }) => {
        seenArgs = args;
        return { received: args };
      },
    });
    const { client, runPromise } = await bootWireServer({ tools: [tool] });
    const sentArgs = { value: 'through-the-wire' };
    const result = await client.callTool({ name: 'echo', arguments: sentArgs });
    // The handler's args are a fresh object built by the SDK `Protocol`'s zod parse of
    // `CallToolRequestSchema`, not the reference this test constructed — proof the call went
    // through the real SDK request-dispatch path, unlike the FakeTransport suite, where the
    // handler receives the literal same JS object reference. (The identity break comes from that
    // zod parse, not from the transport: see this module's "Known limit" note.)
    expect(seenArgs).toEqual(sentArgs);
    expect(seenArgs).not.toBe(sentArgs);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ received: sentArgs }) }]);
    await closeDown(runPromise);
  });

  it('produces a proper MCP-shaped {isError:true} CallToolResult — not a rejected promise or a JSON-RPC-level error — when a tool handler throws', async () => {
    const errorId = 'ERR-0120-0000-0000-0000';
    const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: '2026-12-01T00:00:00Z' });
    const { client, runPromise } = await bootWireServer({ tools: [throwingTool()], reporter });
    const result = await client.callTool({ name: 'boom', arguments: {} });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: `The tool could not finish. Share the error reference with support. (error ${errorId})` }] });
    expect(reports.map(report => report.context.incidentId)).toEqual([errorId]);
    await closeDown(runPromise);
  });

  it('returns an {isError:true} CallToolResult (not a JSON-RPC error) for an unknown tool name, over the real wire', async () => {
    const { client, runPromise } = await bootWireServer({ tools: [echoTool()] });
    const result = await client.callTool({ name: 'does-not-exist', arguments: {} });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: 'There is no tool named "does-not-exist". Closest names: echo. Find tools with search_tools.' }] });
    await closeDown(runPromise);
  });

  it('enforces a tool\'s declared inputSchema server-side, rejecting a real client\'s schema-violating call before the handler ever runs', async () => {
    // `createMcpToolServer` wires its tools via the SDK's low-level `Server.setRequestHandler`,
    // not the high-level `McpServer.registerTool()` helper — the latter validates arguments
    // against a zod schema before invoking the handler, and the former did not either, until
    // `tool-protocol.ts`'s `handleToolCall` gained its own schema-validation gate (the SDK's own
    // `@modelcontextprotocol/sdk/validation/cfworker` provider) ahead of every handler call. A
    // FakeTransport test can't prove this either way (it calls the handler directly regardless of
    // what a real transport would have done); this wire test proves, against the real SDK
    // `Server`, that a schema-violating call (wrong type, undeclared extra property, against an
    // `additionalProperties: false` schema) is rejected as an `isError` result and never reaches
    // the handler.
    let handlerCalled = false;
    const tool = echoTool({
      inputSchema: { type: 'object', properties: { value: { type: 'string' } }, additionalProperties: false },
      handler: ({ args: args }) => {
        handlerCalled = true;
        return 'ok';
      },
    });
    const { client, runPromise } = await bootWireServer({ tools: [tool] });
    const schemaViolatingArgs = { value: 123, extra: 'not declared in inputSchema' };
    const result = await client.callTool({ name: 'echo', arguments: schemaViolatingArgs });
    expect(result.isError).toBe(true);
    expect((result.content as { type: string; text: string }[])[0]?.text).toContain('invalid arguments for echo');
    expect(handlerCalled).toBe(false);
    await closeDown(runPromise);
  });

  it('lists resources via a real resources/list JSON-RPC request', async () => {
    const resource = helloResource({ description: 'says hello', mimeType: 'text/plain' });
    const { client, runPromise } = await bootWireServer({ resources: [resource] });
    const result = await client.listResources();
    expect(result.resources).toEqual([
      { uri: 'jini://hello', name: 'Hello', description: 'says hello', mimeType: 'text/plain' },
    ]);
    await closeDown(runPromise);
  });

  it('reads a resource via a real resources/read JSON-RPC request', async () => {
    const { client, runPromise } = await bootWireServer({ resources: [helloResource()] });
    const result = await client.readResource({ uri: 'jini://hello' });
    expect(result.contents).toEqual([{ uri: 'jini://hello', text: 'hello world' }]);
    await closeDown(runPromise);
  });

  it('surfaces a real JSON-RPC error response — an McpError, not a soft result — when reading an unknown resource uri', async () => {
    const { client, runPromise } = await bootWireServer({ resources: [helloResource()] });
    const rejection: unknown = await client.readResource({ uri: 'jini://not-registered' }).catch((e: unknown) => e);
    expect(rejection).toBeInstanceOf(McpError);
    expect((rejection as McpError).code).toBe(ErrorCode.InternalError);
    expect((rejection as McpError).message).toContain('unsupported resource URI: jini://not-registered');
    await closeDown(runPromise);
  });

  it('surfaces a real JSON-RPC error response — an McpError, not a soft result — when a resource read handler throws', async () => {
    const errorId = 'ERR-0121-0000-0000-0000';
    const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: '2026-12-01T00:00:00Z' });
    const { client, runPromise } = await bootWireServer({ resources: [throwingResource()], reporter });
    const rejection: unknown = await client.readResource({ uri: 'jini://boom' }).catch((e: unknown) => e);
    expect(rejection).toBeInstanceOf(McpError);
    expect((rejection as McpError).code).toBe(ErrorCode.InternalError);
    expect((rejection as McpError).message).toBe(`MCP error -32603: The resource could not be read. Share the error reference with support. (error ${errorId})`);
    expect((rejection as McpError).data).toEqual({ errorId });
    expect((rejection as McpError).message).not.toContain('read exploded');
    expect(reports.map(report => report.context.incidentId)).toEqual([errorId]);
    await closeDown(runPromise);
  });

  it('closes the real transport pair when the idle-exit controller fires, and the connected client observes a genuine disconnect', async () => {
    const { client, runPromise } = await bootWireServer();
    await closeDown(runPromise);
    // The transport pair is genuinely torn down end-to-end (not just a `closeCalls` counter
    // incremented on a fake): a further request over the same client can no longer be sent at all.
    await expect(client.ping()).rejects.toThrow('Not connected');
  });
});

const concreteSchema = {
  type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false,
} as const;

function operation(overrides: Partial<ToolDescriptor> = {}): ToolDescriptor {
  return { id: 'content.read', description: 'Read one item', inputSchema: concreteSchema, readOnly: true,
    ...(overrides.inputSchema === undefined ? { inputExample: { id: 'published-id' } } : {}), ...overrides };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

/** Socket-free fetch adapter into the real daemon route and executor; only HTTP is replaced. */
async function daemonFixture(registrations: readonly ToolRegistration[], delegate: ExecutionDelegate = {}) {
  const registry = createToolRegistry({});
  const scope = createToolRegistrationScope({ registry });
  scope.replace({ registrations });
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: 'wire-context' });
  const toolExecutor = withReadOnlyToolConstraint({
    inner: createToolExecutor({ registry }, { delegate }), registry,
    idGenerator: { newId: () => 'denial' }, messages: defaultDaemonMessages.readOnly,
  });
  const requests: { url: string; init: RequestInit }[] = [];
  const fetchImpl: typeof fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (init.method === 'GET') {
      const id = decodeURIComponent(new URL(String(url)).pathname.slice('/api/tools/'.length));
      const descriptor = registry.list({}).find(tool => tool.id === id);
      return Response.json(descriptor ?? { error: { code: 'NOT_FOUND', message: 'not admitted' } }, { status: descriptor ? 200 : 404 });
    }
    const parsed = delegatedToolExecuteRoute.parse({ body: JSON.parse(String(init.body)), query: {}, params: {} });
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
    const result = await delegatedToolExecuteRoute.handle({ input: parsed.value, deps: {
      lifecycle, toolExecutor, toolRegistry: registry, resolvePrincipal: () => ({ id: 'host-principal' }),
      reportInternalError: ({ message }) => createApiError({ code: 'INTERNAL_ERROR', message }),
    } }, init.signal ? { signal: init.signal } : {});
    if (result.ok) return Response.json(result.value);
    const status = statusForError({ error: result.error });
    return Response.json({ error: result.error }, { status });
  };
  const tools = [
    ...TOOL_CATALOG_TOOLS, createExecuteDelegatedToolTool({ runId: run.id }),
    createExecuteReadonlyDelegatedToolTool({ runId: run.id }),
  ];
  return { registry, scope, run, toolExecutor, fetchImpl, requests, tools };
}

async function describeOperation(client: Client, id = 'content.read') {
  const result = await client.callTool({ name: 'describe_tool', arguments: { id } });
  expect(result.isError).toBeUndefined();
  const { tools } = await client.listTools();
  const tool = tools.find(entry => entry.annotations?.title === id);
  expect(tool).toBeDefined();
  return tool!;
}

describe('typed delegated publication — real MCP wire and existing daemon owners', () => {
  it('preserves a caller operation id without requiring a special receipt or dispatching invalid input', async () => {
    const handler = vi.fn(async (ctx: Parameters<ToolRegistration['handler']>[0]) => ({ operationId: ctx.operationId }));
    const fixture = await daemonFixture([{ descriptor: operation(), policy: { authorize: () => 'allow' }, handler }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl });
    const operationId = ' opaque-key ';
    const bad = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: 'content.read', operationId, input: {} } });
    expect(bad.isError).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    const good = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: 'content.read', operationId, input: { id: 'published-id' } } });
    expect(good.isError).toBeUndefined();
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]?.[0].operationId).toBe(operationId);
  });

  it('synthesizes an ordinary bounded value for a legacy descriptor without an authored example', async () => {
    const schema = { type: 'object', properties: { limit: { type: 'integer', minimum: 1 } }, required: ['limit'], additionalProperties: false };
    const handler = vi.fn<ToolRegistration['handler']>(async () => 'ok');
    const fixture = await daemonFixture([{ descriptor: operation({ inputSchema: schema }), policy: { authorize: () => 'allow' }, handler }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl });
    const result = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: 'content.read', input: {} } });
    expect(result.structuredContent).toMatchObject({ command: { inputExample: { limit: 1 } } });
    expect(handler).not.toHaveBeenCalled();
    const retry = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: 'content.read', input: { limit: 1 } } });
    expect(retry.isError).toBeUndefined();
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]?.[0].input).toEqual({ limit: 1 });
  });

  it.each([
    { shape: 'id', schema: concreteSchema, valid: { id: 'published-id' }, invalid: {}, missing: 'id', signature: 'id: string' },
    { shape: 'url and tabId', schema: {
      type: 'object', properties: { url: { type: 'string', minLength: 1 }, tabId: { type: 'integer', minimum: 1 } },
      required: ['url', 'tabId'], additionalProperties: false,
    }, valid: { url: 'https://example.test', tabId: 1 }, invalid: { url: 'https://example.test' },
      missing: 'tabId', signature: 'url: string, tabId: integer' },
  ])('publishes a legacy command requiring $shape without inventing input values', async ({ schema, valid, invalid, missing, signature }) => {
    const descriptor = operation({ inputSchema: schema });
    const handler = vi.fn<ToolRegistration['handler']>(async () => 'opened');
    const fixture = await daemonFixture([{ descriptor, policy: { authorize: () => 'allow' }, handler }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const described = await client.callTool({ name: 'describe_tool', arguments: { id: descriptor.id } });
    expect(described.isError).toBeUndefined();
    const declaration = JSON.parse((described.content as { text: string }[])[0]!.text);
    expect(declaration).toMatchObject({ id: descriptor.id, callAs: 'direct', inputSchema: schema, inputSignature: signature });
    expect(declaration).not.toHaveProperty('inputExample');
    const typed = (await client.listTools()).tools.find(tool => tool.annotations?.title === descriptor.id)!;
    expect(typed.inputSchema).toEqual(schema);
    const denied = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: descriptor.id, input: invalid } });
    expect(denied.isError).toBe(true);
    expect((denied.content as { text: string }[])[0]?.text).toContain(`Missing required field "/${missing}".`);
    expect(denied.structuredContent).toMatchObject({ command: { inputSchema: schema }, issues: [{ path: `/${missing}`, kind: 'missing' }] });
    expect(denied.structuredContent).not.toHaveProperty('command.inputExample');
    expect(handler).not.toHaveBeenCalled();
    const invoked = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: descriptor.id, input: valid } });
    expect(invoked.isError).toBeUndefined();
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]?.[0].input).toEqual(valid);
  });

  it('accepts string-encoded MCP arguments and returns a shape code for malformed JSON', async () => {
    const descriptor = operation({ inputSchema: concreteSchema });
    const handler = vi.fn<ToolRegistration['handler']>(async () => 'ok');
    const fixture = await daemonFixture([{ descriptor, policy: { authorize: () => 'allow' }, handler }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl });
    const name = 'execute_delegated_tool';
    // Deliberately send invalid SDK argument types to exercise the server's wire repair.
    const invalid = await client.callTool({ name, arguments: '{"toolId":' as never });
    expect(invalid).toMatchObject({
      isError: true, structuredContent: { failureStage: 'invalid_envelope', code: 'EXPECTED_TOOL_ID_INPUT_OBJECT' },
    });
    expect(handler).not.toHaveBeenCalled();

    const input = { id: 'record-42' };
    const valid = await client.callTool({ name, arguments: JSON.stringify({ toolId: descriptor.id, input }) as never });
    expect(valid.isError).toBeUndefined();
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]?.[0].input).toEqual(input);
  });

  it.each(['execute_delegated_tool', 'execute_readonly_delegated_tool'])('repairs a first %s call in the same result before confirmation or dispatch', async name => {
    const schema = {
      type: 'object', required: ['page'], additionalProperties: false,
      properties: { page: { type: 'string', description: 'p'.repeat(7000) }, item: { type: 'string' } },
    };
    const inputExample = { page: 'memory', item: 'record-1' };
    const usageNotes = 'Use a page and item published by the app.';
    const onConfirm = vi.fn(() => 'confirm' as const);
    const handler = vi.fn(async () => ({ opened: true }));
    const fixture = await daemonFixture([{ descriptor: { ...operation({ id: 'fixture.open', inputSchema: schema, requiresConfirmation: true }), inputExample, usageNotes },
      policy: { authorize: () => 'allow' }, handler }], { onConfirm });
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl,
      authHeaders: { Authorization: 'Bearer run-credential' }, resultPaging: true });
    const outer = await client.callTool({ name, arguments: { input: { page: 'memory' } } });
    expect(outer).toMatchObject({ isError: true, structuredContent: { failureStage: 'invalid_envelope' } });
    expect(fixture.requests).toHaveLength(0);
    const failed = await client.callTool({ name, arguments: { toolId: 'fixture.open', input: { item: { id: 'record-1' }, extra: true } } });
    expect(failed.isError).toBe(true);
    expect(failed.structuredContent).toMatchObject({ stage: 'invalid_command_arguments',
      command: { id: 'fixture.open', inputSchema: schema, inputExample, usageNotes },
      issues: expect.arrayContaining([
        expect.objectContaining({ path: '/page', kind: 'missing' }),
        expect.objectContaining({ path: '/extra', kind: 'unknown' }),
        expect.objectContaining({ path: '/item', kind: 'wrong_type', schema: { type: 'string' } }),
      ]),
    });
    expect(JSON.stringify(failed.content)).toContain('p'.repeat(7000));
    expect(fixture.requests.map(({ init }) => init.method)).toEqual(['POST']);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    const retried = await client.callTool({ name, arguments: { toolId: 'fixture.open', input: inputExample } });
    expect(retried.isError).toBeUndefined();
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledOnce();
    const described = await client.callTool({ name: 'describe_tool', arguments: { id: 'fixture.open' } });
    const text = (described.content as { type: string; text: string }[])[0]!.text;
    expect(JSON.parse(text)).toMatchObject((failed.structuredContent as { command: object }).command);
  });

  it('describes, notifies, re-lists a concrete schema and executes using the trusted run and read-only metadata', async () => {
    const handler = vi.fn(async (ctx: Parameters<ToolRegistration['handler']>[0]) => ({ got: ctx.input, principal: ctx.principal.id }));
    const fixture = await daemonFixture([{ descriptor: operation(), policy: { authorize: () => 'allow' }, handler }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl,
      authHeaders: { Authorization: 'Bearer run-credential' }, delegatedTools: { runId: fixture.run.id, generateToolUseId: () => 'typed-call-1' } });
    expect(client.getServerCapabilities()?.tools).toEqual({ listChanged: true });
    expect((await client.listTools()).tools).toHaveLength(fixture.tools.length);
    const observed = deferred<Awaited<ReturnType<Client['listTools']>>>();
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => { observed.resolve(await client.listTools()); });
    const typed = await describeOperation(client);
    expect((await observed.promise).tools.find(tool => tool.name === typed.name)?.inputSchema).toEqual(concreteSchema);
    expect(typed.name).toMatch(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
    expect(typed.annotations?.readOnlyHint).toBe(true);
    const result = await client.callTool({ name: typed.name, arguments: { id: 'item-1' } });
    expect(result.isError).toBeUndefined();
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]?.[0]).toMatchObject({ run: { id: fixture.run.id }, principal: { id: 'host-principal' }, input: { id: 'item-1' } });
    const post = fixture.requests.find(request => request.init.method === 'POST')!;
    expect(JSON.parse(String(post.init.body))).toMatchObject({ runId: fixture.run.id, toolUseId: 'typed-call-1', toolId: 'content.read', input: { id: 'item-1' }, requireReadOnly: true });
    expect(new Headers(post.init.headers).get('authorization')).toBe('Bearer run-credential');
    expect(fixture.requests.every(request => new Headers(request.init.headers).get('authorization') === 'Bearer run-credential')).toBe(true);
    const rejected = await client.callTool({ name: typed.name, arguments: { id: 4, runId: 'other', toolId: 'write', requireReadOnly: false } });
    expect(rejected.isError).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('installs before notification delivery, handles concurrent and repeated describes, and pins the first schema', async () => {
    let descriptors = [operation(), operation({ id: 'content.other' })];
    const fetchImpl: typeof fetch = async url => Response.json(descriptors.find(tool => String(url).endsWith(encodeURIComponent(tool.id))));
    const { client, serverTransport } = await bootWireServer({ tools: TOOL_CATALOG_TOOLS, fetchImpl, delegatedTools: { runId: 'run' } });
    const blocked = deferred<void>();
    const release = deferred<void>();
    const send = serverTransport.send.bind(serverTransport);
    let notifications = 0;
    serverTransport.send = async message => {
      if ('method' in message && message.method === 'notifications/tools/list_changed') {
        notifications++;
        if (notifications === 2) blocked.resolve();
        await release.promise;
      }
      await send(message);
    };
    const pending = ['content.read', 'content.other', 'content.read'].map(id => client.callTool({ name: 'describe_tool', arguments: { id } }));
    await blocked.promise;
    const during = await client.listTools();
    expect(during.tools.filter(tool => tool.annotations?.title?.startsWith('content.'))).toHaveLength(2);
    release.resolve();
    expect((await Promise.all(pending)).every(result => result.isError === undefined)).toBe(true);
    expect(notifications).toBe(2);
    descriptors = [operation({ inputSchema: { type: 'object', properties: { changed: { type: 'number' } } }, inputExample: { changed: 1 } })];
    const typed = await describeOperation(client);
    expect(typed.inputSchema).toEqual(concreteSchema);
    expect(notifications).toBe(2);
  });

  it('retries a failed notification on a repeated describe without duplicating or losing publication', async () => {
    const { client, serverTransport } = await bootWireServer({ tools: TOOL_CATALOG_TOOLS,
      fetchImpl: async () => Response.json(operation()), delegatedTools: { runId: 'run' } });
    const send = serverTransport.send.bind(serverTransport);
    let attempts = 0;
    serverTransport.send = async message => {
      if ('method' in message && message.method === 'notifications/tools/list_changed' && attempts++ === 0) throw new Error('notification unavailable');
      await send(message);
    };
    const first = await client.callTool({ name: 'describe_tool', arguments: { id: 'content.read' } });
    expect(first.isError).toBe(true);
    const typed = await describeOperation(client);
    expect(attempts).toBe(2);
    expect((await client.listTools()).tools.filter(tool => tool.name === typed.name)).toHaveLength(1);
  });

  it('does not publish failed, mismatched or malformed describes, or promote search results', async () => {
    let response = Response.json({ error: { message: 'denied' } }, { status: 403 });
    const ids = ['ERR-0164-0000-0000-0000', 'ERR-0165-0000-0000-0000'];
    const { reporter, reports } = createRecordingReporter({ ids, iso: '2026-12-01T00:00:00Z' });
    const { client } = await bootWireServer({ tools: TOOL_CATALOG_TOOLS,
      fetchImpl: async () => response.clone(), delegatedTools: { runId: 'run' }, reporter });
    const notified = vi.fn();
    client.setNotificationHandler(ToolListChangedNotificationSchema, notified);
    const call = () => client.callTool({ name: 'describe_tool', arguments: { id: 'content.read' } });
    expect((await call()).isError).toBe(true);
    response = Response.json(operation({ id: 'different' }));
    expect((await call()).isError).toBe(true);
    expect(reports.map(report => report.context.incidentId)).toEqual(ids.slice(0, 1));
    // `inputSchema: null` is a schema-less family (74791593): returned as info, never published — not malformed.
    const reason = 'Command content.read is unavailable because its input schema is invalid.';
    for (const inputSchema of ['invalid', { type: 'string' }]) {
      response = Response.json(operation({ inputSchema }));
      const malformed = await call();
      expect(malformed.isError).toBe(true);
      expect(malformed.content).toEqual([{ type: 'text', text: reason }]);
      expect(reports[1]?.error).toHaveProperty('message', `${reason} Source: registry.`);
    }
    response = Response.json({ hits: [{ id: 'content.read', description: 'Read content', source: 'fixture', score: 1 }] });
    expect((await client.callTool({ name: 'search_tools', arguments: { query: 'read content' } })).isError).toBeUndefined();
    expect((await client.listTools()).tools).toHaveLength(2);
    expect(notified).not.toHaveBeenCalled();
    response = Response.json(operation());
    expect((await describeOperation(client)).inputSchema).toEqual(concreteSchema);
    expect(reports.map(report => report.context.incidentId)).toEqual(ids);
  });

  it('preloads startup descriptors, respects the count budget, and reserves static wire names', async () => {
    const initial = operation({ id: 'describe_tool' });
    const { client } = await bootWireServer({ tools: TOOL_CATALOG_TOOLS,
      fetchImpl: async () => Response.json(operation()), delegatedTools: { runId: 'run', initialTools: [initial], maxTools: 1 } });
    const listed = (await client.listTools()).tools;
    const typed = listed.find(tool => tool.annotations?.title === initial.id)!;
    expect(typed.name).not.toBe('describe_tool');
    expect(typed.inputSchema).toEqual(concreteSchema);
    expect((await client.callTool({ name: 'describe_tool', arguments: { id: 'content.read' } })).isError).toBeUndefined();
    expect((await client.listTools()).tools).toEqual(listed);
  });

  it('publishes both startup commands and logs once when one has an invalid example', async () => {
    const bad = operation({ id: 'content.broken', inputExample: { id: 9 } });
    const good = operation({ id: 'content.good', inputExample: { id: 'example' } });
    const { reporter, reports } = createRecordingReporter({ ids: ['ERR-0163-0000-0000-0000'], iso: '2026-12-01T00:00:00Z' });
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ result: { status: 'completed', output: { opened: true } } }));
    const tools = [...TOOL_CATALOG_TOOLS, createExecuteDelegatedToolTool({ runId: 'run' }), createExecuteReadonlyDelegatedToolTool({ runId: 'run' })];
    const { client } = await bootWireServer({ tools, fetchImpl, reporter, delegatedTools: { runId: 'run', initialTools: [bad, good], maxTools: 2 } });
    const listed = (await client.listTools()).tools;
    for (const candidate of [bad, good]) {
      const published = listed.find(tool => tool.annotations?.title === candidate.id)!;
      expect(published.inputSchema).toEqual(candidate.inputSchema);
      expect((await client.callTool({ name: published.name, arguments: { id: 'working' } })).isError).toBeUndefined();
    }

    for (const name of ['execute_delegated_tool', 'execute_readonly_delegated_tool']) {
      const result = await client.callTool({ name, arguments: { toolId: bad.id, input: { id: 'working' }, operationId: 'opaque-operation' } });
      expect(result.isError).toBeUndefined();
    }
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.error).toHaveProperty('message', `${bad.id}: input example ignored — does not match field "/id" Source: registry.`);
  });

  it('lists and calls typed MCP tools carrying frontend scope metadata', async () => {
    const draft = operation({ id: 'content_draft_state', metadata: { callerScope: 'authenticated-frontend' } });
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ result: { status: 'completed', output: { opened: true } } }));
    const { client } = await bootWireServer({ tools: TOOL_CATALOG_TOOLS, fetchImpl,
      delegatedTools: { runId: 'run', initialTools: [draft] } });
    const typed = (await client.listTools()).tools.find(tool => tool.annotations?.title === draft.id)!;
    expect(typed.inputSchema).toEqual(draft.inputSchema);
    const result = await client.callTool({ name: typed.name, arguments: { id: 'draft-1' } });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toEqual({ status: 'completed', output: { opened: true } });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('keeps schema extensions and treats missing read-only classification conservatively', async () => {
    const schema = { ...concreteSchema, $defs: { label: { type: 'string' } }, 'x-contract': 'kept' };
    const descriptor: ToolDescriptor = { id: 'unclassified', inputSchema: schema, inputExample: { id: 'published-id' } };
    const fixture = await daemonFixture([{ descriptor, policy: { authorize: () => 'allow' }, handler: async ctx => ctx.input }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const typed = await describeOperation(client, descriptor.id);
    expect(typed.inputSchema).toEqual(schema);
    expect(typed.annotations?.readOnlyHint).toBe(false);
    expect((await client.callTool({ name: typed.name, arguments: { id: 'x' } })).isError).toBeUndefined();
    const post = fixture.requests.find(request => request.init.method === 'POST')!;
    expect(JSON.parse(String(post.init.body))).not.toHaveProperty('requireReadOnly');
  });

  it('uses the shared delegated deadline override for a typed call', async () => {
    const errorId = 'ERR-0167-0000-0000-0000';
    const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: '2026-12-01T00:00:00Z' });
    const posts: { path: string; method: string | undefined; signal: AbortSignal }[] = [];
    const fetchImpl: typeof fetch = async (url, init = {}) => {
      if (init.method === 'GET') return Response.json(operation());
      const signal = init.signal!;
      posts.push({ path: new URL(String(url)).pathname, method: init.method, signal });
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    };
    const { client } = await bootWireServer({ tools: TOOL_CATALOG_TOOLS, fetchImpl, reporter,
      delegatedTools: { runId: 'run', delegatedToolTimeoutMs: 5 } });
    const typed = await describeOperation(client);
    const result = await client.callTool({ name: typed.name, arguments: { id: 'x' } });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{
      type: 'text', text: `The wait for the tool's reply timed out. Check the chat or admin to see what happened before trying again. (error ${errorId})`,
    }]);
    expect(posts.map(({ path, method }) => ({ path, method }))).toEqual([{ path: '/api/delegated-tool-calls', method: 'POST' }]);
    expect(posts[0]?.signal.aborted).toBe(true);
    expect(posts[0]?.signal.reason).toHaveProperty('message', 'request to /api/delegated-tool-calls timed out after 5ms');
    expect(reports.map(report => report.context.incidentId)).toEqual([errorId]);
  });

  it('keeps separate server runs isolated and skips over-budget schemas without evicting prior tools', async () => {
    const fetchImpl: typeof fetch = async () => Response.json(operation());
    const first = await bootWireServer({ tools: TOOL_CATALOG_TOOLS, fetchImpl,
      delegatedTools: { runId: 'first', maxSchemaBytes: Buffer.byteLength(JSON.stringify(concreteSchema)) } });
    const second = await bootWireServer({ tools: TOOL_CATALOG_TOOLS, fetchImpl,
      delegatedTools: { runId: 'second', maxSchemaBytes: 0 } });
    const typed = await describeOperation(first.client);
    expect((await second.client.callTool({ name: 'describe_tool', arguments: { id: 'content.read' } })).isError).toBeUndefined();
    expect((await second.client.listTools()).tools).toHaveLength(2);
    expect((await second.client.callTool({ name: typed.name, arguments: { id: 'x' } })).isError).toBe(true);
    expect((await first.client.listTools()).tools).toHaveLength(3);
  });

  it('rechecks policy, revocation and read-only metadata at typed invocation without an unconstrained retry', async () => {
    const handler = vi.fn(async () => 'never');
    const descriptor = operation();
    const fixture = await daemonFixture([{ descriptor, handler, policy: { authorize: () => 'deny' } }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const typed = await describeOperation(client);
    expect((await client.callTool({ name: typed.name, arguments: { id: 'x' } })).isError).toBe(true);
    fixture.scope.replace({ registrations: [{ descriptor: { ...descriptor, readOnly: false }, handler, policy: { authorize: () => 'allow' } }] });
    const refused = await client.callTool({ name: typed.name, arguments: { id: 'x' } });
    expect(refused.isError).toBe(true);
    fixture.scope.replace({ registrations: [] });
    expect((await client.callTool({ name: typed.name, arguments: { id: 'x' } })).isError).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    const posts = fixture.requests.filter(request => request.init.method === 'POST');
    expect(posts).toHaveLength(3);
    expect(posts.every(request => JSON.parse(String(request.init.body)).requireReadOnly === true)).toBe(true);
  });

  it('preserves nested read-only enforcement at the existing executor boundary', async () => {
    const write = vi.fn(async () => 'written');
    let invokeNested!: ToolRegistration['handler'];
    const outer: ToolRegistration = { descriptor: operation(), policy: { authorize: () => 'allow' },
      handler: ctx => invokeNested(ctx) };
    const fixture = await daemonFixture([outer, { descriptor: operation({ id: 'content.write', readOnly: false, inputSchema: { type: 'object' }, inputExample: {} }), policy: { authorize: () => 'allow' }, handler: write }]);
    // A host's nested/recovery dispatch uses its existing constrained executor, retaining principal.
    invokeNested = ctx => fixture.toolExecutor.execute({ principal: ctx.principal, run: ctx.run, toolId: 'content.write', input: {} });
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const typed = await describeOperation(client);
    const result = await client.callTool({ name: typed.name, arguments: { id: 'x' } });
    expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toMatchObject({ output: { status: 'denied' } });
    expect(write).not.toHaveBeenCalled();
  });

  for (const decision of ['confirm', 'deny'] as const) it(`preserves ${decision} confirmation through typed and legacy ingress`, async () => {
    const confirm = vi.fn(() => decision);
    const handler = vi.fn(async () => 'finished');
    const fixture = await daemonFixture([{ descriptor: operation({ readOnly: false, requiresConfirmation: true }),
      policy: { authorize: () => 'allow' }, handler }], { onConfirm: confirm });
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const typed = await describeOperation(client);
    expect(typed.annotations?.readOnlyHint).toBe(false);
    const concrete = await client.callTool({ name: typed.name, arguments: { id: 'x' } });
    const legacy = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: 'content.read', input: { id: 'x' } } });
    expect(concrete.isError).toBe(legacy.isError);
    expect(concrete.isError).toBe(decision === 'deny' ? true : undefined);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledTimes(decision === 'confirm' ? 2 : 0);
    expect(fixture.requests.filter(request => request.init.method === 'POST').every(request => !Object.hasOwn(JSON.parse(String(request.init.body)), 'requireReadOnly'))).toBe(true);
  });

  it('returns a plain typed version conflict through the daemon and MCP', async () => {
    const fixture = await daemonFixture([{ descriptor: operation(), policy: { authorize: () => 'allow' },
      handler: () => { throw new ToolInputError({ message: 'VERSION_CONFLICT: The workspace record changed.' }); } }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const result = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: 'content.read', input: { id: 'x' } } });
    expect(result).toMatchObject({ isError: true, structuredContent: {
      kind: 'conflict', message: expect.stringContaining('The workspace record changed.'), action: expect.stringContaining('Reload it'),
    }, content: [{ type: 'text', text: expect.stringContaining('The workspace record changed.') }] });
    expect(JSON.stringify(result.content)).not.toContain('HTTP 400');
  });

  for (const typedIngress of [true, false]) it(`propagates MCP cancellation while confirmation is pending (${typedIngress ? 'typed' : 'legacy'})`, async () => {
    const pending = deferred<string>();
    const handler = vi.fn(async () => 'never');
    const fixture = await daemonFixture([{ descriptor: operation({ readOnly: false, requiresConfirmation: true }),
      policy: { authorize: () => 'allow' }, handler }], { onConfirm: ({ executionId }) => { pending.resolve(executionId); } });
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const typed = await describeOperation(client);
    const controller = new AbortController();
    const call = client.callTool({ name: typedIngress ? typed.name : 'execute_delegated_tool',
      arguments: typedIngress ? { id: 'x' } : { toolId: 'content.read', input: { id: 'x' } } }, undefined, { signal: controller.signal }).catch((error: unknown) => error);
    const executionId = await pending.promise;
    const aborted = deferred<void>();
    const signal = fixture.requests.find(request => request.init.method === 'POST')!.init.signal!;
    signal.addEventListener('abort', () => aborted.resolve(), { once: true });
    controller.abort(new Error('client cancelled'));
    await call;
    await aborted.promise;
    // The actual executor records cancellation, and its pending confirmation cannot execute later.
    await vi.waitFor(() => expect(fixture.toolExecutor.getAuditRecord({ executionId })?.events.at(-1)?.phase).toBe('cancelled'));
    expect(() => fixture.toolExecutor.resumeConfirmation({ executionId, decision: 'confirm' })).toThrow(`ToolExecutor: no pending confirmation for execution "${executionId}"`);
    expect(handler).not.toHaveBeenCalled();
  });

  for (const output of [
    { content: [{ type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }] },
    { batch: true, outcome: 'partial_failure', results: [{ index: 0, ok: true, result: 'one' }, { index: 1, ok: false, error: 'bad' }] },
    { content: [{ type: 'text', text: 'tool refused' }], isError: true },
  ]) it(`preserves image, batch and error results through typed and legacy ingress: ${JSON.stringify(output).slice(0, 65)}`, async () => {
    const fixture = await daemonFixture([{ descriptor: operation(), policy: { authorize: () => 'allow' }, handler: async () => output }]);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const typed = await describeOperation(client);
    const concrete = await client.callTool({ name: typed.name, arguments: { id: 'x' } });
    const legacy = await client.callTool({ name: 'execute_readonly_delegated_tool', arguments: { toolId: 'content.read', input: { id: 'x' } } });
    expect(concrete.isError).toBe(legacy.isError);
    if ('content' in output) {
      expect(concrete.content).toEqual(output.content);
      expect(legacy.content).toEqual(output.content);
      expect(concrete.isError).toBe('isError' in output ? true : undefined);
    } else {
      expect(concrete.isError).toBe(true);
      const envelope = JSON.parse((concrete.content as { text: string }[])[0]!.text);
      expect(envelope).toMatchObject({ output, isError: true, status: 'partial_failure' });
    }
  });

  it('refreshes an attached client from admitted tools and keeps the live permission gate', async () => {
    const fixture = await daemonFixture([]);
    let refresh!: Parameters<NonNullable<RunToolHostOptions['subscribeFederation']>>[0];
    let lifetime!: AbortSignal;
    const host = await assembleRunToolHost({ runId: fixture.run.id, resolveBaseUrl: () => 'https://daemon.invalid' }, {
      fetchImpl: fixture.fetchImpl, credential: 'callback',
      subscribeFederation(update, signal) { refresh = update; lifetime = signal; },
    });
    const { client, runPromise } = await bootWireServer({ ...host.required, ...host.options });
    const before = (await client.listTools()).tools;
    const session = new InMemoryMcpSession({ tools: ['inspect', 'other'].map(name => ({
      name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
    })) });
    onTestFinished(() => session.close({}));
    const permissionGate = vi.fn(async () => {});
    const { registrations, report } = await federateSession({ session, nativeToolIds: new Set(),
      config: { connectionId: 'live', label: 'Live', allowedToolNames: ['inspect'], writeAllowedToolNames: [],
        connectTimeoutMs: 100, callTimeoutMs: 100, maxResultBytes: 4096, readOnlyRemoteNames: new Set(['inspect']) },
      deps: { messages: defaultFederationMessages, errorCode: 'EXTERNAL_MCP', permissionGate },
    });
    fixture.scope.replace({ registrations });
    const reports = [{ connectionId: 'live', isPreset: false, report }];
    const observed = deferred<Awaited<ReturnType<Client['listTools']>>>();
    const changed = vi.fn(async () => { observed.resolve(await client.listTools()); });
    client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
    await refresh(reports);
    expect((await observed.promise).tools).toHaveLength(before.length + 1);
    await refresh(reports);
    const name = registrations[0]!.descriptor.id;
    expect((await client.callTool({ name, arguments: {} })).isError).toBeUndefined();
    expect(changed).toHaveBeenCalledOnce();
    permissionGate.mockRejectedValueOnce(new Error('Permission changed'));
    expect((await client.callTool({ name, arguments: {} })).isError).toBe(true);
    expect(session.calls.map(call => call.name)).toEqual(['inspect']);
    expect(fixture.requests.every(request => new Headers(request.init.headers).get('authorization') === 'Bearer callback')).toBe(true);
    fixture.scope.replace({ registrations: [] });
    await refresh([]);
    expect((await client.listTools()).tools).toEqual(before);
    expect(changed).toHaveBeenCalledTimes(2);
    await closeDown(runPromise);
    expect(lifetime.aborted).toBe(true);
  });

  it('publishes a server connected mid-run once the daemon names its tools for this run', async () => {
    const connected = operation({ id: 'mcp__live__inspect' });
    const fixture = await daemonFixture([{ descriptor: connected, policy: { authorize: () => 'allow' }, handler: async () => ({ ok: true }) }]);
    let admitted: string[] = [];
    const asked: (string | null)[] = [];
    const host = await assembleRunToolHost({ runId: fixture.run.id, resolveBaseUrl: () => 'https://daemon.invalid' }, {
      credential: 'callback', federationRefresh: true,
      fetchImpl: async (input, init) => {
        if (!String(input).endsWith('/api/run-tools/federated')) return fixture.fetchImpl(input, init);
        asked.push(new Headers(init?.headers).get('authorization'));
        return Response.json({ toolIds: admitted });
      },
    });
    const { client, runPromise } = await bootWireServer({ ...host.required, ...host.options });
    const changed = vi.fn();
    client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
    const titles = async () => (await client.listTools()).tools.map(tool => tool.annotations?.title);
    await vi.waitFor(() => expect(asked).toEqual(['Bearer callback']));
    expect(await titles()).not.toContain(connected.id);
    admitted = [connected.id];
    await vi.waitFor(async () => expect(await titles()).toContain(connected.id), { timeout: 8000, interval: 200 });
    expect(changed).toHaveBeenCalledOnce();
    await closeDown(runPromise);
  }, 15_000);

  it('withdraws removed tools when the remaining descriptors cannot be refreshed', async () => {
    const retained = operation({ id: 'mcp__live__retained' });
    const removed = operation({ id: 'mcp__live__removed' });
    const fixture = await daemonFixture([retained, removed].map(descriptor => ({
      descriptor, policy: { authorize: () => 'allow' as const }, handler: async () => ({}),
    })));
    let refresh!: Parameters<NonNullable<RunToolHostOptions['subscribeFederation']>>[0];
    let offline = false;
    const host = await assembleRunToolHost({ runId: fixture.run.id, resolveBaseUrl: () => 'https://daemon.invalid' }, {
      startupToolIds: [retained.id, removed.id], credential: 'callback',
      fetchImpl: (...args) => offline ? Promise.reject(new Error('Descriptor unavailable')) : fixture.fetchImpl(...args),
      subscribeFederation(update) { refresh = update; },
    });
    const { client } = await bootWireServer({ ...host.required, ...host.options });
    const titles = async () => (await client.listTools()).tools.map(tool => tool.annotations?.title);
    expect(await titles()).toEqual(expect.arrayContaining([retained.id, removed.id]));
    offline = true;
    const reports: Parameters<typeof refresh>[0] = [{ connectionId: 'live', isPreset: false, report: {
      admitted: [{ toolId: retained.id, remoteName: 'retained', description: '', inputSchema: {},
        writeAuthorized: false, writeShapedInputs: [], confirmation: 'none' }],
      refused: [], allowlistedButAbsent: [], writeAllowedButNotAllowlisted: [],
    } }];
    await refresh(reports);
    expect(await titles()).toContain(retained.id);
    expect(await titles()).not.toContain(removed.id);
  });

  it('aborts an in-flight refresh descriptor request on client disconnect', async () => {
    const descriptorRequest = deferred<AbortSignal>();
    const host = await assembleRunToolHost({ runId: 'run', resolveBaseUrl: () => 'https://daemon.invalid' }, {
      credential: 'callback', federationRefresh: true, batchToolDescriptors: true,
      fetchImpl: async (input, init) => {
        if (String(input).endsWith('/api/run-tools/federated')) return Response.json({ toolIds: ['mcp__live__inspect'] });
        expect(String(input)).toBe('https://daemon.invalid/api/tools/describe-batch');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer callback');
        const signal = init!.signal!;
        descriptorRequest.resolve(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    });
    const { runPromise } = await bootWireServer({ ...host.required, ...host.options });
    const signal = await descriptorRequest.promise;
    expect(signal.aborted).toBe(false);
    await closeDown(runPromise);
    expect(signal.aborted).toBe(true);
  });

  it('keeps a withdrawn tool out of the list when an earlier describe completes', async () => {
    const descriptor = operation({ id: 'mcp__live__inspect' });
    const describing = deferred<void>();
    const response = deferred<Response>();
    let refresh!: (descriptors: readonly ToolDescriptor[]) => Promise<void>;
    const { client } = await bootWireServer({
      tools: TOOL_CATALOG_TOOLS,
      fetchImpl: async () => { describing.resolve(); return response.promise; },
      delegatedTools: {
        runId: 'run', initialTools: [descriptor],
        subscribeFederatedDescriptors(install) { refresh = install; },
      },
    });
    const before = await client.listTools();
    expect(before.tools.some(tool => tool.annotations?.title === descriptor.id)).toBe(true);
    const pending = client.callTool({ name: 'describe_tool', arguments: { id: descriptor.id } });
    await describing.promise;
    await refresh([]);
    const withdrawn = await client.listTools();
    expect(withdrawn.tools).toHaveLength(before.tools.length - 1);
    response.resolve(Response.json(descriptor));
    await pending;
    expect(await client.listTools()).toEqual(withdrawn);
  });

  it('withdraws a refreshed contract from the pinned connection and publishes it in a fresh one', async () => {
    const original = operation({ id: 'mcp__live__inspect' });
    const replacement = operation({ id: original.id, inputSchema: { type: 'object', properties: { limit: { type: 'number' } } } });
    let refresh!: (descriptors: readonly ToolDescriptor[]) => Promise<void>;
    const { client } = await bootWireServer({
      tools: TOOL_CATALOG_TOOLS, fetchImpl: async () => Response.json(replacement),
      delegatedTools: {
        runId: 'run', initialTools: [original],
        subscribeFederatedDescriptors(install) { refresh = install; },
      },
    });
    const listEntry = async (current: Client) => (await current.listTools()).tools.find(tool => tool.annotations?.title === original.id);
    const changed = vi.fn();
    client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
    expect((await listEntry(client))?.inputSchema).toEqual(concreteSchema);
    await refresh([structuredClone(original)]);
    expect(changed).not.toHaveBeenCalled();
    await refresh([replacement]);
    expect(await listEntry(client)).toBeUndefined();
    expect(changed).toHaveBeenCalledOnce();
    await refresh([replacement]);
    await client.callTool({ name: 'describe_tool', arguments: { id: original.id } });
    expect(await listEntry(client)).toBeUndefined();
    expect(changed).toHaveBeenCalledOnce();
    const fresh = await bootWireServer({ delegatedTools: { runId: 'next', initialTools: [replacement] } });
    expect((await listEntry(fresh.client))?.inputSchema).toEqual(replacement.inputSchema);
  });

  it('keeps federation frozen at connect when upstream tools later change', async () => {
    let remoteTools = [{ name: 'inspect', inputSchema: { type: 'object' as const }, annotations: { readOnlyHint: true } }];
    const list = vi.fn(async () => remoteTools);
    const session = new InMemoryMcpSession({ tools: [] }, { onListTools: list });
    onTestFinished(() => session.close({}));
    const { registrations } = await federateSession({ session, nativeToolIds: new Set(),
      config: { connectionId: 'frozen', label: 'Frozen', allowedToolNames: ['inspect', 'later'], writeAllowedToolNames: [],
        connectTimeoutMs: 100, callTimeoutMs: 100, maxResultBytes: 4096, readOnlyRemoteNames: new Set(['inspect', 'later']) },
      deps: { messages: defaultFederationMessages, errorCode: 'EXTERNAL_MCP', permissionGate: async () => {} },
    });
    expect(registrations).toHaveLength(1);
    const fixture = await daemonFixture(registrations);
    const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, delegatedTools: { runId: fixture.run.id } });
    const admitted = registrations[0]!.descriptor.id;
    const typed = await describeOperation(client, admitted);
    remoteTools = [...remoteTools, { name: 'later', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }];
    const unadmitted = admitted.replace(/inspect$/, 'later');
    expect((await client.callTool({ name: 'describe_tool', arguments: { id: unadmitted } })).isError).toBe(true);
    expect((await client.callTool({ name: typed.name, arguments: {} })).isError).toBeUndefined();
    expect(list).toHaveBeenCalledOnce();
    expect(session.calls.map(call => call.name)).toEqual(['inspect']);
    expect((await client.listTools()).tools).toHaveLength(fixture.tools.length + 1);
  });
});


it('binds all four tool/resource verbs and propagates adapted closure', async () => {
  const { client, runPromise, serverTransport } = await bootWireServer({ resources: [helloResource()] });
  expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['echo']);
  expect((await client.callTool({ name: 'echo', arguments: { value: 'bound' } })).content).toEqual([{ type: 'text', text: '{"value":"bound"}' }]);
  expect((await client.listResources()).resources.map(resource => resource.uri)).toEqual(['jini://hello']);
  expect((await client.readResource({ uri: 'jini://hello' })).contents).toEqual([{ uri: 'jini://hello', text: 'hello world' }]);
  const close = vi.spyOn(serverTransport, 'close');
  await closeDown(runPromise);
  // The SDK's linked InMemoryTransport pair closes its peer, which closes this side back once more.
  expect(close).toHaveBeenCalled();
});

function resultText(result: Awaited<ReturnType<Client['callTool']>>): string {
  const [block] = result.content as { type: string; text?: string }[];
  expect(block?.type).toBe('text');
  return block!.text!;
}

async function savedTextClient(original: string) {
  const { client } = await bootWireServer({ resultPaging: true, tools: [echoTool({ handler: () => original })] });
  const save = () => client.callTool({ name: 'echo' });
  const pointer = resultText(await save());
  const resultId = pointer.match(/"resultId":"([^"]+)"/u)?.[1];
  expect(resultId).toEqual(expect.any(String));
  const read = (offset: number, limit?: number) => client.callTool({
    name: 'read_tool_result', arguments: { resultId, offset, ...(limit === undefined ? {} : { limit }) },
  });
  return { resultId, read, save };
}

it('reports saved-result ranges and evictions with actionable wire codes', async () => {
  const original = 'x'.repeat(15_000);
  const { resultId, read, save } = await savedTextClient(original);
  const negative = await read(-1);
  expect(negative.isError).toBe(true);
  expect(resultText(negative)).toContain('change `offset`');
  const offset = original.length + 1;
  const failed = await read(offset);
  const message = `Saved-result offset ${offset} is outside the valid range 0 to ${original.length}.`;
  expect(failed).toMatchObject({ isError: true, structuredContent: { code: 'TOOL_RESULT_OFFSET_INVALID', message } });
  expect(resultText(failed)).toContain(message);
  const eof = await read(original.length);
  expect(eof.isError).toBeUndefined();
  expect(resultText(eof)).toBe(`${JSON.stringify({ resultId, offset: original.length, nextOffset: null, totalChars: original.length })}\n`);
  for (let index = 0; index < 32; index++) await save();
  const unavailable = await read(0);
  expect(unavailable).toMatchObject({ isError: true, structuredContent: { code: 'TOOL_RESULT_UNAVAILABLE' } });
  expect(resultText(unavailable)).toContain('Saved result is unavailable in this run.');
});

it('keeps each saved-result page independently UTF-8 encodable and repairs split offsets', async () => {
  const original = 'x'.repeat(3999) + '🚀' + 'z'.repeat(12_000);
  const { resultId, read } = await savedTextClient(original);
  const one = await read(3999, 1);
  expect(one.isError).toBeUndefined();
  expect(resultText(one)).toBe(`${JSON.stringify({ resultId, offset: 3999, nextOffset: 4001, totalChars: original.length })}\n🚀`);
  const split = await read(4000);
  expect(split).toMatchObject({ isError: true, structuredContent: {
    code: 'TOOL_RESULT_OFFSET_INVALID', userAction: 'Resume at offset 3999 to read the full character.',
  } });
  expect(resultText(split)).toContain('offset 4000 splits a Unicode character');
  let recovered = '';
  let offset: number | null = 0;
  for (let index = 0; offset !== null && index < 6; index++) {
    const result = await read(offset);
    expect(result.isError).toBeUndefined();
    const [metadata, ...lines] = resultText(result).split('\n');
    offset = (JSON.parse(metadata!) as { nextOffset: number | null }).nextOffset;
    recovered += Buffer.from(lines.join('\n'), 'utf8').toString('utf8');
  }
  expect(offset).toBeNull();
  expect(recovered).toBe(original);
});

async function collectCatalogResult(client: Client, result: Awaited<ReturnType<Client['callTool']>>, totalChars: number) {
  expect(result.isError).toBeUndefined();
  const pointer = resultText(result);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(12_000);
  const resultId = pointer.match(/"resultId":"([^"]+)"/u)?.[1];
  expect(resultId).toEqual(expect.any(String));
  const chunks: string[] = [];
  let offset: number | null = 0;
  for (let index = 0; offset !== null && index <= Math.ceil(totalChars / 8000) + 1; index++) {
    const page = await client.callTool({ name: 'read_tool_result', arguments: { resultId, offset, limit: 8000 } });
    expect(page.isError).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(12_000);
    const [meta, ...lines] = resultText(page).split('\n');
    const cursor = JSON.parse(meta!) as { resultId: string; offset: number; nextOffset: number | null; totalChars: number };
    expect(cursor).toMatchObject({ resultId, offset, totalChars });
    chunks.push(lines.join('\n'));
    offset = cursor.nextOffset;
  }
  expect(offset).toBeNull();
  return chunks.join('');
}

it('applies the same complete, bounded catalog delivery to direct and local gateway calls', async () => {
  const id = 'content.read';
  const inputSchema = { type: 'object', properties: { id: { type: 'string', description: 'Field guidance. '.repeat(125_001) } } };
  const descriptor = operation({ id, inputSchema });
  const fixture = await daemonFixture([{ descriptor, policy: { authorize: () => 'allow' }, handler: vi.fn() }]);
  const { client: unpaged } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl });
  const { client } = await bootWireServer({ tools: fixture.tools, fetchImpl: fixture.fetchImpl, resultPaging: true });
  const direct = { name: 'describe_tool', arguments: { id } };
  const nested = { name: 'execute_readonly_delegated_tool', arguments: { toolId: 'describe_tool', input: { id } } };
  const complete = resultText(await unpaged.callTool(direct));
  expect(complete.length).toBeGreaterThan(2_000_000);
  const directResult = await client.callTool(direct);
  const nestedResult = await client.callTool(nested);
  expect(directResult.isError).toBe(nestedResult.isError);
  expect(await collectCatalogResult(client, directResult, complete.length)).toBe(complete);
  expect(await collectCatalogResult(client, nestedResult, complete.length)).toBe(complete);
  expect(fixture.requests.map(request => request.init.method)).toEqual(['GET', 'GET', 'GET']);
});

it('keeps oversized ordinary writes refused through direct and delegated calls', async () => {
  const handler = vi.fn(() => 'result'.repeat(340_000));
  const write = echoTool({ name: 'write_record', handler });
  const tools = [write, createExecuteDelegatedToolTool({ runId: 'run' }), createExecuteReadonlyDelegatedToolTool({ runId: 'run' })];
  const { client } = await bootWireServer({ tools, resultPaging: true });
  const direct = await client.callTool({ name: write.name });
  const delegated = await client.callTool({ name: 'execute_delegated_tool', arguments: { toolId: write.name } });
  for (const result of [direct, delegated]) {
    expect(result).toMatchObject({ isError: true, structuredContent: { code: 'TOOL_RESULT_LIMIT_EXCEEDED' } });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(12_000);
    expect(resultText(result)).toContain('Do not repeat a write.');
    expect(resultText(result)).not.toContain('resultId');
  }
  const readonly = await client.callTool({ name: 'execute_readonly_delegated_tool', arguments: { toolId: write.name } });
  expect(readonly.isError).toBe(true);
  expect(resultText(readonly)).toContain('Tool "write_record" is not declared read-only');
  expect(handler).toHaveBeenCalledTimes(2);
});


describe('MCP Apps resource discovery', () => {
  const uri = 'ui://fixture/view';
  const mimeType = 'text/html;profile=mcp-app';
  const text = '<p>Tool view</p>';
  const extension = { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } };
  const tools = [echoTool({ uiResourceUri: uri })];
  const resources = [{ uri, name: 'Tool view', mimeType, read: () => ({ text }) }];

  it.each([true, false])('only links the resource for a client with HTML support (%s)', async supportsHtml => {
    const capabilities = supportsHtml ? { extensions: extension } : {};
    const { client, runPromise } = await bootWireServer({ tools, resources }, { capabilities });
    expect(client.getServerCapabilities()?.extensions).toEqual(extension);
    expect((await client.listTools()).tools[0]?._meta).toEqual(supportsHtml ? { ui: { resourceUri: uri } } : undefined);
    expect(await client.callTool({ name: 'echo', arguments: { value: 'hello' } })).toEqual({
      content: [{ type: 'text', text: '{"value":"hello"}' }],
    });
    expect(await client.readResource({ uri })).toEqual({ contents: [{ uri, mimeType, text }] });
    await closeDown(runPromise);
  });

  it.each([{ entries: [] }, { entries: [{ ...resources[0]!, mimeType: 'text/plain' }] }])('refuses invalid resource registrations', ({ entries }) => {
    expect(() => createMcpToolServer({
      name: 'fixture', version: '1.0.0', tools, resolveBaseUrl: () => 'http://d.example',
    }, { resources: entries })).toThrow('needs a registered MCP Apps HTML resource');
  });
});
