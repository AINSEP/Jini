import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { createSqliteCatalogStoreFactory } from '../tool-catalog-builder/sqlite.js';
import { buildToolCatalogQuery, createLiveToolCatalogQuery } from '../tool-catalog-builder/query.js';
import { createSearchEnricher, createPrefixSourceClassifier } from '../tool-catalog-builder/search-enricher.js';

describe('tool catalog object arguments and unchanged behavior', () => {
  it('rejects an invalid build timestamp before creating any tables', () => {
    const db = new Database(':memory:');
    try {
      const factory = createSqliteCatalogStoreFactory({ db });
      expect(() => factory.create({ entries: [], builtAtIso: 'invalid' })).toThrow('catalog build timestamp must be valid');
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'tool_catalog%'").all()).toEqual([]);
    } finally { db.close(); }
  });

  it('merges the builder with SQLite without exposing indexed vocabulary and supports rebinding', () => {
    const db = new Database(':memory:');
    try {
      const source = { list: () => [{ id: 'page.edit', description: 'Edit pages', inputSchema: { type: 'object' } }] };
      const query = buildToolCatalogQuery({ source,
        storeFactory: createSqliteCatalogStoreFactory({ db }),
        enricher: createSearchEnricher({ marker: '\nVocabulary: ', keywords: { 'page.edit': 'revise' }, questions: {} }),
        classifier: createPrefixSourceClassifier({ separator: '.', fallbackSource: 'host' }),
        clock: { nowMs: () => Date.parse('2026-10-02T00:00:00.000Z') },
      });
      expect(query.search({ query: 'revise' })).toEqual([expect.objectContaining({ id: 'page.edit', description: 'Edit pages', source: 'page' })]);
      expect(query.describe({ id: 'page.edit' })).toMatchObject({ inputSchema: { type: 'object' } });
      expect(db.prepare('SELECT updated_at FROM tool_catalog').get()).toEqual({ updated_at: Date.parse('2026-10-02T00:00:00.000Z') });
      const live = createLiveToolCatalogQuery({ initial: query });
      live.rebind({ next: { search: () => [], describe: () => null } });
      expect(live.query.search({ query: 'revise' })).toEqual([]);
    } finally { db.close(); }
  });
});
