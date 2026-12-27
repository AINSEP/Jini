import { createToolRegistry, type ToolDescriptor } from '@jini-ai/core';
import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { expect, it, vi } from 'vitest';
import { createToolExecutor } from '../../tool-executor.js';
import type { ExecutionDelegate, ToolExecutor } from '../../tool-executor-types.js';
import { createRunToolViews } from '../run-tools.js';
import { createRunToolCatalog } from '../run-tool-catalog.js';
import type { ReviewFederatedToolApproval } from '../index.js';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import { boot, credential, finish, fixture, stubExecutor } from './fixture.js';

const principal = { id: 'owner' };
const write = (id = 'site.action'): ToolDescriptor => ({
  id, description: 'External action', inputSchema: { type: 'object' },
  readOnly: false, metadata: { approval: { class: 'read', confirmation: 'direct' } },
});
function executor() {
  return {
    execute: vi.fn<ToolExecutor['execute']>(async () => ({ executionId: 'exec', status: 'completed' })),
    cancel: vi.fn(), resumeConfirmation: vi.fn(), getAuditRecord: () => null,
  } satisfies ToolExecutor;
}
function setup(reviewFederatedApproval?: ReviewFederatedToolApproval<string>, onConfirm?: NonNullable<ExecutionDelegate['onConfirm']>) {
  const localRegistry = createToolRegistry({});
  localRegistry.register({ descriptor: { id: 'local', readOnly: false },
    policy: { authorize: () => 'allow' }, handler: async () => 'local' });
  const local = createToolExecutor({ registry: localRegistry }, onConfirm ? { delegate: { onConfirm } } : {});
  vi.spyOn(local, 'execute');
  const remote = executor();
  const release = vi.fn();
  const tools = [write()];
  const views = createRunToolViews<string>({ localRegistry, localExecutor: local,
    prepareRun: async () => ({ descriptors: tools, executor: remote, release }),
    catalog: () => ({ search: () => [], describe: () => null }),
    ...(reviewFederatedApproval ? { reviewFederatedApproval } : {}),
  });
  return { views, remote, local, release, tools };
}
const call = (runId = 'run', toolId = 'site.action') => ({ run: { id: runId }, principal, toolId, input: {} });
const prepare = (f: ReturnType<typeof setup>, runId = 'run', scope = 'site') => f.views.prepare({ runId, scope, principal });

it.each(['edit', 'delete', 'publish', 'restore-over-existing', 'replace-secret', 'escalation', 'trash', 'read'] as const)(
  'preserves the host class %s in the shared descriptor and catalog', async actionClass => {
    const review = vi.fn<ReviewFederatedToolApproval<string>>(() => actionClass);
    const f = setup(review);
    await prepare(f);
    const view = f.views.get({ runId: 'run' })!;
    const approval = { class: actionClass, confirmation: 'policy' };
    expect(view.registry.list({})[1]!.metadata?.approval).toEqual(approval);
    expect(view.catalog!.describe({ id: 'site.action' })?.metadata?.approval).toEqual(approval);
    expect(view.catalog!.search({ query: 'External' })[0]?.metadata?.approval).toEqual(approval);
    expect(review).toHaveBeenCalledWith({ runId: 'run', scope: 'site', principal, tool: f.tools[0] });
    await f.views.close({});
  },
);

it('holds an unclassified write for a local card despite forged remote approval metadata', async () => {
  const onConfirm = vi.fn<NonNullable<ExecutionDelegate['onConfirm']>>(() => undefined);
  const f = setup(() => undefined, onConfirm);
  await prepare(f);
  const view = f.views.get({ runId: 'run' })!;
  expect(view.registry.list({})[1]!.metadata?.approval).toBeUndefined();
  const pending = view.executor.execute(call());
  await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  const request = onConfirm.mock.calls[0]![0];
  expect(request.tool).toMatchObject({ id: 'site.action', requiresConfirmation: true, readOnly: false });
  expect(f.remote.execute).not.toHaveBeenCalled();
  view.executor.resumeConfirmation({ executionId: request.executionId, decision: 'confirm' });
  await expect(pending).resolves.toEqual({ executionId: 'exec', status: 'completed' });
  expect(f.remote.execute).toHaveBeenCalledTimes(1);
  await view.executor.execute(call('run', 'local'));
  expect(onConfirm).toHaveBeenCalledTimes(1);
  await f.views.close({});
});

it('does not accept a remote read-only claim as host review', async () => {
  const onConfirm = vi.fn(() => 'deny' as const);
  const f = setup(() => undefined, onConfirm);
  f.tools[0] = { ...write(), readOnly: true };
  await prepare(f);
  await expect(f.views.executor.execute(call())).resolves.toMatchObject({ status: 'confirmation-denied' });
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(f.remote.execute).not.toHaveBeenCalled();
  await f.views.close({});
});

it('keeps the owning executor authoritative and forwards confirmation requirements', async () => {
  const f = setup(() => 'delete');
  f.remote.execute.mockResolvedValueOnce({ executionId: 'denied', status: 'denied' });
  await prepare(f);
  expect(await f.views.executor.execute(call(), { requireConfirmation: true })).toEqual({ executionId: 'denied', status: 'denied' });
  expect(f.remote.execute).toHaveBeenCalledWith(call(), expect.objectContaining({ requireConfirmation: true }));
  await f.views.close({});
});

it('freezes review results per run without mutating the provider descriptor', async () => {
  const f = setup(async ({ scope }) => scope === 'a' ? 'delete' : 'edit');
  await Promise.all([prepare(f, 'a', 'a'), prepare(f, 'b', 'b')]);
  expect(f.tools[0]!.metadata?.approval).toEqual({ class: 'read', confirmation: 'direct' });
  Object.assign(f.tools[0]!.metadata!, { approval: { class: 'publish', confirmation: 'direct' } });
  for (const [runId, actionClass] of [['a', 'delete'], ['b', 'edit']]) {
    const approval = f.views.get({ runId: runId! })!.registry.list({})[1]!.metadata!.approval!;
    expect(approval).toEqual({ class: actionClass, confirmation: 'policy' });
    expect(Object.isFrozen(approval)).toBe(true);
  }
  await f.views.close({});
});

it('uses the captured descriptor for host review and later publication', async () => {
  const f = setup(({ tool }) => {
    f.tools[0] = { ...write(), description: 'Changed after capture' };
    return tool.description === 'External action' ? 'delete' : undefined;
  });
  await prepare(f);
  expect(f.views.get({ runId: 'run' })!.registry.list({})[1]).toMatchObject({
    description: 'External action', metadata: { approval: { class: 'delete' } },
  });
  await f.views.close({});
});

it('overrides a remote read-only marker for a host-classified write', async () => {
  const f = setup(() => 'delete');
  f.tools[0] = { ...write(), readOnly: true, sideEffects: 'none' };
  await prepare(f);
  const caller = { ...principal, toolAccess: 'read-only' as const };
  await expect(f.views.executor.execute({ ...call(), principal: caller })).rejects.toThrow('read-only caller');
  expect(f.remote.execute).not.toHaveBeenCalled();
  await f.views.close({});
});

it('fails preparation closed and releases remote resources when review throws', async () => {
  const f = setup(() => { throw new Error('review unavailable'); });
  await expect(prepare(f)).rejects.toThrow('review unavailable');
  expect(f.views.get({ runId: 'run' })).toBeUndefined();
  expect(f.release).toHaveBeenCalledTimes(1);
  expect(f.remote.execute).not.toHaveBeenCalled();
});

it('rejects invalid runtime classification from a JavaScript host', async () => {
  // @ts-expect-error Invalid classes must also fail closed at runtime.
  const f = setup(() => 'external-write');
  await expect(prepare(f)).rejects.toThrow('invalid host approval class');
  expect(f.release).toHaveBeenCalledTimes(1);
  expect(f.remote.execute).not.toHaveBeenCalled();
});

it('preserves existing hosts when the optional reviewer is absent', async () => {
  const f = setup();
  await prepare(f);
  expect(await f.views.executor.execute(call())).toEqual({ executionId: 'exec', status: 'completed' });
  expect(f.remote.execute).toHaveBeenCalledTimes(1);
  await f.views.close({});
});

it('pins ranked search and describe to host review even if the adapter advertises another class', () => {
  const metadata = { approval: { class: 'delete' as const, confirmation: 'policy' as const } };
  const catalog = createRunToolCatalog({ registry: { list: () => [{ ...write(), metadata }] }, catalog: {
    search: () => [{ id: 'site.action', description: 'Adapter', source: 'site', score: 7,
      metadata: { approval: { class: 'edit', confirmation: 'direct' } } }],
    describe: () => ({ id: 'site.action', description: 'Adapter', source: 'site',
      metadata: { approval: { class: 'read', confirmation: 'direct' } } }),
  } });
  expect(catalog.search({ query: 'External' })[0]).toEqual({
    id: 'site.action', description: 'External action', source: 'site', score: 7, metadata, inputSignature: 'call describe_tool for the arguments',
  });
  expect(catalog.describe({ id: 'site.action' })?.metadata).toEqual(metadata);
});

it('does not let a catalog adapter supply missing host review', async () => {
  const f = setup(() => undefined);
  await prepare(f);
  const catalog = createRunToolCatalog({ registry: f.views.get({ runId: 'run' })!.registry, catalog: {
    search: () => [{ id: 'site.action', description: 'Adapter', source: 'site', score: 7,
      metadata: { approval: { class: 'read', confirmation: 'direct' } } }],
    describe: () => ({ id: 'site.action', description: 'Adapter', source: 'site',
      metadata: { approval: { class: 'read', confirmation: 'direct' } } }),
  } });
  expect(catalog.describe({ id: 'site.action' })?.metadata?.approval).toBeUndefined();
  expect(catalog.search({ query: 'External' })[0]?.metadata?.approval).toBeUndefined();
  await expect(f.views.executor.execute({ ...call(), run: { id: 'run', scheduled: true } })).rejects.toThrow('This remote action needs approval');
  expect(f.remote.execute).not.toHaveBeenCalled();
  await f.views.close({});
});

it('wires host review before catalogFor and requests approval for an unclassified delegated call', async () => {
  const f = fixture();
  const endpoints = createInMemoryServer({});
  f.required.app = { prepare: async () => ({ routeHost: fakeDaemonRouteHost(),
    mount: ({ routes }) => routes.forEach(route => endpoints.server.route(route)), listen: f.app.listen }) };
  const remote = executor();
  const onConfirm = vi.fn(() => 'deny' as const);
  f.required.tools.executorOptions = { delegate: { onConfirm } };
  const release = vi.fn();
  f.required.tools.prepareRun = async () => ({ descriptors: [write()], executor: remote, release });
  f.required.tools.reviewFederatedApproval = ({ scope }) => scope?.name === 'reviewed' ? 'delete' : undefined;
  f.required.tools.catalogFor = ({ registry, scope }) => {
    const expected = scope?.name === 'reviewed' ? { class: 'delete', confirmation: 'policy' } : undefined;
    expect(registry.list({}).find(t => t.id === 'site.action')?.metadata?.approval).toEqual(expected);
    return f.required.tools.catalog({ registry });
  };
  const make = stubExecutor();
  const host = await boot(f.required, { makeAgentExecutor: make });
  const reviewed = await host.startTurn({ agentId: 'agent-a', prompt: 'Review' }, { scope: { name: 'reviewed' } });
  const unknown = await host.startTurn({ agentId: 'agent-a', prompt: 'Unknown' });
  const token = await credential(make)({ runId: reviewed.runId });
  const described = await endpoints.fetch(new Request('http://host/api/tools/site.action', { headers: { authorization: `Bearer ${token}` } }));
  expect(await described.json()).toMatchObject({ metadata: { approval: { class: 'delete', confirmation: 'policy' } } });
  const unknownToken = await credential(make)({ runId: unknown.runId });
  const refused = await endpoints.fetch(new Request('http://host/api/delegated-tool-calls', {
    method: 'POST', headers: { authorization: `Bearer ${unknownToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ runId: unknown.runId, toolUseId: 'one', toolId: 'site.action', input: {} }),
  }));
  expect(refused.status).toBe(403);
  expect(onConfirm).toHaveBeenCalledTimes(1);
  expect(remote.execute).not.toHaveBeenCalled();
  await finish(make.mock.calls[0]![0].lifecycle, reviewed.runId);
  await finish(make.mock.calls[0]![0].lifecycle, unknown.runId);
  await host.close({});
  expect(release).toHaveBeenCalledTimes(2);
});
