import { createDaemonRunServices } from '../../run-services.js';
/**
 * Contract tests for the remote tool RPC: `toolExecutionRoutes` (server end, mounted through the Node bridge
 * as a host mounts it) and `createRemoteToolExecutor` (client end), in-process on an ephemeral 127.0.0.1 port.
 */
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import express, { type Request, type RequestHandler, type Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createToolRegistry, ToolInputError, type Principal, type SurfaceEmission, type ToolRegistration } from '@jini-ai/core';
import { createToolExecutor } from '../../tool-executor.js';
import { type ToolExecutor } from '../../tool-executor-types.js';
import { createRemoteToolExecutor, ToolRpcError } from '../../remote-tool-executor.js';
import { toolExecutionRoutes, type AuthorizeToolRun, type ToolExecutionRoutesOptional, type ToolExecutionRoutesRequired } from '../tool-execution-routes.js';
import { jsonResponse } from '@jini-ai/core/contracts/server';
import { createNodeDispatcher } from '@jini-ai/http-kit/node-bridge';
import type { ReportRouteInternalError } from '@jini-ai/core/contracts/server';
import { createRouteTestErrors, fakeDaemonRouteHost, injectedRecordingReporter } from './fakes/route-host.js';
import { createDelegatedToolBridge } from '../../delegated-tool-bridge.js';
import { createDelegatedOperationHandler } from '../../delegated-operation.js';
import { createInMemoryEventLog } from '../../event-log.js';
import { createRunLifecycle } from '../../run-lifecycle.js';
import { hasUnknownToolCall } from '@jini-ai/chat/server/durable-runs';
import { translateRunAgentPayload, type RunAgentPayload } from '@jini-ai/chat/core/run-events';
import { LOOPBACK_TLS_CERT, LOOPBACK_TLS_KEY } from './fixtures/loopback-tls.js';
import { recordedToolIncident, stampToolIncident } from '../../core/tool-incident.js';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';

const TOKEN = 'tool-exec-secret';
const env = { JINI_TOOL_EXEC_TOKEN: TOKEN };
const principal: Principal = { id: 'user-1', roles: ['admin'] };
const run = { id: 'run-1' };
const servers: http.Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => {
    server.closeAllConnections?.();
    server.close(() => done());
  })));
});

async function listen(handler: http.RequestListener | net.Server): Promise<string> {
  const server = handler instanceof net.Server ? handler : http.createServer(handler);
  servers.push(server as http.Server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const scheme = server instanceof tls.Server ? 'https' : 'http';
  return `${scheme}://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function executorWith(...registrations: ToolRegistration[]): ToolExecutor {
  const registry = createToolRegistry({});
  for (const registration of registrations) registry.register(registration);
  return createToolExecutor({ registry });
}

function tool(id: string, handler: ToolRegistration['handler']): ToolRegistration {
  return { descriptor: { id }, policy: { authorize: () => 'allow' }, handler };
}

interface Served {
  readonly baseUrl: string;
  readonly seen: Array<{ req: Request; res: Response; closeListeners: number }>;
}

/**
 * The route list mounted the way a host mounts it: one layer through the Node bridge with NO body parser above
 * it (the route reads its own body), ahead of an app-level 128 kb parser. `before` runs first on every request
 * (peer overrides, request capture).
 */
async function serve(
  required: Partial<Omit<ToolExecutionRoutesRequired, 'host'>> & Pick<ToolExecutionRoutesRequired, 'executor'>,
  optional: ToolExecutionRoutesOptional & { before?: RequestHandler; tls?: boolean; env?: Record<string, string | undefined>; reportInternalError?: ReportRouteInternalError } = {},
): Promise<Served> {
  const seen: Served['seen'] = [];
  const app = express();
  app.use((req, res, next) => { seen.push({ req, res, closeListeners: res.listenerCount('close') }); next(); });
  if (optional.before) app.use(optional.before);
  const { before: _before, tls: _tls, env: hostEnv = env, reportInternalError, ...routeOptions } = optional;
  let host = fakeDaemonRouteHost();
  if (reportInternalError) host = { ...host, reportInternalError };
  else {
    const fixture = createRouteTestErrors();
    host = { ...host, context: { ...host.context, errors: fixture.errors }, reportInternalError: fixture.reportInternalError };
  }
  const dispatcher = createNodeDispatcher({}, { expressCompatible: true });
  for (const route of toolExecutionRoutes({ listToolsFor: () => [], env: hostEnv, host, ...required }, routeOptions)) dispatcher.server.route(route);
  app.use((req, res, next) => { void dispatcher.handle({ incoming: req, out: res }, { next, locals: res.locals }); });
  app.use(express.json({ limit: '128kb' }));
  return { baseUrl: await listen(optional.tls ? https.createServer({ cert: LOOPBACK_TLS_CERT, key: LOOPBACK_TLS_KEY }, app) : app), seen };
}

function client(baseUrl: string, optional: Parameters<typeof createRemoteToolExecutor>[1] = {}): ToolExecutor {
  return createRemoteToolExecutor({ baseUrl, token: TOKEN }, optional);
}

it('keeps approval copy separate from tool arguments across the executor RPC', async () => {
  const handler = vi.fn<ToolRegistration['handler']>(async ({ input }) => input);
  const executor = executorWith(tool('transfer', handler));
  const { baseUrl } = await serve({ executor });
  const input = { recipient: 'account', amount: 23 };
  const assistantApproval = { title: 'Refund', explanation: 'Requested in the conversation' };
  await expect(client(baseUrl).execute({ principal, run, toolId: 'transfer', input, assistantApproval }))
    .resolves.toMatchObject({ status: 'completed', output: input });
  expect(handler.mock.calls[0]?.[0]).toMatchObject({ input, assistantApproval });
});

it('keeps the host operation ID across the existing tool RPC without weakening its principal binding', async () => {
  const handler = createDelegatedOperationHandler({
    toolId: 'publish',
    dispatch: ({ principal }) => ({ status: 'completed', output: principal.id }),
  });
  const { baseUrl } = await serve({ executor: executorWith(tool('publish', handler)) }, {
    authorizeRun: async () => ({ allowed: true, principal: { id: 'scoped-owner' } }),
  });
  await expect(client(baseUrl).execute({ principal, run, toolId: 'publish', input: {}, operationId: 'stable-op' }))
    .resolves.toMatchObject({ status: 'completed', output: { status: 'completed', operationId: 'stable-op', output: 'scoped-owner' } });
});

async function rpcCode(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(ToolRpcError);
  expect((error as ToolRpcError).name).toBe('ToolRpcError');
  return (error as ToolRpcError).code;
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const tick = (ms = 20) => new Promise((done) => setTimeout(done, ms));

describe('remote tool RPC — results', () => {
  it('refuses execution and discovery before dispatch when the host rejects the run', async () => {
    const execute = vi.fn(async () => 'must not run');
    const listToolsFor = vi.fn(() => []);
    const admitted: string[] = [];
    const { baseUrl } = await serve({ executor: executorWith(tool('probe', execute)), listToolsFor }, {
      authorizeRun: async (request) => {
        admitted.push(request.kind === 'execute' ? String((request.body as { run: { id: unknown } }).run.id) : String(request.query.runId));
        return { allowed: false, response: jsonResponse({ status: 403, body: { error: { code: 'FORBIDDEN', message: 'run refused' } } }) };
      },
    });
    const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    const execution = await fetch(`${baseUrl}/internal/tool-executions`, { method: 'POST', headers,
      body: JSON.stringify({ executionId: 'request', principal, run, toolId: 'probe', input: {} }) });
    const catalog = await fetch(`${baseUrl}/internal/tool-catalog?runId=run-1&principalId=user-1`, { headers });
    expect([execution.status, catalog.status]).toEqual([403, 403]);
    expect(admitted).toEqual(['run-1', 'run-1']);
    expect(execute).not.toHaveBeenCalled();
    expect(listToolsFor).not.toHaveBeenCalled();
    await fetch(`${baseUrl}/internal/tool-catalog?runId=run-1&principalId=user-1`);
    expect(admitted).toHaveLength(2);
  });

  it('returns the same result an in-process executor returns', async () => {
    const executor = executorWith(tool('echo', async ({ input }) => ({ echoed: input })));
    const { baseUrl } = await serve({ executor });
    const local = await executor.execute({ principal, run, toolId: 'echo', input: { a: 1 } });
    const remote = await client(baseUrl).execute({ principal, run, toolId: 'echo', input: { a: 1 } });
    const { executionId: _l, ...localRest } = local;
    const { executionId: _r, ...remoteRest } = remote;
    expect(remoteRest).toEqual(localRest);
    expect(remoteRest).toMatchObject({ status: 'completed', output: { echoed: { a: 1 } } });
  });

  it('passes the serialized principal through whole to the far executor', async () => {
    const seen: Principal[] = [];
    const executor = executorWith(tool('who', async (ctx) => { seen.push(ctx.principal); return 'ok'; }));
    const { baseUrl } = await serve({ executor });
    const restricted = { id: 'user-2', toolAccess: 'read-only' } as Principal;
    await client(baseUrl).execute({ principal: restricted, run, toolId: 'who', input: {} });
    expect(seen).toEqual([restricted]);
  });

  it('rehydrates a far ToolInputError with the same class, name and message', async () => {
    const executor = executorWith(tool('content_read.page', async () => 'unused'));
    const { baseUrl } = await serve({ executor });
    const rejection = (promise: Promise<unknown>) => promise.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as Error);
    const local = await rejection(executor.execute({ principal, run, toolId: 'content_read', input: {} }));
    const remote = await rejection(client(baseUrl).execute({ principal, run, toolId: 'content_read', input: {} }));
    expect(remote).toBeInstanceOf(ToolInputError);
    expect([remote.name, remote.message]).toEqual([local.name, local.message]);
  });

  it.each(['executor', 'context'])('replaces a private %s throw with one wire incident', async (source) => {
    const fixture = createRouteTestErrors();
    const fault = Object.assign(new RangeError(`private ${source} label`), { code: 'E_PRIVATE' });
    const executor = { ...executorWith(), execute: vi.fn(async () => { throw fault; }) };
    const { baseUrl } = await serve({ executor }, {
      reportInternalError: fixture.reportInternalError,
      ...(source === 'context' ? { runWithContext: async () => { throw fault; } } : {}),
    });
    const errorId = 'ERR-AAAA-BBBB-CCCC-0001';
    await expect(client(baseUrl).execute({ principal, run, toolId: 'x', input: {} })).rejects.toMatchObject({
      name: 'ToolExecutionFailure', code: 'INTERNAL_ERROR', errorId,
      message: `The tool could not finish. Share the error reference with support. (error ${errorId})`,
    });
    expect(executor.execute).toHaveBeenCalledTimes(source === 'executor' ? 1 : 0);
    expect(fixture.reports.map(report => report.context.incidentId)).toEqual([errorId]);
  });

  it('projects an already recorded executor result without a second wire incident', async () => {
    const fixture = createRouteTestErrors();
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const { registry, toolExecutor } = createDaemonRunServices({ lifecycle }, { toolFailureReporter: fixture.reporter });
    registry.register(tool('broken', async () => { throw new Error('private tool state'); }));
    const { baseUrl } = await serve({ executor: toolExecutor }, { reportInternalError: fixture.reportInternalError });
    const response = await fetch(`${baseUrl}/internal/tool-executions`, { method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ executionId: 'client', principal, run, toolId: 'broken', input: {} }),
    });
    const errorId = 'ERR-AAAA-BBBB-CCCC-0001';
    const frames = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    expect(frames).toEqual([{ type: 'result', result: {
      executionId: frames[0]?.result.executionId, status: 'failed', errorKind: 'internal', errorId,
      error: `The tool could not finish. Share the error reference with support. (error ${errorId})`,
    } }]);
    expect(fixture.reports.map(report => report.context.incidentId)).toEqual([errorId]);
  });

  it.each(['denied', 'confirmation-denied'] as const)('projects a %s result as a refusal without private executor fields', async (status) => {
    const fixture = createRouteTestErrors();
    const executor: ToolExecutor = { ...executorWith(), execute: async () => ({
      executionId: 'refusal', status, error: 'private approval details', output: { account: 'private account' },
    }) };
    const { baseUrl } = await serve({ executor }, { reportInternalError: fixture.reportInternalError });
    await expect(client(baseUrl).execute({ principal, run, toolId: 'x', input: {} })).resolves.toEqual({ executionId: 'refusal', status });
    expect(fixture.reports).toEqual([]);
  });

  it('does not trust a remote failure reference that signals reporting was unavailable', async () => {
    const executor: ToolExecutor = { ...executorWith(), execute: async () => { throw new Error('private dispatch state'); } };
    const { baseUrl } = await serve({ executor }, { reportInternalError: () => { throw new Error('reporter unavailable'); } });
    const execution = client(baseUrl).execute({ principal, run, toolId: 'x', input: {} });
    await expect(execution).rejects.toMatchObject({
      name: 'ToolExecutionFailure', code: 'INTERNAL_ERROR',
      message: `The tool could not finish. Share the error reference with support. (error ${UNAVAILABLE_ERROR_ID})`,
    });
    await expect(execution).rejects.not.toHaveProperty('errorId');
  });

  it('records a bare internal result even when it prints a plausible incident reference', async () => {
    const fixture = createRouteTestErrors();
    const executor: ToolExecutor = { ...executorWith(), execute: async () => ({
      executionId: 'failed', status: 'failed', errorKind: 'internal',
      errorId: 'ERR-FFFF-FFFF-FFFF-FFFF', error: 'private executor state', output: 'private output',
    }) };
    const { baseUrl } = await serve({ executor }, { reportInternalError: fixture.reportInternalError });
    const errorId = 'ERR-AAAA-BBBB-CCCC-0001';
    const result = await client(baseUrl).execute({ principal, run, toolId: 'x', input: {} });
    expect(result).toEqual({ executionId: 'failed', status: 'failed', errorKind: 'internal', errorId,
      error: `The tool could not finish. Share the error reference with support. (error ${errorId})`,
    });
    expect(fixture.reports.map(report => report.context.incidentId)).toEqual([errorId]);
  });

  it('does not treat an untyped result from a legacy peer as an incident receipt', async () => {
    const result = { executionId: 'legacy', status: 'failed', errorId: 'ERR-FFFF-FFFF-FFFF-FFFF' };
    const baseUrl = await listen((_request, response) => response.end(`${JSON.stringify({ type: 'result', result })}\n`));
    const received = await client(baseUrl).execute({ principal, run, toolId: 'x', input: {} });
    expect(received).toEqual(result);
    expect(recordedToolIncident({ result: received })).toBeUndefined();
  });

  it('carries the approval timeout across the site RPC without forwarding private error text', async () => {
    const executor: ToolExecutor = { ...executorWith(), execute: async () => ({
      executionId: 'expired', status: 'timed-out', approvalTimedOut: true, error: 'private detail',
    }) };
    const { baseUrl } = await serve({ executor });
    const result = await client(baseUrl).execute({ principal, run, toolId: 'x', input: {} });
    expect(result).toEqual({ executionId: 'expired', status: 'timed-out', approvalTimedOut: true });
  });

  it('keeps a recorded cancellation reference when it comes from the execution peer', async () => {
    const fixture = createRouteTestErrors();
    const executor: ToolExecutor = { ...executorWith(), execute: async () => {
      const { errorId } = fixture.reporter.record({ error: new Error('interrupted remote tool'), step: 'Run tool', operation: 'tool.call' });
      return stampToolIncident({ result: { executionId: 'interrupted', status: 'cancelled' }, errorId });
    } };
    const { baseUrl } = await serve({ executor }, { reportInternalError: fixture.reportInternalError });
    const errorId = 'ERR-AAAA-BBBB-CCCC-0001';
    const result = await client(baseUrl).execute({ principal, run, toolId: 'x', input: {} });
    expect(result).toEqual({ executionId: 'interrupted', status: 'cancelled', errorId });
    expect(recordedToolIncident({ result })).toBe(errorId);
    expect(fixture.reports.map(report => report.context.incidentId)).toEqual([errorId]);
  });

  it('delivers every surface, in order, before the result settles', async () => {
    const executor = executorWith(tool('ask', async (_ctx, options) => {
      for (const n of [1, 2, 3]) await options?.emitSurface?.({ channel: 'a2ui', payload: { n } });
      return 'answered';
    }));
    const { baseUrl } = await serve({ executor });
    const order: string[] = [];
    const emitSurface = async (emission: SurfaceEmission) => { await tick(5); order.push(`surface:${String(emission.payload.n)}`); };
    const result = await client(baseUrl).execute({ principal, run, toolId: 'ask', input: {} }, { emitSurface });
    order.push(`result:${String(result.output)}`);
    expect(order).toEqual(['surface:1', 'surface:2', 'surface:3', 'result:answered']);
  });

  it('hands the wire context to runWithContext around the executor call', async () => {
    const contexts: unknown[] = [];
    const executor = executorWith(tool('echo', async () => 'ok'));
    const runWithContext = async <T>({ context, fn }: { context: unknown; fn: () => Promise<T> }) => { contexts.push(context); return fn(); };
    const { baseUrl } = await serve({ executor }, { runWithContext });
    const contextFor = vi.fn(() => ({ attachmentRefs: ['attachment:1'], localToolIds: ['page.read'] }));
    await client(baseUrl, { contextFor }).execute({ principal, run, toolId: 'echo', input: {} });
    expect(contextFor).toHaveBeenCalledWith({ principal, run, toolId: 'echo' });
    expect(contexts).toEqual([{ attachmentRefs: ['attachment:1'], localToolIds: ['page.read'] }]);
  });
});

describe('remote tool RPC — cancellation', () => {
  it('a normally completed request body does not abort the handler, and the response keeps no listener of the route\'s', async () => {
    let abortedDuringHandler: boolean | undefined;
    const executor = executorWith(tool('slow', async ({ signal }) => { await tick(50); abortedDuringHandler = signal.aborted; return 'done'; }));
    const { baseUrl, seen } = await serve({ executor });
    await expect(client(baseUrl).execute({ principal, run, toolId: 'slow', input: {} })).resolves.toMatchObject({ status: 'completed', output: 'done' });
    expect(abortedDuringHandler).toBe(false);
    expect(seen[0]!.res.listenerCount('close')).toBe(seen[0]!.closeListeners);
  });

  it('a client abort mid-handler aborts the far signal and settles locally as cancelled', async () => {
    const started = deferred();
    const farAborted = deferred<boolean>();
    const executor = executorWith(tool('park', ({ signal }) => new Promise((done) => {
      started.resolve();
      signal.addEventListener('abort', () => { farAborted.resolve(signal.aborted); done('late'); }, { once: true });
    })));
    const { baseUrl, seen } = await serve({ executor });
    const controller = new AbortController();
    const pending = client(baseUrl).execute({ principal, run, toolId: 'park', input: {} }, { signal: controller.signal });
    await started.promise;
    controller.abort();
    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
    await expect(farAborted.promise).resolves.toBe(true);
    await tick();
    expect(seen[0]!.res.listenerCount('close')).toBe(seen[0]!.closeListeners);
  });

  it('cancel(executionId) with the wire id destroys the in-flight call', async () => {
    const started = deferred<string>();
    const executor = executorWith(tool('park', ({ signal }) => new Promise((done) => signal.addEventListener('abort', () => done('x'), { once: true }))));
    const { baseUrl } = await serve({ executor });
    const request = ((url: URL, options: http.RequestOptions) => {
      const req = http.request(url, options);
      const end = req.end.bind(req);
      req.end = ((body: string) => { started.resolve((JSON.parse(body) as { executionId: string }).executionId); return end(body); }) as typeof req.end;
      return req;
    }) as unknown as typeof http.request;
    const remote = client(baseUrl, { request });
    const pending = remote.execute({ principal, run, toolId: 'park', input: {} });
    remote.cancel({ executionId: await started.promise });
    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('a client gone mid-body never calls the executor', async () => {
    const execute = vi.fn();
    const { baseUrl } = await serve({ executor: { ...executorWith(), execute } });
    const { port } = new URL(baseUrl);
    await new Promise<void>((done) => {
      const socket = net.connect(Number(port), '127.0.0.1', () => {
        socket.write(`POST /internal/tool-executions HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"executionId":"e1",`);
        setTimeout(() => { socket.destroy(); done(); }, 30);
      });
    });
    await tick(100);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('remote tool RPC — at-most-once', () => {
  it('a handler that commits and then loses its socket gives TOOL_OUTCOME_UNKNOWN after exactly one request', async () => {
    let commits = 0;
    let served: Served | undefined;
    const executor = executorWith(tool('commit', async () => {
      commits += 1;
      served!.seen.at(-1)!.req.socket.destroy();
      return 'committed';
    }));
    served = await serve({ executor });
    expect(await rpcCode(client(served.baseUrl).execute({ principal, run, toolId: 'commit', input: {} }))).toBe('TOOL_OUTCOME_UNKNOWN');
    expect(commits).toBe(1);
    expect(served.seen).toHaveLength(1);
  });

  it('a reset after the request was written, before any header, is still TOOL_OUTCOME_UNKNOWN', async () => {
    const baseUrl = await listen(net.createServer((socket) => socket.once('data', () => socket.destroy())));
    expect(await rpcCode(client(baseUrl).execute({ principal, run, toolId: 'x', input: {} }))).toBe('TOOL_OUTCOME_UNKNOWN');
  });

  it('a stream that ends without a terminal line, or carries a malformed line, is TOOL_OUTCOME_UNKNOWN', async () => {
    const truncated = await listen((_req, res) => { res.writeHead(200, { 'content-type': 'application/x-ndjson' }); res.end('{"type":"surface","emission":{"channel":"a","payload":{}}}\n'); });
    expect(await rpcCode(client(truncated).execute({ principal, run, toolId: 'x', input: {} }))).toBe('TOOL_OUTCOME_UNKNOWN');
    const malformed = await listen((_req, res) => { res.writeHead(200); res.end('not json\n'); });
    expect(await rpcCode(client(malformed).execute({ principal, run, toolId: 'x', input: {} }))).toBe('TOOL_OUTCOME_UNKNOWN');
  });

  it.each([
    ['an empty result', '{"type":"result","result":{}}'],
    ['a result without an executionId', '{"type":"result","result":{"status":"completed"}}'],
    ['a result with an unknown status', '{"type":"result","result":{"executionId":"e","status":"exploded"}}'],
    ['a throw without a message', '{"type":"throw","error":{"name":"Error"}}'],
  ])('a terminal line carrying %s is TOOL_OUTCOME_UNKNOWN, never a settled call', async (_label, line) => {
    const baseUrl = await listen((_req, res) => { res.writeHead(200); res.end(`${line}\n`); });
    expect(await rpcCode(client(baseUrl).execute({ principal, run, toolId: 'x', input: {} }))).toBe('TOOL_OUTCOME_UNKNOWN');
  });

  it('a malformed terminal result reaches the bridge as an unknown outcome, so the durable-run guard refuses a blind repeat', async () => {
    const baseUrl = await listen((_req, res) => { res.writeHead(200); res.end('{"type":"result","result":{}}\n'); });
    const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
    const bridge = createDelegatedToolBridge({ lifecycle, toolExecutor: client(baseUrl) });
    const { run: started } = await lifecycle.start({ contextRef: 'delegated-tools' });
    const input = { path: '/a', body: 'x' };
    await expect(bridge.execute({ runId: started.id, toolUseId: 'call-1', toolId: 'write', principal, input })).rejects.toMatchObject({ code: 'TOOL_OUTCOME_UNKNOWN' });
    const events = await agentEvents(lifecycle, started.id);
    expect(events).toContainEqual(expect.objectContaining({ kind: 'tool_result', toolUseId: 'call-1', outcome: 'unknown' }));
    expect(hasUnknownToolCall({ events, toolId: 'write', input })).toBe(true);
  });

  it('a socket that never connected gives TOOL_NOT_DISPATCHED', async () => {
    const closed = await listen(() => undefined);
    const server = servers.pop()!;
    await new Promise<void>((done) => server.close(() => done()));
    expect(await rpcCode(client(closed).execute({ principal, run, toolId: 'x', input: {} }))).toBe('TOOL_NOT_DISPATCHED');
  });

  it.each([
    ['401 wrong token', { token: 'wrong' }, {}],
    ['503 token unset', {}, { env: {} }],
    ['403 non-loopback socket peer', {}, { before: ((req, _res, next) => { Object.defineProperty(req.socket, 'remoteAddress', { value: '203.0.113.9', configurable: true }); next(); }) as RequestHandler }],
  ] as const)('%s gives TOOL_NOT_DISPATCHED and never calls the executor', async (_label, clientOverride, serverOptional) => {
    const execute = vi.fn();
    const { baseUrl } = await serve({ executor: { ...executorWith(), execute } }, serverOptional as ToolExecutionRoutesOptional);
    const remote = createRemoteToolExecutor({ baseUrl, token: TOKEN, ...clientOverride });
    expect(await rpcCode(remote.execute({ principal, run, toolId: 'x', input: {} }))).toBe('TOOL_NOT_DISPATCHED');
    expect(execute).not.toHaveBeenCalled();
  });

  it('413 for a 17 MiB input gives TOOL_NOT_DISPATCHED and never calls the executor', async () => {
    const execute = vi.fn();
    const { baseUrl } = await serve({ executor: { ...executorWith(), execute } });
    const input = 'x'.repeat(17 * 1024 * 1024);
    expect(await rpcCode(client(baseUrl).execute({ principal, run, toolId: 'x', input }))).toBe('TOOL_NOT_DISPATCHED');
    expect(execute).not.toHaveBeenCalled();
  });
});

/** The run's agent payloads as the chat client reads them back. */
async function agentEvents(lifecycle: ReturnType<typeof createRunLifecycle>, runId: string) {
  const payloads: RunAgentPayload[] = [];
  await lifecycle.stream({ runId, onEvent: (event) => { if (event.kind === 'agent') payloads.push(event.payload as RunAgentPayload); } });
  return payloads.flatMap((payload) => translateRunAgentPayload({ payload }) ?? []);
}

/**
 * A raw request so status codes and headers are observable directly.
 * `holdBody` declares `body`'s length but sends the headers only, for answers the server gives without
 * reading: it closes this `Connection: close` socket right after answering, so a client still uploading
 * can get a reset in place of the answer.
 */
function rawRequest(baseUrl: string, { method, path, token, body, headers = {}, holdBody = false }: { method: string; path: string; token?: string; body?: string; headers?: Record<string, string>; holdBody?: boolean }): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((done, fail) => {
    const req = http.request(new URL(path, baseUrl), {
      method,
      agent: false,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }), ...headers },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { text += chunk; });
      res.on('end', () => {
        done({ status: res.statusCode ?? 0, headers: res.headers, text });
        if (holdBody) req.destroy();
      });
    });
    req.on('error', fail);
    if (holdBody) req.flushHeaders();
    else req.end(body);
  });
}

describe('remote tool RPC — body parser and gate order', () => {
  it('accepts an authenticated 1 MB body on a list mounted before an app-level 128 kb parser', async () => {
    const executor = executorWith(tool('size', async ({ input }) => (input as { blob: string }).blob.length));
    const { baseUrl } = await serve({ executor });
    const blob = 'y'.repeat(1024 * 1024);
    await expect(client(baseUrl).execute({ principal, run, toolId: 'size', input: { blob } })).resolves.toMatchObject({ status: 'completed', output: blob.length });
  });

  it('answers 413 above maxBodyBytes', async () => {
    const { baseUrl } = await serve({ executor: executorWith() });
    const body = JSON.stringify({ executionId: 'e', principal, run, toolId: 'x', input: 'z'.repeat(17 * 1024 * 1024) });
    expect((await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', token: TOKEN, body, holdBody: true })).status).toBe(413);
  });

  it('refuses an unauthenticated body with 401 before it is read: an over-limit body is a 401, not a 413', async () => {
    const executeCalls = vi.fn();
    const { baseUrl } = await serve({ executor: { ...executorWith(), execute: executeCalls } }, { maxBodyBytes: 1024 });
    const body = JSON.stringify({ executionId: 'e', principal, run, toolId: 'x', input: 'z'.repeat(1024 * 1024) });
    // No body byte is sent: the 401 has to arrive without one.
    const response = await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', body, holdBody: true });
    expect(response.status).toBe(401);
    expect(executeCalls).not.toHaveBeenCalled();
    // The same body, authenticated, is read and refused for its size: the 401 above is the gate's, not the limit's.
    // (Its declared length alone is over the limit, so none of it has to be sent.)
    expect((await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', token: TOKEN, body, holdBody: true })).status).toBe(413);
  });

  it('checks loopback on the socket peer and ignores X-Forwarded-For', async () => {
    const { baseUrl } = await serve({ executor: executorWith() }, {
      before: (req, _res, next) => { Object.defineProperty(req.socket, 'remoteAddress', { value: '198.51.100.7', configurable: true }); next(); },
    });
    const body = JSON.stringify({ executionId: 'e', principal, run, toolId: 'x', input: {} });
    const response = await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', token: TOKEN, body, headers: { 'x-forwarded-for': '127.0.0.1' } });
    expect(response.status).toBe(403);
  });

  it('answers 400 for a malformed body without calling the executor', async () => {
    const execute = vi.fn();
    const { baseUrl } = await serve({ executor: { ...executorWith(), execute } });
    expect((await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', token: TOKEN, body: JSON.stringify({ toolId: 'x' }) })).status).toBe(400);
    expect((await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', token: TOKEN, body: '{not json' })).status).toBe(400);
    // A principal is present but the run carries no string id.
    expect((await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', token: TOKEN, body: JSON.stringify({ executionId: 'e', principal, run: { id: 7 }, toolId: 'x', input: {} }) })).status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('reads the caller secret from the host-named tokenEnvVar instead of the default', async () => {
    const { baseUrl } = await serve({ executor: executorWith(tool('x', async () => ({ done: true }))) }, { tokenEnvVar: 'HOST_TOOL_SECRET', env: { HOST_TOOL_SECRET: 'host-secret', JINI_TOOL_EXEC_TOKEN: TOKEN } });
    const body = JSON.stringify({ executionId: 'e', principal, run, toolId: 'x', input: {} });
    expect((await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', token: TOKEN, body })).status).toBe(401);
    expect((await rawRequest(baseUrl, { method: 'POST', path: '/internal/tool-executions', token: 'host-secret', body })).status).toBe(200);
  });
});

describe('remote tool RPC — transport', () => {
  it('uses node:http and never touches fetch', async () => {
    const fetchSpy = vi.fn(() => { throw new Error('fetch must not be used'); });
    vi.stubGlobal('fetch', fetchSpy);
    const { baseUrl } = await serve({ executor: executorWith(tool('echo', async () => 'ok')) });
    const request = vi.fn(http.request);
    await expect(client(baseUrl, { request: request as unknown as typeof http.request }).execute({ principal, run, toolId: 'echo', input: {} })).resolves.toMatchObject({ status: 'completed' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['http', false, http.request],
    ['https', true, ((url: URL, options: https.RequestOptions, callback?: (res: http.IncomingMessage) => void) => https.request(url, { ...options, ca: LOOPBACK_TLS_CERT }, callback)) as unknown as typeof http.request],
  ] as const)('a %s listener serves the call through its request adapter on a socket with no idle timeout', async (_scheme, useTls, adapter) => {
    const { baseUrl } = await serve({ executor: executorWith(tool('echo', async () => 'ok')) }, { tls: useTls });
    const sockets: net.Socket[] = [];
    const request = ((...args: Parameters<typeof http.request>) => adapter(...args).once('socket', (socket) => sockets.push(socket))) as typeof http.request;
    await expect(client(baseUrl, { request }).execute({ principal, run, toolId: 'echo', input: {} })).resolves.toMatchObject({ status: 'completed', output: 'ok' });
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.timeout).toBeUndefined();
  });

  it('defaults to node:https for an https baseUrl, and a refused certificate is TOOL_NOT_DISPATCHED', async () => {
    const execute = vi.fn();
    const { baseUrl } = await serve({ executor: { ...executorWith(), execute } }, { tls: true });
    const error = await client(baseUrl).execute({ principal, run, toolId: 'x', input: {} }).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'ToolRpcError', code: 'TOOL_NOT_DISPATCHED', cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } });
    expect(execute).not.toHaveBeenCalled();
  });

  it('a request adapter that refuses the scheme synchronously is TOOL_NOT_DISPATCHED', async () => {
    const error = await client('https://127.0.0.1:1', { request: http.request }).execute({ principal, run, toolId: 'x', input: {} }).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'ToolRpcError', code: 'TOOL_NOT_DISPATCHED', cause: { code: 'ERR_INVALID_PROTOCOL' } });
  });

  it('getAuditRecord is null and resumeConfirmation throws: the far side owns both', () => {
    const remote = client('http://127.0.0.1:1');
    expect(remote.getAuditRecord({ executionId: 'e' })).toBeNull();
    expect(() => remote.resumeConfirmation({ executionId: 'e', decision: 'confirm' })).toThrow(/confirmed on the executing server/);
    expect(() => remote.cancel({ executionId: 'unknown' })).not.toThrow();
  });
});

describe('remote tool catalog', () => {
  it('calls listToolsFor on every request and sends no ETag', async () => {
    const listToolsFor = vi.fn(async ({ principalId }: { principalId: string }) => [{ id: `tool-for-${principalId}` }]);
    const { baseUrl } = await serve({ executor: executorWith(), listToolsFor });
    const first = await rawRequest(baseUrl, { method: 'GET', path: '/internal/tool-catalog?principalId=p1', token: TOKEN });
    const second = await rawRequest(baseUrl, { method: 'GET', path: '/internal/tool-catalog?principalId=p1', token: TOKEN, headers: { 'if-none-match': 'W/"anything"' } });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(JSON.parse(first.text)).toEqual({ tools: [{ id: 'tool-for-p1' }] });
    expect(listToolsFor).toHaveBeenCalledTimes(2);
    expect(listToolsFor).toHaveBeenCalledWith({ principalId: 'p1' });
    expect(first.headers.etag).toBeUndefined();
    expect(second.headers.etag).toBeUndefined();
  });

  it('is gated by the same token and needs a principalId', async () => {
    const listToolsFor = vi.fn(() => []);
    const { baseUrl } = await serve({ executor: executorWith(), listToolsFor });
    expect((await rawRequest(baseUrl, { method: 'GET', path: '/internal/tool-catalog?principalId=p1' })).status).toBe(401);
    expect((await rawRequest(baseUrl, { method: 'GET', path: '/internal/tool-catalog', token: TOKEN })).status).toBe(400);
    expect(listToolsFor).not.toHaveBeenCalled();
  });

  it('redacts a listToolsFor failure to a generic 500', async () => {
    const { baseUrl } = await serve({ executor: executorWith(), listToolsFor: () => { throw new Error('secret path /x'); } });
    const response = await rawRequest(baseUrl, { method: 'GET', path: '/internal/tool-catalog?principalId=p1', token: TOKEN });
    expect(response.status).toBe(500);
    expect(response.text).not.toContain('secret path');
  });

  it('answers a listToolsFor failure with plain words and a request ID the host sink receives with the cause', async () => {
    const thrown = new Error('boom api_key=SECRETSECRETSECRETSECRET');
    const onInternalError = vi.fn();
    const { baseUrl } = await serve({ executor: executorWith(), listToolsFor: () => { throw thrown; } }, { reportInternalError: injectedRecordingReporter({ record: onInternalError }) });
    const response = await rawRequest(baseUrl, { method: 'GET', path: '/internal/tool-catalog?principalId=p1', token: TOKEN });
    const { error } = JSON.parse(response.text) as { error: { code: string; message: string; requestId?: string } };
    expect(response.status).toBe(500);
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.message).toBe('The tool list could not be loaded. Try again; if it keeps failing, copy the request ID and report this problem.');
    // The injected reporter's own request ID is the one the caller is answered with.
    expect(error.requestId).toBe('req-1');
    expect(response.text).not.toContain('SECRETSECRET');
    expect(onInternalError).toHaveBeenCalledWith({ source: 'tool-catalog', correlationId: error.requestId, error: thrown, logSource: 'tool-catalog' });
  });

  it('records one listToolsFor incident with the fixture reporter and correlated ERR id', async () => {
    const fixture = createRouteTestErrors();
    const { baseUrl } = await serve({ executor: executorWith(), listToolsFor: () => { throw new Error('boom api_key=SECRETSECRETSECRETSECRET'); } }, { reportInternalError: fixture.reportInternalError });
    const response = await rawRequest(baseUrl, { method: 'GET', path: '/internal/tool-catalog?principalId=p1', token: TOKEN });
    const { error } = JSON.parse(response.text) as { error: { requestId: string } };
    expect(fixture.entries).toHaveLength(1);
    expect(fixture.reports).toHaveLength(1);
    expect(error.requestId).toBe('ERR-AAAA-BBBB-CCCC-0001');
    expect(fixture.entries[0]?.meta).toMatchObject({ errorId: error.requestId, label: 'Error' });
    expect(fixture.reports[0]?.context.incidentId).toBe(error.requestId);
    expect(response.text).not.toContain('boom');
    expect(response.text).not.toContain('tool-execution-rpc.test.ts');
    expect(response.text).not.toContain('SECRETSECRET');
    expect(JSON.stringify(fixture.entries)).not.toContain('SECRETSECRET');
  });
});

it('refuses encoded tool execution bodies before dispatch with instructions to send plain JSON', async () => {
  const execute = vi.fn<ToolExecutor['execute']>();
  const { baseUrl } = await serve({ executor: { ...executorWith(), execute } });
  const response = await rawRequest(baseUrl, {
    method: 'POST', path: '/internal/tool-executions', token: TOKEN,
    body: JSON.stringify({ executionId: 'exec', principal, run, toolId: 'read', input: {} }),
    headers: { 'content-encoding': 'br' },
  });
  expect(response.status).toBe(415);
  expect(JSON.parse(response.text)).toEqual({ error: {
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'This address does not accept compressed request bodies. Send the body uncompressed (no Content-Encoding).',
  } });
  expect(execute).not.toHaveBeenCalled();
});
