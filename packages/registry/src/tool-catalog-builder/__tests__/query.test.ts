import { expect, test, vi } from 'vitest';
import { createSearchEnricher } from '@jini-ai/core/tool-catalog-memory';
import { buildToolCatalogQuery, listToolCatalogEntries } from '../index.js';
import type { ToolCatalogEntry, ToolDescriptor, CatalogStoreFactory } from '../index.js';

// Generalized source characterization: assembly/forwarding, live entries, and fold/strip boundaries.
const marker = ' — also known as: ';
const enricher = createSearchEnricher({ marker, keywords: { users_create: 'invite staff account' },
  questions: { users_create: ['How do I create a password?'] } });
const classifier = { classify: ({ id }: { id: string }) => id.split('_')[0] || 'host' };
function fixture(descriptors: ToolDescriptor[] = [
  { id: 'users_create', description: 'Creates a human operator.', inputSchema: { type: 'object' } },
  { id: 'forms_update', description: 'Updates a form.' },
]) {
  let seeded: readonly ToolCatalogEntry[] = [];
  const search = vi.fn(() => seeded.map(entry => ({ ...entry, score: 1 })));
  const storeFactory: CatalogStoreFactory = { create: vi.fn(({ entries }) => {
    seeded = entries;
    return { search, describe: ({ id }: { id: string }) => seeded.find(entry => entry.id === id) ?? null };
  }) };
  const required = { source: { list: () => descriptors }, enricher, classifier, storeFactory,
    clock: { nowMs: () => Date.parse('2026-10-01T00:00:00.000Z') } };
  return { required, search, entries: () => seeded };
}

test('seeds enriched entries and timestamp, derives sources, preserves schema and omits undeclared schema', () => {
  const f = fixture();
  const query = buildToolCatalogQuery(f.required);
  expect(f.required.storeFactory.create).toHaveBeenCalledWith({ entries: f.entries(), builtAtIso: '2026-10-01T00:00:00.000Z' });
  expect(f.entries()[0]).toMatchObject({
    description: 'Creates a human operator.',
    keywords: 'invite staff account How do I create a password?',
  });
  expect(query.describe({ id: 'users_create' })).toEqual({ id: 'users_create', source: 'users', provenance: 'first-party', description: 'Creates a human operator.', readOnly: false, sideEffects: 'unknown', inputSchema: { type: 'object' } });
  expect(query.describe({ id: 'forms_update' })).not.toHaveProperty('inputSchema');
  expect(query.describe({ id: 'missing' })).toBeNull();
});

test('search forwards query and explicit/default limits while returning authored descriptions', () => {
  const f = fixture();
  const query = buildToolCatalogQuery(f.required);
  expect(query.search({ query: 'invite' })[0]!.description).toBe('Creates a human operator.');
  expect(f.search).toHaveBeenLastCalledWith({ query: 'invite' }, { limit: 5 });
  query.search({ query: 'forms' }, { limit: 1 });
  expect(f.search).toHaveBeenLastCalledWith({ query: 'forms' }, { limit: 1 });
});

test('passes purpose into the index and shows it on named and ranked hits, with full detail on describe', () => {
  const descriptor: ToolDescriptor = {
    id: 'notes_read', purpose: 'Find a saved note.', description: 'Read the saved note and return its body.',
    metadata: { summary: 'Read this note before making an edit.', search: { names: ['find-note'] } },
  };
  const f = fixture([descriptor]);
  const query = buildToolCatalogQuery(f.required);
  expect(f.entries()[0]?.purpose).toBe(descriptor.purpose);
  expect(query.search({ query: 'find-note' })).toEqual([
    { id: descriptor.id, description: descriptor.purpose, source: 'notes', provenance: 'first-party', score: 1,
      inputSignature: 'call describe_tool for the arguments', readOnly: false, sideEffects: 'unknown' },
  ]);
  expect(query.describe({ id: descriptor.id })?.description).toBe(descriptor.description);
});

test('a hit carries the registered signature, never the schema, whatever the ranking backend returns', () => {
  const inputSchema = { type: 'object', required: ['themeId'], properties: { themeId: { type: 'string', minLength: 1 } } };
  const f = fixture([{ id: 'theme_list_files', description: 'List theme files.', inputSchema }, { id: 'no_schema', description: 'None.' }]);
  const storeFactory: CatalogStoreFactory = { create: () => ({
    search: () => [{ id: 'theme_list_files', description: 'List theme files.', source: 'theme', score: 1, inputSchema },
      { id: 'no_schema', description: 'None.', source: 'none', score: 1 }],
    describe: () => null,
  }) };
  const [hit, bare] = buildToolCatalogQuery({ ...f.required, storeFactory }).search({ query: 'list theme files' });
  expect(hit).toMatchObject({ id: 'theme_list_files', signature: 'themeId: string', inputSignature: 'themeId: string' });
  expect(hit).not.toHaveProperty('inputSchema');
  expect(bare).not.toHaveProperty('signature');
  expect(bare?.inputSignature).toBe('call describe_tool for the arguments');
});

test('keyword and question folds can be independently disabled', () => {
  const f = fixture();
  buildToolCatalogQuery(f.required, { includeDoc2query: false });
  expect(f.entries()[0]).toMatchObject({ description: 'Creates a human operator.', keywords: 'invite staff account' });
  buildToolCatalogQuery(f.required, { includeSearchKeywords: false });
  expect(f.entries()[0]!.description).toBe('Creates a human operator.');
  expect(f.entries()[0]).not.toHaveProperty('keywords');
});

test('live entries agree with describe, strip already-folded text and see later registrations', () => {
  const descriptors: ToolDescriptor[] = [{ id: 'items_read', description: `Reads items.${marker}assets` }];
  const f = fixture(descriptors);
  const query = buildToolCatalogQuery(f.required);
  expect(listToolCatalogEntries(f.required)).toEqual([{ id: 'items_read', source: 'items', provenance: 'first-party', description: 'Reads items.' }]);
  expect(query.describe({ id: 'items_read' })).toEqual({ id: 'items_read', source: 'items', provenance: 'first-party', description: 'Reads items.', readOnly: false, sideEffects: 'unknown' });
  descriptors.push({ id: 'media_list' });
  expect(listToolCatalogEntries(f.required).at(-1)).toEqual({ id: 'media_list', source: 'media', provenance: 'first-party', description: '' });
  expect(query.describe({ id: 'media_list' })).toBeNull();
});

test('missing descriptions remain empty even for an enriched ID; orphan fallback is host supplied', () => {
  const f = fixture([{ id: 'users_create' }, { id: '_orphan' }]);
  const query = buildToolCatalogQuery(f.required);
  expect(query.describe({ id: 'users_create' })!.description).toBe('');
  expect(query.describe({ id: '_orphan' })!.source).toBe('host');
});

test('empty source seeds an empty snapshot', () => {
  const f = fixture([]);
  const query = buildToolCatalogQuery(f.required);
  expect(query.search({ query: 'anything' })).toEqual([]);
  expect(query.describe({ id: 'anything' })).toBeNull();
});

test('duplicate IDs reject before allocating the search backend and invalid limits never reach it', () => {
  const f = fixture([{ id: 'same' }, { id: 'same' }]);
  expect(() => buildToolCatalogQuery(f.required)).toThrow(expect.objectContaining({
    message: 'catalog tool IDs must be unique', code: 'TOOL_CATALOG_DUPLICATE_ID',
  }));
  expect(f.required.storeFactory.create).not.toHaveBeenCalled();
  const valid = fixture();
  const query = buildToolCatalogQuery(valid.required);
  const search = () => query.search({ query: '' }, { limit: -1 });
  expect(search).toThrow(RangeError);
  expect(search).toThrow(expect.objectContaining({
    message: 'catalog limit must be a nonnegative integer', code: 'TOOL_CATALOG_INVALID_LIMIT',
  }));
  expect(valid.search).not.toHaveBeenCalled();
});

test('enricher preserves untouched descriptions and rejects unusable host policies', () => {
  expect(enricher.indexedDescription({ id: 'bare', description: 'Plain' }, { includeDoc2query: true })).toBe('Plain');
  expect(enricher.authoredDescription({ description: 'Plain' })).toBe('Plain');
  expect(() => createSearchEnricher({ marker: '', keywords: {}, questions: {} })).toThrow('marker');
});

test('search and describe project validated readOnly and sideEffects even when the store drops them', () => {
  const f = fixture([
    { id: 'page.find_elements', readOnly: true, sideEffects: 'none' },
    { id: 'page.fill', readOnly: false, sideEffects: 'mutates-durable-state' },
    { id: 'unclassified' },
  ]);
  const query = buildToolCatalogQuery(f.required);
  const expected = [
    { id: 'page.find_elements', readOnly: true, sideEffects: 'none' },
    { id: 'page.fill', readOnly: false, sideEffects: 'mutates-durable-state' },
    { id: 'unclassified', readOnly: false, sideEffects: 'unknown' },
  ];
  expect(query.search({ query: 'page' })).toMatchObject(expected);
  for (const entry of expected) expect(query.describe({ id: entry.id })).toMatchObject(entry);
});

test('a backend hit outside this snapshot still never leaks indexed keywords as its description', () => {
  // A host-owned store may carry rows this build did not seed (e.g. a persistent index rebound late).
  const stale = { id: 'legacy_tool', source: 'legacy', description: `Old tool.${marker}secret synonym list`, score: 1 };
  const storeFactory: CatalogStoreFactory = { create: () => ({ search: () => [stale], describe: ({ id }) => (id === stale.id ? stale : null) }) };
  const query = buildToolCatalogQuery({ ...fixture().required, storeFactory });
  expect(query.search({ query: 'old' })).toEqual([{ ...stale, description: 'Old tool.', inputSignature: 'call describe_tool for the arguments' }]);
  expect(query.describe({ id: 'legacy_tool' })?.description).toBe('Old tool.');
});
