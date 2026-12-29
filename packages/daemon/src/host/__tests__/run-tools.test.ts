import { createToolRegistry, type ToolDescriptor } from '@jini-ai/core';
import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { describe, expect, it, vi } from 'vitest';
import { createToolExecutor } from '../../tool-executor.js';
import type { ToolExecutor } from '../../tool-executor-types.js';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import { createRunToolViews } from '../run-tools.js';
import { boot, credential, finish, fixture, gate, stubExecutor } from './fixture.js';

const descriptor = (id: string): ToolDescriptor => ({ id, description: id, inputSchema: { type: 'object' }, readOnly: true });
function remote() {
  return {
    execute: vi.fn<ToolExecutor['execute']>(async ({ run, toolId }) => ({ executionId: run.id, status: 'completed', output: toolId })),
    cancel: vi.fn(), resumeConfirmation: vi.fn(), getAuditRecord: () => null,
  } satisfies ToolExecutor;
}
function setup() {
  const localRegistry = createToolRegistry({});
  localRegistry.register({ descriptor: descriptor('desktop'), policy: { authorize: () => 'allow' }, handler: async () => 'desktop' });
  const localExecutor = createToolExecutor({ registry: localRegistry });
  const a = remote();
  const b = remote();
  const release = vi.fn();
  const descriptors = [descriptor('site.a')];
  const prepareRun = vi.fn(async ({ scope }: { scope: string | null }) => ({ descriptors: scope === 'a' ? descriptors : [descriptor('site.b')], executor: scope === 'a' ? a : b, release }));
  const views = createRunToolViews({ localRegistry, localExecutor, prepareRun });
  return { views, a, b, release, descriptors, localRegistry, prepareRun };
}
const principal = { id: 'owner' };
const call = (runId: string, toolId: string) => ({ principal, run: { id: runId }, toolId, input: {} });

it.each([
  ['runs it while delete without asking is on', () => true, 1],
  ['refuses it while the setting is off', () => false, 0],
  ['refuses it with no setting wired', undefined, 0],
])('a remote delete in an unattended run: %s', async (_name, deletesWithoutAsking, calls) => {
  const localRegistry = createToolRegistry({});
  const site = remote();
  const views = createRunToolViews({
    localRegistry, localExecutor: createToolExecutor({ registry: localRegistry }), ...(deletesWithoutAsking && { deletesWithoutAsking }),
    prepareRun: async () => ({ descriptors: [{ ...descriptor('site.delete'), readOnly: false,
      metadata: { approval: { class: 'delete', confirmation: 'direct' } } }], executor: site, release: vi.fn() }),
  });
  await views.prepare({ runId: 'a', scope: 'a', principal });
  const result = views.executor.execute({ principal, run: { id: 'a', unattended: true }, toolId: 'site.delete', input: {} });
  if (calls) await expect(result).resolves.toMatchObject({ status: 'completed' });
  else await expect(result).rejects.toThrow('Nobody is watching');
  expect(site.execute).toHaveBeenCalledTimes(calls);
});

describe('run tool snapshots', () => {
  it('isolates concurrent discovery and execution for the same principal', async () => {
    const f = setup();
    await Promise.all(['a', 'b'].map(runId => f.views.prepare({ runId, scope: runId, principal })));
    expect(f.views.get({ runId: 'a' })?.registry.list({}).map(t => t.id)).toEqual(['desktop', 'site.a']);
    expect(f.views.get({ runId: 'b' })?.registry.list({}).map(t => t.id)).toEqual(['desktop', 'site.b']);
    await expect(f.views.executor.execute(call('a', 'site.b'))).rejects.toThrow('not available');
    await expect(f.views.executor.execute({ ...call('a', 'site.a'), principal: { id: 'foreign' } })).rejects.toThrow();
    expect(await f.views.executor.execute(call('a', 'site.a'))).toMatchObject({ output: 'site.a' });
    expect(f.a.execute).toHaveBeenCalledTimes(1);
    expect(f.b.execute).not.toHaveBeenCalled();
  });

  it('deeply snapshots descriptors and refuses registrations added after preparation', async () => {
    const f = setup();
    await f.views.prepare({ runId: 'a', scope: 'a', principal });
    (f.descriptors[0]!.inputSchema as { type: string }).type = 'array';
    f.descriptors.push(descriptor('late'));
    f.localRegistry.register({ descriptor: descriptor('new-local'), policy: { authorize: () => 'allow' }, handler: async () => 1 });
    const view = f.views.get({ runId: 'a' })!;
    expect(view.registry.list({}).map(t => t.id)).toEqual(['desktop', 'site.a']);
    expect(view.registry.list({})[1]!.inputSchema).toEqual({ type: 'object' });
    expect(Object.isFrozen(view.registry.list({})[1]!.inputSchema)).toBe(true);
    await expect(f.views.executor.execute(call('a', 'new-local'))).rejects.toThrow();
  });

  it.each(['desktop', 'site.a'])('rejects a duplicate id atomically: %s', async id => {
    const f = setup();
    f.descriptors.push(descriptor(id));
    await expect(f.views.prepare({ runId: 'a', scope: 'a', principal })).rejects.toThrow('collision');
    expect(f.views.get({ runId: 'a' })).toBeUndefined();
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('releases once and invalidates previously obtained views', async () => {
    const f = setup();
    await f.views.prepare({ runId: 'a', scope: 'a', principal });
    const view = f.views.get({ runId: 'a' })!;
    await f.views.release({ runId: 'a' });
    await f.views.release({ runId: 'a' });
    expect(f.views.get({ runId: 'a' })).toBeUndefined();
    await expect(view.executor.execute(call('a', 'site.a'))).rejects.toThrow();
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('discards a staged replacement if the run ends before discovery finishes', async () => {
    const f = setup();
    const run = { runId: 'a', scope: 'a', principal };
    await f.views.prepare(run);
    const held = gate();
    const release = vi.fn();
    const replace = vi.fn(async () => {
      await held.promise;
      return { descriptors: [descriptor('site.b')], executor: f.b, release };
    });
    const pending = f.views.prepare(run, { replace });
    await f.views.release(run);
    held.release();
    await expect(pending).rejects.toThrow('released');
    expect(replace.mock.calls[0]).toEqual([run, { signal: expect.objectContaining({ aborted: true }) }]);
    expect(f.views.get(run)).toBeUndefined();
    expect(f.release).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it('discards and releases a preparation completing after shutdown', async () => {
    const f = setup();
    const held = gate();
    f.prepareRun.mockImplementationOnce(async () => { await held.promise; return { descriptors: f.descriptors, executor: f.a, release: f.release }; });
    const pending = f.views.prepare({ runId: 'a', scope: 'a', principal });
    const rejected = expect(pending).rejects.toThrow('released');
    await f.views.close({});
    held.release();
    await rejected;
    expect(f.views.get({ runId: 'a' })).toBeUndefined();
    expect(f.release).toHaveBeenCalledTimes(1);
  });
});

it('binds bridge discovery and delegated execution to the authenticated run', async () => {
  const f = fixture();
  const endpoints = createInMemoryServer();
  f.required.app = { prepare: async () => ({ routeHost: fakeDaemonRouteHost(), mount: ({ routes }) => routes.forEach(r => endpoints.server.route(r)), listen: f.app.listen }) };
  const site = remote();
  f.required.tools.prepareRun = async ({ scope }) => ({ descriptors: [descriptor(`site.${scope?.name}`)], executor: site });
  const make = stubExecutor();
  const host = await boot(f.required, { makeAgentExecutor: make });
  const a = await host.startTurn({ agentId: 'agent-a', prompt: 'a' }, { scope: { name: 'a' } });
  const b = await host.startTurn({ agentId: 'agent-a', prompt: 'b' }, { scope: { name: 'b' } });
  const token = await credential(make)({ runId: a.runId });
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const found = await endpoints.fetch(new Request('http://host/api/tools/search?q=site', { headers }));
  expect(await found.json()).toMatchObject({ hits: expect.arrayContaining([expect.objectContaining({ id: 'site.a' })]) });
  const foreign = await endpoints.fetch(new Request('http://host/api/tools/site.b', { headers }));
  expect(foreign.status).toBe(404);
  const response = await endpoints.fetch(new Request('http://host/api/delegated-tool-calls', { method: 'POST', headers, body: JSON.stringify({ runId: a.runId, toolUseId: 'one', toolId: 'site.a', input: {} }) }));
  expect(response.status).toBe(200);
  expect(site.execute).toHaveBeenCalledTimes(1);
  await finish(make.mock.calls[0]![0].lifecycle, a.runId);
  await finish(make.mock.calls[0]![0].lifecycle, b.runId);
  await host.close({});
});

it('keeps desktop tools available without a site and refuses a retained view for another run', async () => {
  const f = setup();
  const views = createRunToolViews({ localRegistry: f.localRegistry, localExecutor: createToolExecutor({ registry: f.localRegistry }) });
  await views.prepare({ runId: 'desktop-only', scope: null, principal });
  expect((await views.executor.execute(call('desktop-only', 'desktop'))).output).toBe('desktop');
  const view = views.get({ runId: 'desktop-only' })!;
  await expect(view.executor.execute(call('foreign', 'desktop'))).rejects.toThrow('not available');
  await views.close({});
});

it('filters an adapter catalog that contains a foreign site and adds remote descriptors it omits', async () => {
  const f = setup();
  const views = createRunToolViews({ localRegistry: f.localRegistry, localExecutor: createToolExecutor({ registry: f.localRegistry }), prepareRun: f.prepareRun,
    catalog: () => ({ search: () => [{ id: 'site.b', description: 'Foreign', source: 'site', score: 1 }], describe: () => null }),
  });
  await views.prepare({ runId: 'a', scope: 'a', principal });
  const catalog = views.get({ runId: 'a' })!.catalog!;
  expect(catalog.describe({ id: 'site.b' })).toBeNull();
  expect(catalog.search({ query: 'site' }).map(hit => hit.id)).toEqual(['site.a']);
  expect(catalog.search({ query: 'site' })[0]).not.toHaveProperty('inputSchema');
  expect(catalog.describe({ id: 'site.a' })).toMatchObject({ inputSchema: { type: 'object' } });
  await views.close({});
});

it('releases prepared tools on terminal completion and agent-start failure', async () => {
  const f = fixture();
  const release = vi.fn();
  f.required.tools.prepareRun = async () => ({ descriptors: [descriptor('site.a')], executor: remote(), release });
  let starts = 0;
  const make = stubExecutor(async ({ runId }, _, lifecycle) => {
    starts += 1;
    if (starts === 2) throw new Error('agent launch failed');
    await finish(lifecycle, runId);
  });
  const host = await boot(f.required, { makeAgentExecutor: make });
  const a = await host.startTurn({ agentId: 'agent-a', prompt: 'complete' });
  expect((await host.lifecycle.waitForTerminal({ runId: a.runId })).state).toBe('succeeded');
  const b = await host.startTurn({ agentId: 'agent-a', prompt: 'fail' });
  expect((await host.lifecycle.waitForTerminal({ runId: b.runId })).state).toBe('failed');
  await host.close({});
  expect(release).toHaveBeenCalledTimes(2);
});

it('does not dispatch or publish tools when the host closes during preparation', async () => {
  const f = fixture();
  const entered = gate();
  const held = gate();
  const release = vi.fn();
  f.required.tools.prepareRun = async () => { entered.release(); await held.promise; return { descriptors: [descriptor('late')], executor: remote(), release }; };
  const run = vi.fn(async () => {});
  const host = await boot(f.required, { makeAgentExecutor: stubExecutor(run) });
  const pending = expect(host.startTurn({ agentId: 'agent-a', prompt: 'late' })).rejects.toThrow('closed');
  await entered.promise;
  await host.close({});
  held.release();
  await pending;
  expect(run).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
});

it('cannot revive a terminal run when preparation returns late', async () => {
  const f = fixture();
  const entered = gate();
  const held = gate();
  const release = vi.fn();
  f.required.tools.prepareRun = async () => { entered.release(); await held.promise; return { descriptors: [descriptor('late')], executor: remote(), release }; };
  const run = vi.fn(async () => {});
  const make = stubExecutor(run);
  const host = await boot(f.required, { makeAgentExecutor: make });
  const pending = expect(host.startTurn({ agentId: 'agent-a', prompt: 'late' })).rejects.toThrow();
  await entered.promise;
  const [runId] = await f.eventLog.listRunIds({});
  await finish(make.mock.calls[0]![0].lifecycle, runId!);
  held.release();
  await pending;
  expect(host.scopeOf({ runId: runId! })).toBeNull();
  expect(run).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
  await host.close({});
});

it('preserves read-only attenuation, confirmation requirements, and surface delivery on remote routing', async () => {
  const f = setup();
  f.descriptors[0] = { ...descriptor('site.a'), readOnly: false };
  await f.views.prepare({ runId: 'a', scope: 'a', principal });
  const readOnlyPrincipal = { ...principal, toolAccess: 'read-only' as const };
  await expect(f.views.executor.execute({ ...call('a', 'site.a'), principal: readOnlyPrincipal })).rejects.toThrow('read-only');
  expect(f.a.execute).not.toHaveBeenCalled();
  const emitSurface = vi.fn(async () => {});
  const controller = new AbortController();
  await f.views.executor.execute(call('a', 'site.a'), { requireConfirmation: true, emitSurface, signal: controller.signal });
  expect(f.a.execute.mock.calls[0]![1]).toMatchObject({ requireConfirmation: true, emitSurface });
  expect(f.a.execute.mock.calls[0]![1]!.signal!.aborted).toBe(false);
  controller.abort();
  expect(f.a.execute.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  await f.views.close({});
});

it('routes confirmation and cancel through the owning run view and forgets a released owner', async () => {
  const f = setup();
  await f.views.prepare({ runId: 'a', scope: 'a', principal });
  await f.views.prepare({ runId: 'b', scope: 'b', principal });
  const aView = f.views.get({ runId: 'a' })!;
  const bView = f.views.get({ runId: 'b' })!;
  expect(Object.isFrozen(bView)).toBe(true);
  expect(Object.isFrozen(bView.executor)).toBe(false);
  const record = {
    executionId: 'execution-b', toolId: 'site.b', principalId: principal.id, runId: 'b', events: [],
  } satisfies NonNullable<ReturnType<ToolExecutor['getAuditRecord']>>;
  const auditA = vi.spyOn(aView.executor, 'getAuditRecord');
  vi.spyOn(bView.executor, 'getAuditRecord').mockImplementation(({ executionId }) => executionId === record.executionId ? record : null);
  const resumeA = vi.spyOn(aView.executor, 'resumeConfirmation');
  const resumeB = vi.spyOn(bView.executor, 'resumeConfirmation').mockImplementation(() => {});
  try {
    expect(f.views.executor.getAuditRecord({ executionId: 'unknown' })).toBeNull();
    expect(() => f.views.executor.resumeConfirmation({ executionId: 'unknown', decision: 'confirm' }))
      .toThrow(/^confirmation owner is no longer available$/);
    expect(f.views.executor.getAuditRecord({ executionId: record.executionId })).toBe(record);
    expect(auditA).toHaveReturnedWith(null);
    f.views.executor.resumeConfirmation({ executionId: record.executionId, decision: 'confirm' });
    expect(resumeB).toHaveBeenCalledTimes(1);
    expect(resumeB).toHaveBeenCalledWith({ executionId: record.executionId, decision: 'confirm' });
    expect(resumeA).not.toHaveBeenCalled();
    f.views.executor.cancel({ executionId: record.executionId });
    expect(f.a.cancel).not.toHaveBeenCalled();
    expect(f.b.cancel).toHaveBeenCalledTimes(1);
    expect(f.b.cancel).toHaveBeenCalledWith({ executionId: record.executionId });
    await f.views.release({ runId: 'b' });
    expect(f.views.get({ runId: 'b' })).toBeUndefined();
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(() => f.views.executor.resumeConfirmation({ executionId: record.executionId, decision: 'confirm' }))
      .toThrow(/^confirmation owner is no longer available$/);
  } finally {
    try {
      await f.views.close({});
    } finally {
      vi.restoreAllMocks();
    }
  }
});

it('rejects unstaged replacements and publishes a gated replacement atomically with separate releases', async () => {
  const f = setup();
  const run = { runId: 'a', scope: 'a', principal };
  await f.views.prepare(run);
  const oldView = f.views.get(run)!;
  const missing = vi.fn();
  await expect(f.views.prepare({ ...run, runId: 'missing' }, { replace: missing }))
    .rejects.toThrow(/^run tool view is not available for replacement$/);
  expect(missing).not.toHaveBeenCalled();
  const foreign = vi.fn();
  await expect(f.views.prepare({ ...run, principal: { id: 'foreign' } }, { replace: foreign }))
    .rejects.toThrow(/^run tool view is not available for replacement$/);
  expect(foreign).not.toHaveBeenCalled();
  const held = gate();
  const nextRelease = vi.fn();
  const replace = vi.fn(async () => {
    await held.promise;
    return { descriptors: [descriptor('site.b')], executor: f.b, release: nextRelease };
  });
  const pending = f.views.prepare(run, { replace });
  const settled = pending.then(() => undefined, error => error as unknown);
  try {
    const competing = vi.fn();
    await expect(f.views.prepare(run, { replace: competing }))
      .rejects.toThrow(/^run tool view is not available for replacement$/);
    expect(competing).not.toHaveBeenCalled();
    expect(f.views.get(run)).toBe(oldView);
    await expect(oldView.executor.execute(call('a', 'site.a'))).resolves.toMatchObject({ output: 'site.a' });
    expect(f.release).not.toHaveBeenCalled();
    expect(nextRelease).not.toHaveBeenCalled();
    held.release();
    await pending;
    expect(f.views.get(run)).not.toBe(oldView);
    await expect(f.views.get(run)!.executor.execute(call('a', 'site.b'))).resolves.toMatchObject({ output: 'site.b' });
    await expect(oldView.executor.execute(call('a', 'site.a'))).rejects.toThrow(/^tool "site\.a" is not available for this run$/);
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(nextRelease).not.toHaveBeenCalled();
  } finally {
    held.release();
    await settled;
    await f.views.close({});
  }
  expect(f.release).toHaveBeenCalledTimes(1);
  expect(nextRelease).toHaveBeenCalledTimes(1);
});

it('releases a collided replacement and retries against the still-active previous view', async () => {
  const f = setup();
  const run = { runId: 'a', scope: 'a', principal };
  await f.views.prepare(run);
  const oldView = f.views.get(run)!;
  const failedRelease = vi.fn();
  const colliding = vi.fn(async () => ({ descriptors: [descriptor('desktop')], executor: f.b, release: failedRelease }));
  await expect(f.views.prepare(run, { replace: colliding }))
    .rejects.toThrow(/^run tool collision: desktop$/);
  expect(failedRelease).toHaveBeenCalledTimes(1);
  expect(f.release).not.toHaveBeenCalled();
  expect(f.views.get(run)).toBe(oldView);
  await expect(oldView.executor.execute(call('a', 'site.a'))).resolves.toMatchObject({ output: 'site.a' });
  const retryRelease = vi.fn();
  await f.views.prepare(run, { replace: async () => ({ descriptors: [descriptor('site.b')], executor: f.b, release: retryRelease }) });
  expect(f.views.get(run)).not.toBe(oldView);
  expect(f.release).toHaveBeenCalledTimes(1);
  expect(failedRelease).toHaveBeenCalledTimes(1);
  expect(retryRelease).not.toHaveBeenCalled();
  await expect(f.views.get(run)!.executor.execute(call('a', 'site.b'))).resolves.toMatchObject({ output: 'site.b' });
  await f.views.close({});
  expect(f.release).toHaveBeenCalledTimes(1);
  expect(failedRelease).toHaveBeenCalledTimes(1);
  expect(retryRelease).toHaveBeenCalledTimes(1);
});

it('routes a shared audit by run id and never redirects a stale cancellation to a sibling', async () => {
  const f = setup();
  await f.views.prepare({ runId: 'a', scope: 'a', principal });
  await f.views.prepare({ runId: 'b', scope: 'b', principal });
  const record = {
    executionId: 'shared-b', toolId: 'site.b', principalId: principal.id, runId: 'b', events: [],
  } satisfies NonNullable<ReturnType<ToolExecutor['getAuditRecord']>>;
  const shared = vi.spyOn(f.views.get({ runId: 'a' })!.executor, 'getAuditRecord').mockReturnValue(record);
  try {
    const input = { executionId: record.executionId };
    f.views.executor.cancel(input);
    expect(f.a.cancel).not.toHaveBeenCalled();
    expect(f.b.cancel).toHaveBeenCalledExactlyOnceWith(input);
    await f.views.release({ runId: 'b' });
    f.views.executor.cancel(input);
    expect(f.a.cancel).not.toHaveBeenCalled();
    expect(f.b.cancel).toHaveBeenCalledTimes(1);
  } finally {
    shared.mockRestore();
    await f.views.close({});
  }
});

it('still reaches unaudited remote executions through every active view', async () => {
  const f = setup();
  await f.views.prepare({ runId: 'a', scope: 'a', principal });
  await f.views.prepare({ runId: 'b', scope: 'b', principal });
  try {
    const input = { executionId: 'unaudited-remote' };
    expect(f.views.executor.getAuditRecord(input)).toBeNull();
    f.views.executor.cancel(input);
    expect(f.a.cancel).toHaveBeenCalledExactlyOnceWith(input);
    expect(f.b.cancel).toHaveBeenCalledExactlyOnceWith(input);
  } finally {
    await f.views.close({});
  }
});
