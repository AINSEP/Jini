import { expect, it } from 'vitest';
import { createRunToolCatalog } from '../run-tool-catalog.js';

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
