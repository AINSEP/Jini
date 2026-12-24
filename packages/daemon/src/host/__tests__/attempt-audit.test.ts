import { createToolRegistry } from '@jini-ai/core';
import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { expect, it, vi } from 'vitest';
import type { ToolAttemptEvent } from '../../tool-audit.js';
import { createToolExecutor } from '../../tool-executor.js';
import type { ToolExecutor } from '../../tool-executor-types.js';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import { createRunToolViews, type HostToolAttemptAudit } from '../index.js';
import { boot, credential, finish, fixture, stubExecutor } from './fixture.js';

function auditFixture() {
  const events: ToolAttemptEvent[] = [];
  let id = 0;
  const audit: HostToolAttemptAudit = {
    sink: { append: async event => { events.push(event); } },
    now: () => '2026-12-01T00:00:00.000Z', newAttemptId: () => `attempt-${++id}`,
    readErrorId: () => 'ERR-fixture', onSinkError: vi.fn(),
  };
  return { audit, events };
}

async function bridgeFixture() {
  const f = fixture();
  const a = auditFixture();
  const server = createInMemoryServer();
  f.required.tools.attemptAudit = a.audit;
  f.required.app = { prepare: async () => ({ routeHost: fakeDaemonRouteHost(),
    mount: ({ routes }) => routes.forEach(route => server.server.route(route)), listen: f.app.listen }) };
  f.required.tools.catalogFor = ({ scope, registry }) => ({
    search: () => scope?.name === 'visible' ? [{ id: 'scope_probe', description: 'Report scope', source: 'test', score: 1 }] : [],
    describe: ({ id }) => scope?.name === 'visible' && id === 'scope_probe'
      ? { ...registry.list({}).find(tool => tool.id === id)!, id, description: 'Report scope', source: 'test' } : null,
  });
  const make = stubExecutor();
  const host = await boot(f.required, { makeAgentExecutor: make });
  const start = async (name: string) => {
    const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: name }, { scope: { name } });
    return { runId, headers: { authorization: `Bearer ${await credential(make)({ runId })}` } };
  };
  return { ...f, ...a, host, make, start, fetch: server.fetch };
}

it('audits authenticated catalog hits and misses with each run identity, never preparation reads', async () => {
  const f = await bridgeFixture();
  try {
    const a = await f.start('hidden');
    const b = await f.start('visible');
    expect(f.events).toEqual([]);
    const query = 'private-query-value';
    const hidden = await f.fetch(new Request(`http://host/api/tools/search?q=${query}`, { headers: a.headers }));
    expect(await hidden.json()).toEqual({ hits: [] });
    expect((await f.fetch(new Request('http://host/api/tools/scope_probe', { headers: a.headers }))).status).toBe(404);
    expect((await f.fetch(new Request('http://host/api/tools/scope_probe', { headers: b.headers }))).status).toBe(200);
    const visible = await f.fetch(new Request('http://host/api/tools/search?q=scope_probe&limit=2', { headers: b.headers }));
    expect(await visible.json()).toMatchObject({ hits: [{ id: 'scope_probe' }] });
    expect(f.events.map(({ runId, toolId, detail }) => ({ runId, toolId, detail: JSON.parse(detail!) }))).toEqual([
      { runId: a.runId, toolId: 'search_tools', detail: { queryLength: query.length, limit: 5, resultIds: [], resultCount: 0 } },
      { runId: a.runId, toolId: 'describe_tool', detail: { id: 'scope_probe', found: false } },
      { runId: b.runId, toolId: 'describe_tool', detail: { id: 'scope_probe', found: true } },
      { runId: b.runId, toolId: 'search_tools', detail: { queryLength: 11, limit: 2, resultIds: ['scope_probe'], resultCount: 1 } },
    ]);
    for (const row of f.events) expect(row).toMatchObject({ workspaceId: 'audit-workspace', principalId: 'owner', phase: 'completed', executionId: null, at: f.audit.now() });
    expect(new Set(f.events.map(row => row.attemptId)).size).toBe(4);
    expect(JSON.stringify(f.events)).not.toContain(query);
    expect((await f.fetch(new Request('http://host/api/tools/scope_probe'))).status).toBe(401);
    expect(f.events).toHaveLength(4);
    await Promise.all([a, b].map(({ runId }) => finish(f.make.mock.calls[0]![0].lifecycle, runId)));
  } finally { await f.host.close({}); }
});

it('records no describe_tool attempt for the startup batch, and still refuses ids outside the run scope', async () => {
  const f = await bridgeFixture();
  try {
    const hidden = await f.start('hidden');
    const visible = await f.start('visible');
    const batch = (headers: Record<string, string>) => f.fetch(new Request('http://host/api/tools/describe-batch', { method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['scope_probe'] }) }));
    const response = await batch(visible.headers);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ descriptors: [{ id: 'scope_probe' }] });
    expect((await batch(hidden.headers)).status).toBe(404);
    expect(f.events).toEqual([]);
    expect((await f.fetch(new Request('http://host/api/tools/scope_probe', { headers: visible.headers }))).status).toBe(200);
    expect(f.events.map(row => row.toolId)).toEqual(['describe_tool']);
    await Promise.all([hidden, visible].map(({ runId }) => finish(f.make.mock.calls[0]![0].lifecycle, runId)));
  } finally { await f.host.close({}); }
});

it('wires the host sink to delegated local attempts exactly once and omits input/output values', async () => {
  const f = await bridgeFixture();
  try {
    const a = await f.start('visible');
    const response = await f.fetch(new Request('http://host/api/delegated-tool-calls', { method: 'POST',
      headers: { ...a.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ runId: a.runId, toolUseId: 'one', toolId: 'scope_probe', input: { value: 'secret-input' } }) }));
    expect(response.status).toBe(200);
    expect(f.handler).toHaveBeenCalledTimes(1);
    expect(f.events.map(row => row.phase)).toEqual(['requested', 'completed']);
    expect(f.events[0]).toMatchObject({ runId: a.runId, principalId: 'owner', workspaceId: 'audit-workspace', detail: 'keys: value', executionId: null });
    expect(f.events[1]).toMatchObject({ attemptId: f.events[0]!.attemptId, detail: 'errorId=ERR-fixture' });
    expect(f.events[1]!.executionId).toEqual(expect.any(String));
    expect(JSON.stringify(f.events)).not.toContain('secret-input');
    expect(JSON.stringify(f.events)).not.toContain('visible');
    await finish(f.make.mock.calls[0]![0].lifecycle, a.runId);
  } finally { await f.host.close({}); }
});

function viewsFixture() {
  const a = auditFixture();
  const registry = createToolRegistry({});
  const handler = vi.fn(async () => 'private-output');
  registry.register({ descriptor: { id: 'local', readOnly: true }, policy: { authorize: () => 'deny' }, handler });
  const remote: ToolExecutor = { execute: vi.fn<ToolExecutor['execute']>(async () => ({ executionId: 'remote-exec', status: 'completed', output: 'private-output' })),
    resumeConfirmation: vi.fn(), cancel: vi.fn(), getAuditRecord: () => null };
  const views = createRunToolViews({ localRegistry: registry, localExecutor: createToolExecutor({ registry }),
    attemptAudit: { ...a.audit, workspaceId: 'workspace' },
    prepareRun: () => ({ descriptors: [{ id: 'remote', readOnly: true }], executor: remote }),
  });
  const principal = { id: 'owner' };
  const call = (toolId: string) => ({ principal, run: { id: 'run' }, toolId, input: { value: 'private-input' } });
  return { ...a, views, remote, handler, principal, call };
}

it('records remote attempts and local policy denials while retaining approval, signal and surface options', async () => {
  const f = viewsFixture();
  try {
    await f.views.prepare({ runId: 'run', scope: null, principal: f.principal });
    expect((await f.views.executor.execute(f.call('local'))).status).toBe('denied');
    expect(f.handler).not.toHaveBeenCalled();
    const emitSurface = vi.fn(async () => {});
    const controller = new AbortController();
    expect((await f.views.executor.execute(f.call('remote'), { requireConfirmation: true, signal: controller.signal, emitSurface })).status).toBe('completed');
    expect(f.remote.execute).toHaveBeenCalledTimes(1);
    expect(vi.mocked(f.remote.execute).mock.calls[0]![1]).toMatchObject({ requireConfirmation: true, emitSurface });
    controller.abort();
    expect(vi.mocked(f.remote.execute).mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(f.events.map(row => row.phase)).toEqual(['requested', 'denied', 'requested', 'completed']);
    expect(f.events.map(row => row.toolId)).toEqual(['local', 'local', 'remote', 'remote']);
    expect(JSON.stringify(f.events)).not.toContain('private-input');
    expect(JSON.stringify(f.events)).not.toContain('private-output');
  } finally { await f.views.close({}); }
});

it('records scope refusals and thrown remote failures without forwarding hidden calls or leaking errors', async () => {
  const f = viewsFixture();
  try {
    await f.views.prepare({ runId: 'run', scope: null, principal: f.principal });
    await expect(f.views.executor.execute(f.call('hidden'))).rejects.toThrow('not available');
    expect(f.remote.execute).not.toHaveBeenCalled();
    const failure = new TypeError('private-error');
    vi.mocked(f.remote.execute).mockRejectedValueOnce(failure);
    await expect(f.views.executor.execute(f.call('remote'))).rejects.toBe(failure);
    expect(f.events.map(row => row.phase)).toEqual(['requested', 'failed', 'requested', 'failed']);
    expect(f.events.at(-1)!.detail).toBe('TypeError');
    expect(JSON.stringify(f.events)).not.toContain('private-error');
  } finally { await f.views.close({}); }
});

it('contains rejected sink writes and throwing reporters without changing discovery or execution', async () => {
  const f = await bridgeFixture();
  const failure = new Error('disk unavailable');
  f.audit.sink.append = vi.fn(async () => { throw failure; });
  vi.mocked(f.audit.onSinkError).mockImplementation(() => { throw new Error('report unavailable'); });
  try {
    const a = await f.start('visible');
    expect((await f.fetch(new Request('http://host/api/tools/scope_probe', { headers: a.headers }))).status).toBe(200);
    const response = await f.fetch(new Request('http://host/api/delegated-tool-calls', { method: 'POST',
      headers: { ...a.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ runId: a.runId, toolUseId: 'one', toolId: 'scope_probe', input: {} }) }));
    expect(response.status).toBe(200);
    expect(f.handler).toHaveBeenCalledTimes(1);
    expect(f.audit.onSinkError).toHaveBeenCalledTimes(3);
    await finish(f.make.mock.calls[0]![0].lifecycle, a.runId);
  } finally { await f.host.close({}); }
});

it.each(['completed', 'denied', 'confirmation-denied', 'timed-out', 'cancelled', 'failed'] as const)(
  'retains the remote %s outcome and correlates requested and settled rows', async status => {
    const f = viewsFixture();
    vi.mocked(f.remote.execute).mockResolvedValueOnce({ executionId: 'outcome', status });
    try {
      await f.views.prepare({ runId: 'run', scope: null, principal: f.principal });
      expect(await f.views.executor.execute(f.call('remote'))).toEqual({ executionId: 'outcome', status });
      expect(f.events.map(row => row.phase)).toEqual(['requested', status]);
      expect(f.events[1]).toMatchObject({ executionId: 'outcome', attemptId: f.events[0]!.attemptId,
        workspaceId: 'workspace', principalId: 'owner', runId: 'run', toolId: 'remote' });
    } finally { await f.views.close({}); }
  },
);

it('keeps the host usable when the optional audit port is omitted', async () => {
  const f = fixture();
  const server = createInMemoryServer();
  f.required.app = { prepare: async () => ({ routeHost: fakeDaemonRouteHost(),
    mount: ({ routes }) => routes.forEach(route => server.server.route(route)), listen: f.app.listen }) };
  const make = stubExecutor();
  const host = await boot(f.required, { makeAgentExecutor: make });
  try {
    const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'without audit' });
    const headers = { authorization: `Bearer ${await credential(make)({ runId })}`, 'content-type': 'application/json' };
    const found = await server.fetch(new Request('http://host/api/tools/scope_probe', { headers }));
    expect(found.status).toBe(200);
    const result = await server.fetch(new Request('http://host/api/delegated-tool-calls', { method: 'POST', headers,
      body: JSON.stringify({ runId, toolUseId: 'one', toolId: 'scope_probe', input: {} }) }));
    expect(result.status).toBe(200);
    expect(f.handler).toHaveBeenCalledTimes(1);
    await finish(make.mock.calls[0]![0].lifecycle, runId);
  } finally { await host.close({}); }
});
