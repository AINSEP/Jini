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
