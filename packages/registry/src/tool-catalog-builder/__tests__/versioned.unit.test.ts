import { describe, expect, it, vi } from 'vitest';
import { createToolRegistry } from '@jini-ai/core';
import { createVersionedToolCatalog, toolRegistryCatalogSource } from '../versioned.js';

function memorySource(_required: Record<string, never>) {
  const state = { revision: 1, ids: ['alpha'] as string[] };
  const list = vi.fn(() => state.ids.map((id) => ({ id })));
  return { state, list, source: { revision: () => state.revision, list } };
}

describe('createVersionedToolCatalog', () => {
  it('builds once per scope while the revision holds', () => {
    const { source, list } = memorySource({});
    const build = vi.fn(({ descriptors }: { descriptors: readonly { id: string }[] }) => descriptors.map(({ id }) => id));
    const catalogs = createVersionedToolCatalog({ source, build });
    expect(catalogs.snapshot({ scope: 'p1' })).toEqual(['alpha']);
    expect(catalogs.snapshot({ scope: 'p1' })).toEqual(['alpha']);
    expect(list).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('rebuilds a scope only after the revision moves', () => {
    const { state, source } = memorySource({});
    const catalogs = createVersionedToolCatalog({ source, build: ({ descriptors }) => descriptors.map((d) => d.id) });
    catalogs.snapshot({ scope: 'p1' });
    state.ids = ['alpha', 'beta'];
    state.revision = 2;
    expect(catalogs.snapshot({ scope: 'p1' })).toEqual(['alpha', 'beta']);
    expect(catalogs.revisionFor({ scope: 'p1' })).toBe(2);
  });

  it('keeps scopes independent and evicts the least recently used', () => {
    const { source } = memorySource({});
    const catalogs = createVersionedToolCatalog({ source, build: () => ({}), maxScopes: 2 });
    catalogs.snapshot({ scope: 'a' });
    catalogs.snapshot({ scope: 'b' });
    catalogs.snapshot({ scope: 'a' });
    catalogs.snapshot({ scope: 'c' });
    expect(catalogs.revisionFor({ scope: 'a' })).toBe(1);
    expect(catalogs.revisionFor({ scope: 'b' })).toBeUndefined();
    expect(catalogs.revisionFor({ scope: 'c' })).toBe(1);
  });

  it('invalidates one scope or every scope', () => {
    const { source } = memorySource({});
    const catalogs = createVersionedToolCatalog({ source, build: () => ({}) });
    catalogs.snapshot({ scope: 'a' });
    catalogs.snapshot({ scope: 'b' });
    catalogs.invalidate({ scope: 'a' });
    expect(catalogs.revisionFor({ scope: 'a' })).toBeUndefined();
    catalogs.invalidate({});
    expect(catalogs.revisionFor({ scope: 'b' })).toBeUndefined();
  });

  it('refuses a nonsensical scope bound', () => {
    const { source } = memorySource({});
    const build = () => createVersionedToolCatalog({ source, build: () => ({}), maxScopes: -1 });
    expect(build).toThrow(RangeError);
    expect(build).toThrow(expect.objectContaining({
      message: 'maxScopes must be a non-negative safe integer', code: 'TOOL_CATALOG_INVALID_MAX_SCOPES',
    }));
  });
});

describe('toolRegistryCatalogSource', () => {
  it('follows the registry revision, so a registration invalidates a snapshot', () => {
    const registry = createToolRegistry({});
    const source = toolRegistryCatalogSource({ registry });
    expect(source.revision({})).toBe(0);
    registry.register({ descriptor: { id: 'later' }, policy: { authorize: () => 'allow' }, handler: async () => null });
    expect(source.revision({})).toBe(1);
    expect(source.list({}).map(({ id }) => id)).toEqual(['later']);
  });
});
