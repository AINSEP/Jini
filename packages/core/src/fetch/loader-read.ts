import type { CachedLoaderDefaults, CachedLoaderOptions } from './types.js';

/**
 * Runs `read` with a fully specified `{ key, fetch }`, or rejects with
 * a missing-fetch error when `required` (a loader's own defaults, for an argument-less
 * `load()`) carries no fetch. It rejects BEFORE `read` runs, so a misuse never enters the shared cache:
 * a failed fetch there would publish an error state to every observer of that key.
 * Shared by every `FetchQueryAdapter` so each adapter's `load` stays a single straight-line call.
 */
export function withCachedLoaderFetch<T>(
  required: CachedLoaderDefaults<T> & { read: (resolved: Pick<CachedLoaderOptions<T>, 'key' | 'fetch'>) => Promise<T> },
  _optional: Record<string, never> = {},
): Promise<T> {
  const { key, fetch, read } = required;
  if (fetch === undefined) return Promise.reject(new Error(`Cached loader for key ${JSON.stringify(key)} has no default fetch: call load({ key, fetch }) with a fetch of its own`));
  return read({ key, fetch });
}
