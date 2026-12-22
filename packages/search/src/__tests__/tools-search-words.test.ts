import { toolMetadata } from '@jini-ai/core/tool-metadata/search';
import { expect, it } from 'vitest';
import { buildSearchToolRegistrations, type SearchToolDeps } from '../tools.js';

it('keeps every shared-table search word on the registered search tools', () => {
  // Registration reads only declarations; no port is called until a handler runs.
  const registrations = buildSearchToolRegistrations({ registry: {} } as unknown as SearchToolDeps);
  const byId = new Map(registrations.map(({ descriptor }) => [descriptor.id, descriptor]));
  for (const [id, shared] of Object.entries(toolMetadata)) {
    const words = new Set(byId.get(id)?.metadata?.search?.keywords?.split(' '));
    expect(shared.search.keywords.split(' ').filter(word => !words.has(word)), id).toEqual([]);
  }
});
