import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { createMemoryCatalogStoreFactory } from '../tool-catalog-builder/memory.js';
import { createSqliteCatalogStoreFactory } from '../tool-catalog-builder/sqlite.js';
import { buildToolCatalogQuery } from '../tool-catalog-builder/query.js';
import { createSearchEnricher } from '@jini-ai/core/tool-catalog-memory';

describe('tool catalog object arguments and unchanged behavior', () => {
  it('rejects an invalid build timestamp before creating any tables', () => {
    const db = new Database(':memory:');
    try {
      const factory = createSqliteCatalogStoreFactory({ db });
      expect(() => factory.create({ entries: [], builtAtIso: 'invalid' })).toThrow(expect.objectContaining({
        message: 'catalog build timestamp must be valid',
        code: 'TOOL_CATALOG_INVALID_BUILD_TIMESTAMP',
      }));
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'tool_catalog%'").all()).toEqual([]);
    } finally { db.close(); }
  });

  it('alternates independent snapshots on one connection with memory search and describe parity', () => {
    const db = new Database(':memory:');
    try {
      const memory = createMemoryCatalogStoreFactory({});
      const firstEntry = { id: 'page.edit', source: 'host', description: 'Edit page text' };
      const secondEntry = { id: 'page.open', source: 'plugin', description: 'Open page source' };
      const firstArgs = { entries: [firstEntry], builtAtIso: '2026-10-02T00:00:00Z' };
      const secondArgs = { entries: [secondEntry], builtAtIso: '2026-10-03T00:00:00Z' };
      const first = createSqliteCatalogStoreFactory({ db }).create(firstArgs);
      const second = createSqliteCatalogStoreFactory({ db }).create(secondArgs);
      const firstMemory = memory.create(firstArgs);
      const secondMemory = memory.create(secondArgs);
      firstArgs.entries.push(secondEntry);
      // The low-level SQLite search includes a signature that the public builder adds for memory.
      const firstHits = [{ ...firstMemory.search({ query: 'page' })[0], inputSignature: 'call describe_tool for the arguments' }];
      const secondHits = [{ ...secondMemory.search({ query: 'page' })[0], inputSignature: 'call describe_tool for the arguments' }];

      expect(first.search({ query: 'page' })).toEqual(firstHits);
      expect(second.describe({ id: secondEntry.id })).toEqual(secondMemory.describe({ id: secondEntry.id }));
      expect(first.describe({ id: firstEntry.id })).toEqual(firstMemory.describe({ id: firstEntry.id }));
      expect(first.describe({ id: secondEntry.id })).toBeNull();
      expect(db.prepare('SELECT updated_at FROM tool_catalog').get()).toEqual({ updated_at: Date.parse(firstArgs.builtAtIso) });
      expect(second.search({ query: 'page' })).toEqual(secondHits);
      expect(second.describe({ id: firstEntry.id })).toBeNull();

      db.exec('BEGIN');
      expect(first.search({ query: 'page' })).toEqual(firstHits);
      db.exec('ROLLBACK');
      expect(second.search({ query: 'page' })).toEqual(secondHits);
      expect(first.search({ query: 'page' })).toEqual(firstHits);
    } finally { db.close(); }
  });

  it('reactivates a snapshot whose first seed was rolled back with the catalog tables', () => {
    const db = new Database(':memory:');
    try {
      const entry = { id: 'page.edit', source: 'host', description: 'Edit page text' };
      db.exec('BEGIN');
      const store = createSqliteCatalogStoreFactory({ db }).create({
        entries: [entry], builtAtIso: '2026-10-02T00:00:00Z',
      });
      db.exec('ROLLBACK');
      expect(store.describe({ id: entry.id })).toEqual(entry);
    } finally { db.close(); }
  });

  it('merges the builder with SQLite without exposing indexed vocabulary', () => {
    const db = new Database(':memory:');
    try {
      const source = { list: () => [{ id: 'page.edit', description: 'Edit pages', inputSchema: { type: 'object' } }] };
      const query = buildToolCatalogQuery({ source,
        storeFactory: createSqliteCatalogStoreFactory({ db }),
        enricher: createSearchEnricher({ marker: '\nVocabulary: ', keywords: { 'page.edit': 'revise' }, questions: {} }),
        classifier: { classify: ({ id }: { id: string }) => id.split('.')[0] || 'host' },
        clock: { nowMs: () => Date.parse('2026-10-02T00:00:00.000Z') },
      });
      expect(query.search({ query: 'revise' })).toEqual([expect.objectContaining({ id: 'page.edit', description: 'Edit pages', source: 'page' })]);
      expect(query.describe({ id: 'page.edit' })).toMatchObject({ inputSchema: { type: 'object' } });
      expect(db.prepare('SELECT updated_at FROM tool_catalog').get()).toEqual({ updated_at: Date.parse('2026-10-02T00:00:00.000Z') });
    } finally { db.close(); }
  });
});
