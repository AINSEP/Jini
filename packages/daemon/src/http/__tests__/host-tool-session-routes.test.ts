import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { describe, expect, it, vi } from 'vitest';
import type { ToolExecutor } from '../../tool-executor-types.js';
import { createHostToolSessions, registerHostToolSessionRoutes } from '../host-tool-session-routes.js';
import { createRouteTestErrors, fakeDaemonRouteHost } from './fakes/route-host.js';

function setup({ withReporter = false } = {}) {
  const endpoint = createInMemoryServer();
  const reporter = createRouteTestErrors();
  const fallback = fakeDaemonRouteHost();
  const host = withReporter ? { ...fallback, reportInternalError: reporter.reportInternalError } : fallback;
  let time = 100;
  let next = 0;
  const release = vi.fn();
  const execute = vi.fn<ToolExecutor['execute']>(async ({ principal, run }) => ({ executionId: 'exec', status: 'completed', output: { principal, run } }));
  const executor: ToolExecutor = { execute, cancel() {}, resumeConfirmation() {}, getAuditRecord: () => null };
  const prepare = vi.fn(async ({ workspaceId, runId }: { workspaceId: string; runId: string }) => {
    if (workspaceId !== 'workspace' || runId !== 'run') throw new ClientFacingError({ apiError: { code: 'FORBIDDEN', message: 'foreign scope' } });
    return { descriptors: [{ id: 'site.write', description: 'Write', inputSchema: { type: 'object' } }], executor, release };
  });
  const sessions = createHostToolSessions({ now: () => time, mintId: () => `grant-${++next}`, prepare, scheduler: host.scheduler }, { ttlMs: 1000 });
  registerHostToolSessionRoutes({ app: endpoint.server, host, sessions, authenticate: async ({ request }) => {
    const id = request.headers.get('x-test-owner-session');
    return id === 'owner' || id === 'other' ? { id } : null;
  } });
  const request = (path: string, method = 'GET', body?: unknown, owner = 'owner') => endpoint.fetch(new Request(`http://host/api/host-tool-sessions${path}`, {
    method, headers: { 'x-test-owner-session': owner, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  const issue = () => request('', 'POST', { workspaceId: 'workspace', runId: 'run', principal: { id: 'forged' } });
  return { endpoint, sessions, request, issue, execute, prepare, release, host, reporter, advance: (ms: number) => { time += ms; host.scheduler.advance(ms); } };
}
const scope = '?workspaceId=workspace&runId=run';
const execution = { workspaceId: 'workspace', runId: 'run', executionId: 'exec', toolId: 'site.write', input: {}, principal: { id: 'forged' } };

describe('authenticated host tool grants', () => {
  it('derives identity from the session and never accepts the body principal', async () => {
    const f = setup();
    expect((await f.issue()).status).toBe(201);
    const catalog = await f.request(`/grant-1/tools${scope}`);
    expect(catalog.headers.get('cache-control')).toBe('no-store');
    expect(await catalog.json()).toEqual({ tools: [{ id: 'site.write', description: 'Write', inputSchema: { type: 'object' } }] });
    expect(f.prepare).toHaveBeenCalledWith(expect.objectContaining({ principal: { id: 'owner' }, workspaceId: 'workspace', runId: 'run' }), expect.any(Object));
    const response = await f.request('/grant-1/executions', 'POST', execution);
    expect(response.status).toBe(200);
    const lines = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    expect(lines.at(-1)).toMatchObject({ type: 'result', result: { output: { principal: { id: 'owner' }, run: { id: 'run' } } } });
    expect(f.execute).toHaveBeenCalledTimes(1);
    await f.sessions.close({});
  });

  it('authenticates before reading a malformed body and rejects forged session identity', async () => {
    const f = setup();
    expect((await f.request('', 'POST', { principal: { id: 'owner' } }, 'forged')).status).toBe(401);
    const malformed = await f.endpoint.fetch(new Request('http://host/api/host-tool-sessions', { method: 'POST', body: '{' }));
    expect(malformed.status).toBe(401);
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
  });

  it('refuses foreign issuance and foreign principal, workspace, or run on every grant operation', async () => {
    const f = setup();
    await f.issue();
    expect((await f.request('', 'POST', { workspaceId: 'foreign', runId: 'run' })).status).toBe(403);
    expect((await f.request('', 'POST', { workspaceId: 'workspace', runId: 'foreign' })).status).toBe(403);
    expect((await f.request(`/grant-1/tools${scope}`, 'GET', undefined, 'other')).status).toBe(403);
    expect((await f.request('/grant-1/tools?workspaceId=foreign&runId=run')).status).toBe(403);
    expect((await f.request('/grant-1/executions', 'POST', { ...execution, runId: 'foreign' })).status).toBe(403);
    expect((await f.request(`/grant-1${scope}`, 'DELETE', undefined, 'other')).status).toBe(403);
    expect(f.execute).not.toHaveBeenCalled();
    await f.sessions.close({});
  });

  it('rejects revoked, expired and restart-lost grants and releases each resource once', async () => {
    const f = setup();
    await f.issue();
    expect((await f.request(`/grant-1${scope}`, 'DELETE')).status).toBe(204);
    expect((await f.request(`/grant-1/tools${scope}`)).status).toBe(403);
    await f.issue();
    f.advance(1000);
    expect((await f.request('/grant-2/executions', 'POST', execution)).status).toBe(403);
    await f.issue();
    await f.sessions.close({});
    expect((await f.request(`/grant-3/tools${scope}`)).status).toBe(403);
    expect(f.release).toHaveBeenCalledTimes(3);
    expect(f.host.scheduler.pending).toBe(0);
  });

  it('forwards confirmation surfaces and denial without retrying execution', async () => {
    const f = setup();
    f.execute.mockImplementationOnce(async (_, options) => {
      await options?.emitSurface?.({ channel: 'mcp-ui', payload: { resource: { uri: 'ui://approval', mimeType: 'text/html', text: 'Approve?' } } });
      return { executionId: 'exec', status: 'confirmation-denied' };
    });
    await f.issue();
    const response = await f.request('/grant-1/executions', 'POST', execution);
    const lines = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    expect(lines.map(line => line.type)).toEqual(['surface', 'result']);
    expect(lines[0].emission.payload.resource.uri).toBe('ui://approval');
    expect(lines[1].result.status).toBe('confirmation-denied');
    expect(f.execute).toHaveBeenCalledTimes(1);
    await f.sessions.close({});
  });

  it('records a grant executor throw once and sends one safe terminal frame', async () => {
    const f = setup({ withReporter: true });
    f.execute.mockRejectedValueOnce(new Error('private grant execution detail'));
    await f.issue();
    const response = await f.request('/grant-1/executions', 'POST', execution);
    const errorId = 'ERR-AAAA-BBBB-CCCC-0001';
    expect(JSON.parse((await response.text()).trim())).toEqual({ type: 'throw', error: { name: 'ToolExecutionFailure', code: 'INTERNAL_ERROR',
      errorId, message: `The tool could not finish. Share the error reference with support. (error ${errorId})`,
    } });
    expect(f.reporter.reports.map(report => report.context.incidentId)).toEqual([errorId]);
    expect(f.execute).toHaveBeenCalledTimes(1);
    await f.sessions.close({});
  });
});

it('cancels an in-flight approval on revocation and never executes an unknown descriptor', async () => {
  const f = setup();
  let signal: AbortSignal | undefined;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.execute.mockImplementationOnce(async (_, options) => {
    signal = options?.signal;
    entered();
    await new Promise<void>(resolve => { signal!.addEventListener('abort', () => resolve(), { once: true }); });
    return { executionId: 'exec', status: 'cancelled' };
  });
  await f.issue();
  const response = await f.request('/grant-1/executions', 'POST', execution);
  await started;
  await f.request(`/grant-1${scope}`, 'DELETE');
  expect(signal?.aborted).toBe(true);
  expect(JSON.parse((await response.text()).trim())).toMatchObject({ type: 'result', result: { status: 'cancelled' } });
  await f.issue();
  const unknown = await f.request('/grant-2/executions', 'POST', { ...execution, toolId: 'invented' });
  expect(JSON.parse((await unknown.text()).trim())).toMatchObject({ type: 'throw' });
  expect(f.execute).toHaveBeenCalledTimes(1);
  await f.sessions.revokeRun({ workspaceId: 'workspace', runId: 'run' });
  expect((await f.request(`/grant-2/tools${scope}`)).status).toBe(403);
  await f.sessions.close({});
});

it('releases a late preparation after shutdown without resurrecting its grant', async () => {
  const f = setup();
  let resume!: () => void;
  let entered!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const original = f.prepare.getMockImplementation()!;
  f.prepare.mockImplementationOnce(async args => { entered(); await pending; return original(args); });
  const issuing = f.issue();
  await started;
  await f.sessions.close({});
  resume();
  expect((await issuing).status).toBe(500);
  expect((await f.request(`/grant-1/tools${scope}`)).status).toBe(403);
  expect(f.release).toHaveBeenCalledTimes(1);
});

it('retains a caller read-only constraint when using a grant captured with broader authority', async () => {
  const f = setup();
  await f.issue();
  const principal = { id: 'owner', toolAccess: 'read-only' as const };
  const session = f.sessions.resolve({ id: 'grant-1', workspaceId: 'workspace', runId: 'run', principal });
  await expect(session.executor.execute({ principal, run: { id: 'run' }, toolId: 'site.write', input: {} })).rejects.toThrow('unavailable');
  expect(f.execute).not.toHaveBeenCalled();
  await f.sessions.close({});
});
