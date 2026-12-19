import type { ToolSearchEngine } from '@jini-ai/core/tool-search-ranker';
import type { CatalogStoreFactory } from './ports.js';
import { createMemoryCatalog } from '@jini-ai/core/tool-catalog-memory';

/** Independent in-memory snapshots, ranked by the shared `@jini-ai/core/tool-search-ranker` over id,
 * purpose, description, keywords and usage notes, with ties in registration order — the same order the
 * SQLite store gives. `engine` swaps the scoring engine. No storage or provider dependency.
 * @complexity Index built once per snapshot; a search visits entries sharing a query term, then
 * O(h log h) to rank h hits. */
export function createMemoryCatalogStoreFactory(
  _required: Record<string, never>, { engine }: { engine?: ToolSearchEngine | undefined } = {},
): CatalogStoreFactory {
  return { create: ({ entries }) => createMemoryCatalog(entries, { engine }) };
}
