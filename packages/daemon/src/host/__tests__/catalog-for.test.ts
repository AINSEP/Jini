import { createToolRegistry, type ToolDescriptor } from '@jini-ai/core';
import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { expect, it, vi } from 'vitest';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import type { ToolCatalogQuery } from '../../http/tool-catalog.js';
import { createToolExecutor } from '../../tool-executor.js';
import { createRunToolViews, type RunToolCatalogFor } from '../index.js';
import { boot, credential, finish, fixture, gate, stubExecutor } from './fixture.js';

const principal = { id: 'owner' };
const descriptor = (id: string): ToolDescriptor => ({ id, description: id, inputSchema: { type: 'object' }, readOnly: true });

function catalogForIds(ids: readonly string[]): ToolCatalogQuery {
  return {
    search: () => ids.map(id => ({ id, description: id, source: 'scoped', score: 1 })),
    describe: ({ id }) => ids.includes(id) ? { ...descriptor(id), description: id, source: 'scoped' } : null,
  };
}

function setup(catalogFor: RunToolCatalogFor<string>) {
  const localRegistry = createToolRegistry({});
  const handler = vi.fn(async () => 'allowed');
  for (const id of ['public', 'private', 'denied']) {
    localRegistry.register({ descriptor: descriptor(id), policy: { authorize: () => id === 'denied' ? 'deny' : 'allow' }, handler });
  }
  const catalog = vi.fn(() => catalogForIds(['public', 'private', 'denied']));
  const localExecutor = createToolExecutor({ registry: localRegistry });
  const views = createRunToolViews({ localRegistry, localExecutor, catalog, catalogFor });
  return { views, handler, catalog };
}

const call = (runId: string, toolId: string) => ({ principal, run: { id: runId }, toolId, input: {} });

it('uses one authoritative catalog for search, describe and execution across runs of one principal', async () => {
  const catalogFor = vi.fn<RunToolCatalogFor<string>>(({ scope }) => catalogForIds(scope === 'a' ? ['public'] : ['public', 'private', 'denied', 'foreign']));
  const f = setup(catalogFor);
  try {
    await Promise.all(['a', 'b'].map(runId => f.views.prepare({ runId, scope: runId, principal })));
    const a = f.views.get({ runId: 'a' })!;
    const b = f.views.get({ runId: 'b' })!;
    expect(catalogFor.mock.calls.map(([args]) => ({ runId: args.runId, principal: args.principal, scope: args.scope })))
      .toEqual([{ runId: 'a', principal, scope: 'a' }, { runId: 'b', principal, scope: 'b' }]);
    expect(catalogFor.mock.calls[0]![0].registry.list({}).map(tool => tool.id)).toEqual(['public', 'private', 'denied']);
    expect(f.catalog).not.toHaveBeenCalled();
    expect(a.catalog!.search({ query: 'private' })).toEqual([{
      id: 'public', description: 'public', source: 'scoped', score: 1, inputSignature: 'call describe_tool for the arguments',
    }]);
    expect(a.catalog!.describe({ id: 'private' })).toBeNull();
    expect(a.registry.has({ toolId: 'private' })).toBe(false);
    expect(b.catalog!.describe({ id: 'private' })).toMatchObject(descriptor('private'));
    expect(b.catalog!.search({ query: 'private' }).map(hit => hit.id)).toEqual(['public', 'private', 'denied']);
    expect(b.catalog!.describe({ id: 'foreign' })).toBeNull();
    await expect(f.views.executor.execute(call('a', 'private'))).rejects.toThrow('not available');
    expect(await f.views.executor.execute(call('b', 'private'))).toMatchObject({ status: 'completed', output: 'allowed' });
    expect(await f.views.executor.execute(call('b', 'denied'))).toMatchObject({ status: 'denied' });
    expect(f.handler).toHaveBeenCalledTimes(1);
  } finally { await f.views.close({}); }
});

it('keeps an empty scoped catalog empty even when fallback text matches every descriptor', async () => {
  const f = setup(() => catalogForIds([]));
  try {
    await f.views.prepare({ runId: 'a', scope: null, principal });
    const view = f.views.get({ runId: 'a' })!;
    expect(view.catalog!.search({ query: 'private' })).toEqual([]);
    expect(view.catalog!.describe({ id: 'private' })).toBeNull();
    expect(view.registry.list({})).toEqual([]);
    await expect(view.executor.execute(call('a', 'public'))).rejects.toThrow(/^This tool is not available for this run\.$/);
    expect(f.handler).not.toHaveBeenCalled();
  } finally { await f.views.close({}); }
});

it('filters stale search hits and guidance that targets a hidden tool', async () => {
  const source = catalogForIds(['public']);
  const scoped: ToolCatalogQuery = {
    search: () => ['private', 'mixed', 'allowed'].map(id => ({ id, description: id, source: 'scoped', score: 1 })),
    describe: ({ id }) => ['mixed', 'allowed'].includes(id)
      ? { id, description: id, source: 'guidance', targetToolIds: id === 'mixed' ? ['public', 'private'] : ['public'] }
      : source.describe({ id }),
  };
  const f = setup(() => scoped);
  try {
    await f.views.prepare({ runId: 'a', scope: 'a', principal });
    const catalog = f.views.get({ runId: 'a' })!.catalog!;
    expect(catalog.search({ query: 'unmatched' }).map(hit => hit.id)).toEqual(['allowed']);
    expect(catalog.describe({ id: 'mixed' })).toBeNull();
    expect(catalog.describe({ id: 'allowed' })).toEqual({ id: 'allowed', description: 'allowed', source: 'guidance', targetToolIds: ['public'] });
  } finally { await f.views.close({}); }
});

it('applies catalogFor to merged remote descriptors without granting access to omitted remote tools', async () => {
  const localRegistry = createToolRegistry({});
  const localExecutor = createToolExecutor({ registry: localRegistry });
  const execute = vi.fn<typeof localExecutor.execute>(async () => ({ executionId: 'remote', status: 'completed', output: 'remote' }));
  const catalogFor = vi.fn<RunToolCatalogFor<string>>(({ registry }) => {
    expect(registry.list({}).map(tool => tool.id)).toEqual(['remote.allowed', 'remote.hidden']);
    return catalogForIds(['remote.allowed']);
  });
  const release = vi.fn();
  const views = createRunToolViews({ localRegistry, localExecutor, catalogFor,
    prepareRun: () => ({ descriptors: [descriptor('remote.allowed'), descriptor('remote.hidden')], executor: { ...localExecutor, execute }, release }),
  });
  try {
    await views.prepare({ runId: 'a', scope: 'a', principal });
    const view = views.get({ runId: 'a' })!;
    expect(view.catalog!.describe({ id: 'remote.hidden' })).toBeNull();
    expect(view.catalog!.search({ query: 'remote.hidden' }).map(hit => hit.id)).toEqual(['remote.allowed']);
    await expect(view.executor.execute(call('a', 'remote.hidden'))).rejects.toThrow('not available');
    expect(await view.executor.execute(call('a', 'remote.allowed'))).toMatchObject({ status: 'completed', output: 'remote' });
    expect(execute).toHaveBeenCalledTimes(1);
  } finally { await views.close({}); }
  expect(release).toHaveBeenCalledTimes(1);
});

it('releases prepared remote tools if the scoped catalog fails instead of using the default catalog', async () => {
  const localRegistry = createToolRegistry({});
  const localExecutor = createToolExecutor({ registry: localRegistry });
  const release = vi.fn();
  const catalog = vi.fn(() => catalogForIds(['remote']));
  const views = createRunToolViews({ localRegistry, localExecutor, catalog,
    prepareRun: () => ({ descriptors: [descriptor('remote')], executor: localExecutor, release }),
    catalogFor: async () => { throw new Error('scope unavailable'); },
  });
  await expect(views.prepare({ runId: 'a', scope: null, principal })).rejects.toThrow('scope unavailable');
  expect(views.get({ runId: 'a' })).toBeUndefined();
  expect(release).toHaveBeenCalledTimes(1);
  expect(catalog).not.toHaveBeenCalled();
  await views.close({});
});

it('cannot publish a view when asynchronous catalog preparation completes after shutdown', async () => {
  const entered = gate();
  const held = gate();
  const f = setup(async () => { entered.release(); await held.promise; return catalogForIds(['private']); });
  const pending = expect(f.views.prepare({ runId: 'a', scope: 'a', principal })).rejects.toThrow('released');
  await entered.promise;
  await f.views.close({});
  held.release();
  await pending;
  expect(f.views.get({ runId: 'a' })).toBeUndefined();
});

async function bridgeFixture(unavailableReason?: string) {
  const f = fixture();
  const server = createInMemoryServer();
  f.required.app = { prepare: async () => ({ routeHost: fakeDaemonRouteHost(),
    mount: ({ routes }) => routes.forEach(route => server.server.route(route)), listen: f.app.listen }) };
  const catalogFor = vi.fn<NonNullable<typeof f.required.tools.catalogFor>>(({ scope, registry }) => ({
    search: () => scope?.name === 'b' ? [{ id: 'scope_probe', description: 'Report scope', source: 'scoped', score: 1 }] : [],
    describe: ({ id }) => scope?.name === 'b' && id === 'scope_probe'
      ? { ...registry.list({}).find(tool => tool.id === id)!, id, description: 'Report scope', source: 'scoped',
        ...(unavailableReason === undefined ? {} : { unavailableReason }) } : null,
  }));
  f.required.tools.catalogFor = catalogFor;
  const make = stubExecutor();
  const host = await boot(f.required, { makeAgentExecutor: make });
  const a = await host.startTurn({ agentId: 'agent-a', prompt: 'a' }, { scope: { name: 'a' } });
  const b = await host.startTurn({ agentId: 'agent-a', prompt: 'b' }, { scope: { name: 'b' } });
  const headers = async (runId: string) => ({ authorization: `Bearer ${await credential(make)({ runId })}` });
  const close = async () => {
    await Promise.all([a, b].map(({ runId }) => finish(make.mock.calls[0]![0].lifecycle, runId)));
    await host.close({});
  };
  return { ...f, host, a, b, catalogFor, make, headers, close, fetch: server.fetch };
}

it('resolves discovery from the bearer run and captured scope, ignoring forged identity and scope claims', async () => {
  const f = await bridgeFixture();
  try {
    const claims = { 'x-run-id': f.b.runId, 'x-principal-id': 'foreign', 'x-scope': 'b' };
    const aHeaders = { ...await f.headers(f.a.runId), ...claims };
    const hidden = await f.fetch(new Request(`http://host/api/tools/scope_probe?runId=${f.b.runId}&scope=b`, { headers: aHeaders }));
    expect(hidden.status).toBe(404);
    const search = await f.fetch(new Request('http://host/api/tools/search?q=scope_probe', { headers: aHeaders }));
    expect(await search.json()).toEqual({ hits: [] });
    const blocked = await f.fetch(new Request('http://host/api/delegated-tool-calls', { method: 'POST',
      headers: { ...aHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ runId: f.a.runId, toolUseId: 'hidden', toolId: 'scope_probe', input: {} }) }));
    expect(blocked.status).toBe(404);
    expect(f.handler).not.toHaveBeenCalled();
    const bHeaders = await f.headers(f.b.runId);
    const visible = await f.fetch(new Request('http://host/api/tools/scope_probe', { headers: bHeaders }));
    expect(visible.status).toBe(200);
    expect(await visible.json()).toMatchObject({ id: 'scope_probe', inputSchema: { type: 'object' } });
    const found = await f.fetch(new Request('http://host/api/tools/search?q=scope_probe', { headers: bHeaders }));
    expect(await found.json()).toMatchObject({ hits: [{ id: 'scope_probe' }] });
    const allowed = await f.fetch(new Request('http://host/api/delegated-tool-calls', { method: 'POST',
      headers: { ...bHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ runId: f.b.runId, toolUseId: 'visible', toolId: 'scope_probe', input: {} }) }));
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ result: { status: 'completed', output: { principal: 'owner', scope: { name: 'b' } } } });
    expect(f.catalogFor.mock.calls.map(([args]) => ({ runId: args.runId, principal: args.principal, scope: args.scope })))
      .toEqual([{ runId: f.a.runId, principal, scope: { name: 'a' } }, { runId: f.b.runId, principal, scope: { name: 'b' } }]);
    const missing = await f.fetch(new Request('http://host/api/tools/scope_probe'));
    const forged = await f.fetch(new Request('http://host/api/tools/scope_probe', { headers: { authorization: 'Bearer forged' } }));
    expect(missing.status).toBe(401);
    expect(forged.status).toBe(401);
  } finally { await f.close(); }
});

it('revokes scoped search and describe after the owning run ends', async () => {
  const f = await bridgeFixture();
  try {
    const headers = await f.headers(f.b.runId);
    await finish(f.make.mock.calls[0]![0].lifecycle, f.b.runId);
    for (const path of ['/api/tools/search?q=scope_probe', '/api/tools/scope_probe']) {
      const response = await f.fetch(new Request(`http://host${path}`, { headers }));
      expect(response.status).toBe(401);
    }
    expect(f.catalogFor).toHaveBeenCalledTimes(2);
  } finally { await f.close(); }
});

it('reports availability status on scoped gateways and runs valid calls', async () => {
  const unavailableReason = 'Workspace connection is offline.';
  const f = await bridgeFixture(unavailableReason);
  try {
    const headers = { ...await f.headers(f.b.runId), 'content-type': 'application/json' };
    const search = await f.fetch(new Request('http://host/api/tools/search?q=scope_probe', { headers }));
    expect(await search.json()).toMatchObject({ hits: [{ id: 'scope_probe', unavailableReason }] });
    const post = (path: string, body: unknown) => new Request('http://host/api/' + path,
      { method: 'POST', headers, body: JSON.stringify(body) });
    const describe = await f.fetch(new Request('http://host/api/tools/scope_probe', { headers }));
    expect(await describe.json()).toMatchObject({ id: 'scope_probe', unavailableReason });
    const batch = await f.fetch(post('tools/describe-batch', { ids: ['scope_probe'] }));
    expect(await batch.json()).toMatchObject({ descriptors: [{ id: 'scope_probe', unavailableReason }] });
    const result = await f.fetch(post('delegated-tool-calls', {
      runId: f.b.runId, toolUseId: 'probe', toolId: 'scope_probe', input: {},
    }));
    expect(await result.json()).toMatchObject({ result: { status: 'completed' } });
    expect(f.handler).toHaveBeenCalledOnce();
  } finally { await f.close(); }
});

it('rejects a mismatched scoped row and cannot recreate it through local fallback search', async () => {
  const f = setup(() => ({ search: () => [], describe: () => ({ id: 'foreign', description: 'Not ours', source: 'other' }) }));
  try {
    await f.views.prepare({ runId: 'a', scope: 'a', principal });
    const view = f.views.get({ runId: 'a' })!;
    expect(view.catalog!.search({ query: 'public' })).toEqual([]);
    expect(view.catalog!.describe({ id: 'public' })).toBeNull();
    await expect(view.executor.execute(call('a', 'public'))).rejects.toThrow(/^This tool is not available for this run\.$/);
    expect(f.handler).not.toHaveBeenCalled();
  } finally { await f.views.close({}); }
});

it('lists remote tools with status and lets their executor handle valid calls', async () => {
  const localRegistry = createToolRegistry({});
  const localExecutor = createToolExecutor({ registry: localRegistry });
  const execute = vi.fn<typeof localExecutor.execute>(async () => ({ executionId: 'remote', status: 'completed', output: 'remote' }));
  const views = createRunToolViews({ localRegistry, localExecutor, prepareRun: () => ({
    descriptors: [{ ...descriptor('remote.frontend'), metadata: { callerScope: 'authenticated-frontend' } },
      descriptor('remote.blocked'), { ...descriptor('remote.disabled'), unavailableReason: 'offline' }],
    executor: { ...localExecutor, execute }, release: async () => {},
  }), catalogFor: () => ({ search: () => [], describe: ({ id }) => ({
    ...descriptor(id), description: id, source: 'scoped', ...(id === 'remote.blocked' ? { unavailableReason: '' } : {}),
  }) }) });
  try {
    await views.prepare({ runId: 'a', scope: null, principal });
    const view = views.get({ runId: 'a' })!;
    expect(view.registry.list({}).map(tool => tool.id)).toEqual(['remote.frontend', 'remote.blocked', 'remote.disabled']);
    for (const [id, unavailableReason] of [['remote.blocked', ''], ['remote.disabled', 'offline']] as const) {
      expect(view.catalog!.describe({ id })).toMatchObject({ id, unavailableReason });
      expect(view.catalog!.search({ query: id })).toEqual([expect.objectContaining({ id, unavailableReason })]);
      await expect(views.executor.execute(call('a', id))).resolves.toMatchObject({ output: 'remote' });
    }
    expect(view.catalog!.describe({ id: 'remote.frontend' })).toMatchObject({ id: 'remote.frontend' });
    await expect(views.executor.execute(call('a', 'remote.frontend'))).resolves.toMatchObject({ output: 'remote' });
    expect(execute).toHaveBeenCalledTimes(3);
  } finally { await views.close({}); }
});
