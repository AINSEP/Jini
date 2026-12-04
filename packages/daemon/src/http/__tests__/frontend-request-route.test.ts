import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import type { ToolExecutor } from "../../tool-executor-types.js";
import { describeRoutes } from '../route-table.js';
import type { FrontendControl } from '../frontend-control.js';
import { frontendRequestRoutes } from '../frontend-request-route.js';
import { createRouteTestErrors, fakeDaemonRouteHost } from './fakes/route-host.js';
import { readFrames } from './fakes/sse-reader.js';
import { createFrontendSessionRegistry } from '../../frontend-session-registry.js';

const owner = { workspaceId: 'workspace', principalId: 'human', tabId: 'tab' };
const ENVELOPE = { capabilityId: 'page.click', input: { handle: 'delete' }, bindToken: 'token' };

function fixture({ withReporter = false } = {}) {
  const release = vi.fn();
  const bindRequest = vi.fn<FrontendControl['bindRequest']>(() => release);
  const execute = vi.fn<ToolExecutor['execute']>(async () => ({ status: 'completed', executionId: 'e', output: { clicked: true } }));
  const resolveOwner = vi.fn(async (_input: unknown) => owner as typeof owner | null);
  const reporter = createRouteTestErrors();
  const fallback = fakeDaemonRouteHost();
  const host = withReporter ? { ...fallback, reportInternalError: reporter.reportInternalError } : fallback;
  const routes = frontendRequestRoutes({ path: '/page-requests', control: { bindRequest } as never,
    executor: { execute } as never, resolveOwner, capabilityIds: ['page.click'], host }, { newRequestId: () => 'request-1' });
  const { server, fetch } = createInMemoryServer();
  for (const route of routes) server.route(route);
  const post = (body: unknown, { signal, headers = {}, locals }: { signal?: AbortSignal; headers?: Record<string, string>; locals?: Record<string, unknown> } = {}) => fetch(
    new Request('http://local/page-requests', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }), locals ? { locals } : {});
  return { routes, host, reporter, post, execute, release, bindRequest, resolveOwner };
}

const lines = async (response: Response): Promise<unknown[]> => (await readFrames({ response }, { separator: '\n' }).rest()).map(frame => JSON.parse(frame));

it.each(['wrong tab', 'expired request'])('streams the same public binding refusal for %s', async reason => {
  const f = fixture({ withReporter: true });
  const registry = createFrontendSessionRegistry({}, { newBindToken: () => 'bound-token' });
  const boundOwner = reason === 'wrong tab' ? { ...owner, tabId: 'other' } : owner;
  const session = registry.attach({
    descriptor: { sessionId: 'session', owner: boundOwner, capabilities: ['page.click'] }, deliver: vi.fn(),
  });
  if (reason === 'expired request') session.detach({});
  f.bindRequest.mockImplementation(request => registry.bindRunByToken(request));

  const response = await f.post({ ...ENVELOPE, bindToken: session.bindToken });
  expect(response.status).toBe(200);
  expect(await lines(response)).toEqual([{ type: 'throw', error: {
    name: 'ToolInputError', message: 'Reopen the assistant in this tab to request the page action again.',
  } }]);
  expect(f.bindRequest).toHaveBeenCalledOnce();
  expect(f.reporter.reports).toEqual([]);
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.release).not.toHaveBeenCalled();
});

describe('authenticated runless frontend request', () => {
  it('is one POST route behind the owner gate', () => {
    expect(describeRoutes({ routes: fixture().routes })).toEqual([{ method: 'POST', path: '/page-requests', gates: ['frontend-session-owner'] }]);
  });

  it('derives its principal and run, binds once, and releases after execution', async () => {
    const f = fixture();
    const response = await f.post(ENVELOPE);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/x-ndjson');
    expect(await lines(response)).toEqual([{ type: 'result', result: { status: 'completed', executionId: 'e', output: { clicked: true } } }]);
    expect(f.bindRequest).toHaveBeenCalledWith(expect.objectContaining({ runId: 'request-1', owner, bindToken: 'token' }));
    expect(f.execute).toHaveBeenCalledWith({ principal: { id: 'human' }, run: { id: 'request-1' }, toolId: 'page.click', input: { handle: 'delete' } }, expect.objectContaining({ signal: expect.any(AbortSignal), emitSurface: expect.any(Function) }));
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('gives the owner hook the request headers and the host locals, not the socket peer', async () => {
    const f = fixture();
    await lines(await f.post(ENVELOPE, { headers: { 'x-frontend-tab-id': 'tab-9' }, locals: { k: 1 } }));
    const input = f.resolveOwner.mock.calls[0]![0] as { request: Request; locals: unknown };
    expect(Object.keys(input).sort()).toEqual(['locals', 'request']);
    expect(input.locals).toEqual({ k: 1 });
    expect(input.request.headers.get('x-frontend-tab-id')).toBe('tab-9');
  });

  it.each([
    { capabilityId: 'unrelated.delete', input: {}, bindToken: 'token' },
    { capabilityId: 'page.click', input: [], bindToken: 'token' },
    { capabilityId: 'page.click', input: {}, bindToken: '' },
    { capabilityId: 'page.click', input: {}, bindToken: 'token', principal: { id: 'other' } },
    { capabilityId: 'page.click', input: {}, bindToken: 'token', run: { id: 'borrowed' } },
  ])('refuses untrusted envelope %j before the owner is asked, binding or execution', async body => {
    const f = fixture();
    const response = await f.post(body);
    expect(response.status).toBe(400);
    expect(await response.text()).toBe('{"error":"Expected an allowed capabilityId, object input and frontend bindToken."}');
    expect(f.resolveOwner).not.toHaveBeenCalled();
    expect(f.bindRequest).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled();
  });

  it('refuses a missing authenticated owner before binding, with the plain-string 403', async () => {
    const f = fixture(); f.resolveOwner.mockResolvedValue(null);
    const response = await f.post(ENVELOPE);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('{"error":"This page request has no authenticated browser owner."}');
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.host.reports).toEqual([]);
  });

  it('refuses an owner lookup failure with the same 403 bytes as before, and hands the error to the host sink', async () => {
    const f = fixture(); const failure = new Error('session unavailable'); f.resolveOwner.mockRejectedValue(failure);
    const response = await f.post(ENVELOPE);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe('{"error":"The browser session could not be verified for this page action."}');
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.host.reports).toHaveLength(1);
    expect(f.host.reports[0]).toMatchObject({ logSource: 'frontend-request:owner', report: { source: 'frontend-request-owner', error: failure } });
  });

  it('never binds or executes a request that was already gone when the stream opened', async () => {
    const f = fixture();
    const gone = new AbortController(); gone.abort();
    await f.post(ENVELOPE, { signal: gone.signal }).catch(() => undefined);
    expect(f.bindRequest).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled();
  });

  it('records a rejected frontend binding before any effect and sends safe terminal copy', async () => {
    const f = fixture({ withReporter: true }); f.bindRequest.mockImplementation(() => { throw new Error('private owner details'); });
    const response = await f.post(ENVELOPE);
    const errorId = 'ERR-AAAA-BBBB-CCCC-0001';
    expect(await lines(response)).toEqual([{ type: 'throw', error: { name: 'ToolExecutionFailure', code: 'INTERNAL_ERROR', errorId,
      message: `The tool could not finish. Share the error reference with support. (error ${errorId})`,
    } }]);
    expect(f.reporter.reports.map(report => report.context.incidentId)).toEqual([errorId]);
    expect(f.execute).not.toHaveBeenCalled();
  });

  it('keeps the completed action when releasing its frontend binding fails', async () => {
    const f = fixture({ withReporter: true });
    f.release.mockImplementation(() => { throw new Error('private binding state'); });
    const response = await f.post(ENVELOPE);
    expect(await lines(response)).toEqual([{ type: 'result', result: { status: 'completed', executionId: 'e', output: { clicked: true } } }]);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.reporter.entries.map(entry => [entry.meta?.errorId, entry.meta?.step]))
      .toEqual([['ERR-AAAA-BBBB-CCCC-0001', 'Release frontend request binding']]);
  });

  it('streams the card before completion and cancels/releases a disconnected request', async () => {
    const f = fixture(); let finish!: () => void;
    f.execute.mockImplementation(async (_call, options) => {
      await options!.emitSurface!({ channel: 'mcp-ui', payload: { resource: { uri: 'ui://confirm/1' } } });
      await new Promise<void>(resolve => { finish = resolve; options!.signal!.addEventListener('abort', () => resolve(), { once: true }); });
      return { status: 'cancelled', executionId: 'e' } as never;
    });
    const gone = new AbortController();
    const response = await f.post(ENVELOPE, { signal: gone.signal });
    const frames = readFrames({ response }, { separator: '\n' });
    expect(JSON.parse((await frames.next())[0]!)).toMatchObject({ type: 'surface' });
    gone.abort();
    await vi.waitFor(() => expect(f.release).toHaveBeenCalledOnce());
    expect(f.execute.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    finish();
  });

  it('writes a keepalive line every 15 seconds while the capability runs', async () => {
    const f = fixture(); let finish!: () => void;
    f.execute.mockImplementation(async () => { await new Promise<void>(resolve => { finish = resolve; }); return { status: 'completed', executionId: 'e' } as never; });
    const response = await f.post(ENVELOPE);
    const frames = readFrames({ response }, { separator: '\n' });
    f.host.scheduler.advance(15_000);
    expect(await frames.next()).toEqual(['{"type":"keepalive"}']);
    finish();
    expect(JSON.parse((await frames.rest())[0]!)).toMatchObject({ type: 'result' });
    expect(f.host.scheduler.pending).toBe(0);
  });
});

it('refuses a JSON array envelope without resolving or binding a frontend owner', async () => {
  const f = fixture();
  const response = await f.post([ENVELOPE]);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Expected an allowed capabilityId, object input and frontend bindToken.' });
  expect(f.resolveOwner).not.toHaveBeenCalled();
  expect(f.bindRequest).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
});

it('refuses an unparseable JSON body with the envelope 400, before the owner is asked', async () => {
  const f = fixture();
  const [route] = f.routes;
  if (!route) throw new Error('frontend request route must be mounted');
  const response = await route.handler({ request: new Request('http://local/page-requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' }), params: {} });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Expected an allowed capabilityId, object input and frontend bindToken.' });
  expect(f.resolveOwner).not.toHaveBeenCalled();
  expect(f.bindRequest).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
});
