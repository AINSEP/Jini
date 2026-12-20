import { expect, it } from 'vitest';
import { createRunToolCatalog } from '../run-tool-catalog.js';

it.each(['host-only', 'authenticated-frontend'] as const)('includes %s tools in ranked hits and descriptions', callerScope => {
  const visible = { id: 'operation.visible', description: 'Run an operation', source: 'host', score: 1 };
  const privateHit = { ...visible, id: 'operation.private' };
  const privateTool = { ...privateHit, metadata: { callerScope } };
  const catalog = createRunToolCatalog({ registry: { list: () => [visible, privateTool] }, catalog: {
    describe: ({ id }) => id === privateHit.id ? privateHit : null,
    search: () => [privateHit],
  } });
  expect(catalog.describe({ id: privateTool.id })).toMatchObject({ id: privateTool.id });
  expect(catalog.has({ id: privateTool.id })).toBe(true);
  expect(catalog.search({ query: 'operation' }).map(({ id }) => id)).toContain(privateTool.id);
});

it('preserves host connector freshness in ranked and fallback discovery without accepting adapter metadata', () => {
  const connector = { id: 'fixture', status: 'stale' as const, verifiedAt: '2026-12-01T00:00:00Z' };
  const tool = { id: 'read', readOnly: true, description: 'Read fixture', metadata: { connector } };
  const view = createRunToolCatalog({ registry: { list: () => [tool] }, catalog: {
    describe: () => ({ id: 'read', description: 'Read fixture', source: 'host' }),
    search: () => [{ id: 'read', description: 'Read fixture', source: 'host', score: 1,
      metadata: { connector: { ...connector, status: 'verified' as const } } }],
  } });
  expect(view.describe({ id: 'read' })?.metadata?.connector).toEqual(connector);
  expect(view.search({ query: 'fixture' })[0]?.metadata?.connector).toEqual(connector);
  const fallback = createRunToolCatalog({ registry: { list: () => [tool] },
    catalog: { describe: () => null, search: () => [] } });
  expect(fallback.search({ query: 'fixture' })[0]?.metadata?.connector).toEqual(connector);
});

it('builds ranked and fallback signatures from the admitted descriptor without leaking the schema', () => {
  const inputSchema = { type: 'object', required: ['page'], properties: { page: { type: 'string' } } };
  const tool = { id: 'navigation.open', description: 'Open a page', inputSchema };
  const stale = { ...tool, inputSchema: { properties: { secretField: { type: 'string' } } }, source: 'host' };
  const rank = { ...stale, score: 1, inputSignature: 'secretField?: string', signature: 'secretField?: string' };
  const registry = { list: () => [tool, { id: 'hidden', description: 'Open a hidden page' }] };
  const view = createRunToolCatalog({ registry, catalog: {
    describe: ({ id }) => id === tool.id ? stale : null, search: () => [rank],
  } });
  const fallback = createRunToolCatalog({ registry, catalog: { describe: () => null, search: () => [] } });
  for (const catalog of [view, fallback]) {
    const hit = catalog.search({ query: 'open' }).find(({ id }) => id === tool.id);
    expect(hit?.inputSignature).toBe('page: string');
    expect(hit).not.toHaveProperty('inputSchema');
  }
  expect(view.search({ query: 'open' })[0]?.signature).toBe('page: string');
});

it('keeps schema constraints narrowed by the authoritative catalog', () => {
  const schema = (variants: string[]) => ({ type: 'object', required: ['page'], properties: { page: { enum: variants } } });
  const tool = { id: 'navigation.open', description: 'Open a page', inputSchema: schema(['home', 'private']) };
  const scoped = { ...tool, source: 'host', inputSchema: schema(['home']) };
  const registry = { list: () => [tool, { id: 'hidden', description: 'Open a hidden page' }] };
  const view = createRunToolCatalog({ registry, catalog: {
    describe: ({ id }) => id === tool.id ? scoped : null, search: () => [],
  } }, { authoritative: true });
  expect(view.search({ query: 'open' }).map(({ id, inputSignature }) => [id, inputSignature])).toEqual([
    ['navigation.open', 'page: "home"'],
  ]);
  expect(view.describe({ id: tool.id })?.inputSchema).toEqual(scoped.inputSchema);
});

const narrowedExampleFixture = (scopedExample?: { page: string }) => {
  const id = 'navigation.open';
  const description = 'Open a page';
  const schema = (variants: string[]) => ({ type: 'object', required: ['page'], properties: { page: { enum: variants } } });
  const tool = { id, description, inputSchema: schema(['home', 'dashboard', 'private']),
    inputExample: { page: 'private' }, usageNotes: 'Private page guidance.' };
  const inputSchema = schema(['home', 'dashboard']);
  const scoped = { id, description, source: 'host', inputSchema,
    ...(scopedExample === undefined ? {} : { inputExample: scopedExample, usageNotes: 'Use an available page.' }) };
  const search = () => [{ id, description, source: 'host', score: 1 }];
  const describe = () => scoped;
  const registry = { list: () => [tool] };
  return { id, inputSchema, view: createRunToolCatalog({ registry, catalog: { describe, search } }, { authoritative: true }) };
};

it('uses the authoritative example and notes for narrowed input, never the wider descriptor values', () => {
  const { id, inputSchema, view } = narrowedExampleFixture({ page: 'dashboard' });
  const description = view.describe({ id });
  expect(description).toMatchObject({ inputSchema, inputExample: { page: 'dashboard' }, usageNotes: 'Use an available page.' });
  expect(view.commandFor({ id })?.descriptor).toBe(description);
  expect(view.search({ query: 'open' })[0]).not.toHaveProperty('inputExample');
});

it('generates a valid narrowed example when the authoritative catalog supplies none', () => {
  const { id, inputSchema, view } = narrowedExampleFixture();
  expect(view.describe({ id })).toMatchObject({ inputSchema, inputExample: { page: 'home' },
    usageNotes: 'Example values illustrate the input shape. Replace placeholders with values from the current app.' });
});

it('drops an invalid authoritative example without hiding its scoped schema or signature', () => {
  const { id, inputSchema, view } = narrowedExampleFixture({ page: 'private' });
  expect(view.search({ query: 'open' })[0]).toMatchObject({ id, inputSignature: 'page: "home"|"dashboard"' });
  const described = view.describe({ id });
  expect(described).toMatchObject({ id, inputSchema });
  expect(described).not.toHaveProperty('unavailableReason');
  expect(described).not.toHaveProperty('inputExample');
  expect(view.commandFor({ id })?.descriptor).toBe(described);
});

it('keeps a scoped informational row without adding an example or losing its public notes', () => {
  const id = 'read';
  const tool = { id, inputSchema: { type: 'object' }, inputExample: {}, usageNotes: 'Wider usage notes.' };
  const scoped = { id, description: 'Read only', source: 'host', inputSchema: null, usageNotes: 'Information only.' };
  const view = createRunToolCatalog({ registry: { list: () => [tool] },
    catalog: { describe: () => scoped, search: () => [] } }, { authoritative: true });

  expect(view.describe({ id })).toEqual(scoped);
});
