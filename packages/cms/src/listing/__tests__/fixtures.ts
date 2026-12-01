import type { ListingSource } from "../batch.js";

/** An in-memory {@link ListingSource} over an already-ordered array. @complexity O(limit). */
export function arrayListingSource<T>({ rows }: { rows: readonly T[] }, _optional: Record<string, never> = {}): ListingSource<T> {
  return async ({ offset, limit }) => rows.slice(offset, offset + limit);
}
