import type { CatalogStoreFactory } from './ports.js';

/** Independent snapshots for small catalogs. Rank by matched substrings in ID and description,
 * with ties in registration order. No storage or provider dependency.
 * @complexity Linear scan of entry text per term, then O(h log h) to rank h matching entries. */
export function createMemoryCatalogStoreFactory(
  _required: Record<string, never>, _optional: Record<string, never> = {},
): CatalogStoreFactory {
  return {
    create({ entries }, _optional = {}) {
      const rows = entries.map(entry => ({
        entry: { ...entry },
        searchText: `${entry.id} ${entry.description}`.toLowerCase(),
      }));
      return {
        search({ query }, { limit = 10 } = {}) {
          const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
          const hits = rows.flatMap(({ entry, searchText }) => {
            const score = terms.length === 0 ? 1 : terms.filter(term => searchText.includes(term)).length;
            if (score === 0) return [];
            const { inputSchema: _schema, ...hit } = entry;
            return [{ ...hit, score }];
          });
          return hits.sort((a, b) => b.score - a.score).slice(0, limit);
        },
        describe({ id }, _optional = {}) {
          return rows.find(({ entry }) => entry.id === id)?.entry ?? null;
        },
      };
    },
  };
}
