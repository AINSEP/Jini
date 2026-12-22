import { describe, expect, it, vi } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { createInMemoryServer, denyAllOrigins } from '@jini-ai/core/contracts/server/testing';
import { createToolExecutor } from '../../tool-executor.js';
import { createRouteTestErrors, fakeDaemonRouteHost } from './fakes/route-host.js';
import { describeRoutes } from '../route-table.js';
import {
  toolCatalogRoutes,
  toolCatalogDescribeRoute,
  toolCatalogSearchRoute,
  type ToolCatalogEntry,
  type ToolCatalogHttpDeps,
  type UnscopedToolCatalogHttpDeps,
  type ToolCatalogQuery,
  type ToolCatalogSearchHit,
} from '../tool-catalog.js';

const HITS: readonly ToolCatalogSearchHit[] = [
  { id: 'page.navigate', description: 'Navigate to a page.', source: 'first-party', score: 6 },
];

const ENTRY: ToolCatalogEntry = {
  id: 'page.navigate',
  description: 'Navigate to a page.',
  inputSchema: { type: 'object', properties: { pageId: { type: 'string' } } },
  source: 'first-party',
};

function makeCatalog(overrides: Partial<ToolCatalogQuery> = {}): ToolCatalogQuery {
  return {
    search: ({ query: _query }, { limit: _limit } = {}) => HITS,
    describe: ({ id }) => (id === ENTRY.id ? ENTRY : null),
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ToolCatalogQuery> = {}): UnscopedToolCatalogHttpDeps {
  return { catalog: makeCatalog(overrides), unscoped: true };
}

/** The two routes on an in-memory server (exact matching: the Express spellings are the host bridge's job). */
function serve(deps: ToolCatalogHttpDeps, { denyOrigins = false }: { denyOrigins?: boolean } = {}) {
  const host = fakeDaemonRouteHost({}, denyOrigins ? { originPolicy: denyAllOrigins } : {});
  const { server, fetch } = createInMemoryServer();
  for (const route of toolCatalogRoutes({ deps, host })) server.route(route);
  return { fetch, host };
}

it('lists the catalog routes in order, each behind the same-origin gate, and forwards search options to the port', async () => {
  const search = vi.fn(() => HITS);
  expect(describeRoutes({ routes: toolCatalogRoutes({ deps: makeDeps({ search }), host: fakeDaemonRouteHost() }) })).toEqual([
    { method: 'GET', path: '/api/tools/search', gates: ['same-origin'] },
    { method: 'GET', path: '/api/tools/:id', gates: ['same-origin'] },
    { method: 'POST', path: '/api/tools/describe-batch', gates: ['same-origin'] },
  ]);
  const response = await serve(makeDeps({ search })).fetch(new Request('http://local/api/tools/search?q=navigate&limit=3'));
  expect(search).toHaveBeenCalledWith({ query: 'navigate' }, { limit: 3 });
  expect([response.status, await response.json()]).toEqual([200, { hits: HITS }]);
});

it('describes an ordered batch through one authenticated view and returns no partial catalog', async () => {
  const describe = vi.fn(({ id }: { id: string }) => id === 'missing' ? null : { ...ENTRY, id });
  const catalogFor = vi.fn(({ request }: { request: Request }) => {
    expect(request.headers.get('authorization')).toBe('Bearer run-token');
    return makeCatalog({ describe });
  });
  const { fetch } = serve({ catalogFor });
  const request = (ids: readonly string[]) => fetch(new Request('http://local/api/tools/describe-batch', {
    method: 'POST', headers: { authorization: 'Bearer run-token', 'content-type': 'application/json' }, body: JSON.stringify({ ids }),
  }));
  const response = await request(['z', 'a', 'z']);
  const checked = { ...ENTRY, inputExample: {}, usageNotes: 'Example values illustrate the input shape. Replace placeholders with values from the current app.' };
  expect([response.status, await response.json()]).toEqual([200, { descriptors: [{ ...checked, id: 'z' }, { ...checked, id: 'a' }] }]);
  expect(catalogFor).toHaveBeenCalledTimes(1);
  expect(describe.mock.calls).toEqual([[{ id: 'z' }], [{ id: 'a' }]]);
  const missing = await request(['z', 'missing']);
  expect(missing.status).toBe(404);
  expect(await missing.json()).not.toHaveProperty('descriptors');
  const before = describe.mock.calls.length;
  expect((await request(Array.from({ length: 129 }, (_, i) => `tool-${i}`))).status).toBe(400);
  expect(describe).toHaveBeenCalledTimes(before);
});

it('returns the schema and logs once when batch and single describe see an unusable example', async () => {
  const broken = { ...ENTRY, id: 'fixture.broken', inputExample: { pageId: 17 } };
  const last = { ...ENTRY, id: 'fixture.last', inputExample: { pageId: 'last' } };
  const describe = ({ id }: { id: string }) => [ENTRY, broken, last].find(entry => entry.id === id) ?? null;
  const { fetch, host } = serve(makeDeps({ describe }));
  const response = await fetch(new Request('http://local/api/tools/describe-batch', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [ENTRY.id, broken.id, last.id] }),
  }));

  expect(response.status).toBe(200);
  const { descriptors } = await response.json() as { descriptors: ToolCatalogEntry[] };
  expect(descriptors.map(({ id }: ToolCatalogEntry) => id)).toEqual([ENTRY.id, broken.id, last.id]);
  expect(descriptors[0]).toMatchObject({ ...ENTRY, inputExample: {} });
  expect(descriptors[1]).toMatchObject({ id: broken.id, inputSchema: broken.inputSchema });
  expect(descriptors[1]).not.toHaveProperty('unavailableReason');
  expect(descriptors[1]).not.toHaveProperty('inputExample');
  expect(descriptors[2]).toEqual(last);
  const single = await fetch(new Request(`http://local/api/tools/${broken.id}`));
  expect(await single.json()).toEqual(descriptors[1]);
  expect(host.reports).toHaveLength(1);
  expect(host.reports[0]?.report.error).toMatchObject({ message: `${broken.id}: input example ignored — does not match field "/pageId"` });
});

it('reuses registry inspection for fresh catalog rows without replacing a dropped example', async () => {
  const registry = createToolRegistry({});
  const { errors, reporter, reports } = createRouteTestErrors();
  const executor = createToolExecutor({ registry }, { failureReporting: { reporter } });
  const { id, description, source } = ENTRY;
  const inputSchema = { type: 'object', required: ['pageId'], additionalProperties: false,
    properties: { pageId: { enum: ['sample'] } } };
  registry.register({ descriptor: { id, inputSchema, inputExample: { pageId: 17 } },
    policy: { authorize: () => 'allow' }, handler: async () => 'opened' });
  const [registeredDescriptor] = registry.list({});
  const deps = makeDeps({ describe: () => ({ id, description, source, inputSchema: structuredClone(inputSchema), registeredDescriptor: registeredDescriptor! }) });
  const host = fakeDaemonRouteHost();
  const { server, fetch } = createInMemoryServer();
  for (const route of toolCatalogRoutes({ deps, host: { ...host, context: { ...host.context, errors } } })) server.route(route);

  const single = await fetch(new Request(`http://local/api/tools/${id}`));
  const batch = await fetch(new Request('http://local/api/tools/describe-batch', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [id] }),
  }));
  const expected = { id, source, description, inputSchema };
  expect([single.status, await single.json()]).toEqual([200, expected]);
  expect([batch.status, await batch.json()]).toEqual([200, { descriptors: [expected] }]);
  const invocation = { principal: { id: 'owner' }, run: { id: 'run' }, toolId: id };
  await expect(executor.execute({ ...invocation, input: { pageId: 17 } }, { validateCommandInput: true }))
    .resolves.toMatchObject({ status: 'failed', errorKind: 'validation' });
  await expect(executor.execute({ ...invocation, input: { pageId: 'sample' } }, { validateCommandInput: true }))
    .resolves.toMatchObject({ status: 'completed', output: 'opened' });
  expect(reports.map(({ error }) => (error as Error).message)).toEqual([`${id}: input example ignored — does not match field "/pageId"`]);
});

it('publishes a checked empty example for a registered no-input command in single and batch describe', async () => {
  const registry = createToolRegistry({});
  createToolExecutor({ registry });
  const { id, description, source } = ENTRY;
  registry.register({ descriptor: { id }, policy: { authorize: () => 'allow' }, handler: async () => null });
  const [registeredDescriptor] = registry.list({});
  const inputSchema = { type: 'object', properties: {}, additionalProperties: false };
  const { fetch } = serve(makeDeps({ describe: () => ({
    id, description, source, inputSchema, registeredDescriptor: registeredDescriptor!,
  }) }));

  const single = await fetch(new Request(`http://local/api/tools/${id}`));
  const batch = await fetch(new Request('http://local/api/tools/describe-batch', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [id] }),
  }));
  const expected = { id, description, source, inputSchema, inputExample: {} };
  expect([single.status, await single.json()]).toEqual([200, expected]);
  expect([batch.status, await batch.json()]).toEqual([200, { descriptors: [expected] }]);
});

describe('toolCatalogSearchRoute', () => {
  it('parse rejects a missing q', () => {
    const result = toolCatalogSearchRoute.parse({ body: {}, query: {}, params: {} });
    expect(result.ok).toBe(false);
  });

  it('parse rejects an empty/whitespace q', () => {
    expect(toolCatalogSearchRoute.parse({ body: {}, query: { q: '   ' }, params: {} }).ok).toBe(false);
  });

  it('parse defaults limit when omitted', () => {
    const result = toolCatalogSearchRoute.parse({ body: {}, query: { q: 'navigate' }, params: {} });
    expect(result).toEqual({ ok: true, value: { query: 'navigate', limit: 5 } });
  });

  it('parse rejects a non-numeric limit', () => {
    expect(toolCatalogSearchRoute.parse({ body: {}, query: { q: 'navigate', limit: 'abc' }, params: {} }).ok).toBe(false);
  });

  it('parse rejects a limit below 1', () => {
    expect(toolCatalogSearchRoute.parse({ body: {}, query: { q: 'navigate', limit: '0' }, params: {} }).ok).toBe(false);
  });

  it('parse clamps a limit above the max ceiling', () => {
    const result = toolCatalogSearchRoute.parse({ body: {}, query: { q: 'navigate', limit: '999' }, params: {} });
    expect(result).toEqual({ ok: true, value: { query: 'navigate', limit: 25 } });
  });

  it('handle returns the catalog search hits, unmodified', async () => {
    const deps = makeDeps();
    const result = await toolCatalogSearchRoute.handle({ input: { query: 'navigate', limit: 10 }, deps, context: deps.catalog });
    expect(result).toEqual({ ok: true, value: { hits: HITS } });
  });

  it('handle passes query and limit through to the injected search function', async () => {
    let seen: [string, number | undefined] | undefined;
    const deps = makeDeps({ search: ({ query: q }, { limit: l } = {}) => { seen = [q, l]; return []; } });
    await toolCatalogSearchRoute.handle({ input: { query: 'fill form', limit: 3 }, deps, context: deps.catalog });
    expect(seen).toEqual(['fill form', 3]);
  });
});

describe('toolCatalogDescribeRoute', () => {
  it('parse rejects a missing id', () => {
    expect(toolCatalogDescribeRoute.parse({ body: {}, query: {}, params: {} }).ok).toBe(false);
  });

  it('parse extracts id from params', () => {
    const result = toolCatalogDescribeRoute.parse({ body: {}, query: {}, params: { id: 'page.navigate' } });
    expect(result).toEqual({ ok: true, value: { id: 'page.navigate' } });
  });

  it('handle returns the full entry, including inputSchema, for a known id', async () => {
    const deps = makeDeps();
    const result = await toolCatalogDescribeRoute.handle({ input: { id: 'page.navigate' }, deps, context: deps.catalog });
    expect(result).toEqual({ ok: true, value: ENTRY });
  });

  // Pins the 2026-07-29 behavior correction: an unknown tool id is NOT_FOUND (404), not the
  // VALIDATION_FAILED (400) this route answered when it reached for `validationError`. The three
  // sibling families with the same case (memory/routines/media) all answer 404, and a caller has to
  // be able to tell "your request was malformed" apart from "that tool does not exist".
  it('handle reports an unknown id as NOT_FOUND, not a validation failure', async () => {
    const deps = makeDeps();
    const result = await toolCatalogDescribeRoute.handle({ input: { id: 'no.such.tool' }, deps, context: deps.catalog });
    expect(result).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'no catalog entry for tool id "no.such.tool"' },
    });
  });
});

describe('toolCatalogRoutes — answers a client sees', () => {
  const get = async (deps: ToolCatalogHttpDeps, path: string, options: { denyOrigins?: boolean } = {}) =>
    serve(deps, options).fetch(new Request(`http://local${path}`));

  it('serves GET /api/tools/search, ranked hits only', async () => {
    const response = await get(makeDeps(), '/api/tools/search?q=navigate');
    expect([response.status, await response.json()]).toEqual([200, { hits: HITS }]);
  });

  it('serves GET /api/tools/:id, including inputSchema', async () => {
    const response = await get(makeDeps(), '/api/tools/page.navigate');
    expect([response.status, await response.json()]).toEqual([200, ENTRY]);
  });

  it('describes a schema-less catalog row with a closed empty schema', async () => {
    const { inputSchema: _omitted, ...row } = ENTRY;
    const response = await get(makeDeps({ describe: () => row }), '/api/tools/page.navigate');
    expect([response.status, await response.json()]).toEqual([200, {
      ...row, inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }]);
  });

  it('describes a retired-tool pointer without inventing an input schema', async () => {
    const pointer = { id: 'old.navigate', source: 'guidance', description: 'Use page.navigate.', targetToolIds: ['page.navigate'] };
    const response = await get(makeDeps({ describe: () => pointer }), '/api/tools/old.navigate');
    expect([response.status, await response.json()]).toEqual([200, pointer]);
  });

  // The status code an HTTP caller (and `@jini-ai/mcp`'s `describe_tool`, which proxies this exact route) observes.
  it('answers 404 for an unknown tool id', async () => {
    const response = await get(makeDeps(), '/api/tools/no.such.tool');
    expect([response.status, await response.json()]).toEqual([404, { error: { code: 'NOT_FOUND', message: 'no catalog entry for tool id "no.such.tool"' } }]);
  });

  // A malformed request is still 400 — the correction narrowed the not-found case only.
  it('still answers 400 for a malformed search request', async () => {
    expect((await get(makeDeps(), '/api/tools/search?q=')).status).toBe(400);
  });

  it('rejects a cross-origin request with 403 before consulting the catalog', async () => {
    let consulted = false;
    const response = await get(makeDeps({ describe: ({ id }) => { consulted = true; return id === ENTRY.id ? ENTRY : null; } }), '/api/tools/page.navigate', { denyOrigins: true });
    expect([response.status, consulted]).toEqual([403, false]);
  });
});
