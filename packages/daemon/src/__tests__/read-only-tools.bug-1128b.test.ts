import { expect, test } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import type { ToolCatalogQuery } from '../http/tool-catalog.js';
import { constrainPrincipalToReadOnlyTools, filterReadOnlyToolCatalog } from '../read-only-tools.js';

test('BUG Q-JB01-13: a retired search hit does not crowd out a live read-only tool', () => {
  const registry = createToolRegistry({});
  registry.register({ descriptor: { id: 'read_status', readOnly: true }, policy: { authorize: () => 'allow' }, handler: async () => null });
  const hits = [
    { id: 'retired_status', description: 'status', source: 'test', score: 2 },
    { id: 'read_status', description: 'status', source: 'test', score: 1 },
  ];
  // The index still holds one descriptor from before the live registry changed.
  const catalog: ToolCatalogQuery = {
    search: ({ query }, { limit = 10 } = {}) => hits.filter(hit => hit.description === query).slice(0, limit),
    describe: ({ id }) => hits.find(hit => hit.id === id) ?? null,
  };
  const principal = constrainPrincipalToReadOnlyTools({ principal: { id: 'reader' } });
  const view = filterReadOnlyToolCatalog({ principal, registry, catalog });

  expect(view.search({ query: 'status' }, { limit: 1 }).map(hit => hit.id)).toEqual(['read_status']);
});
