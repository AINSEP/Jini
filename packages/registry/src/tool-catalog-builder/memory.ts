import type { CatalogStoreFactory } from './ports.js';
import { createMemoryCatalog } from '@jini-ai/core/tool-catalog-memory';

/** Independent snapshots for small catalogs. Rank by matched substrings in ID and description,
 * with ties in registration order. No storage or provider dependency.
 * @complexity Linear scan of entry text per term, then O(h log h) to rank h matching entries. */
export function createMemoryCatalogStoreFactory(
  _required: Record<string, never>, _optional: Record<string, never> = {},
): CatalogStoreFactory {
  return { create: ({ entries }) => createMemoryCatalog(entries) };
}
