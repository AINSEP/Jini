/**
 * @file Revision-keyed catalog memoization: a host passes a cheap `revision` plus a lazy `list`,
 * and gets one snapshot per caller scope. Cache hits read only the revision.
 */
import { toolRegistryRevision, type ToolRegistry } from '@jini-ai/core';
import type { ToolDescriptor } from './ports.js';

/** A lazy, revisioned source of tool descriptors.
 * `revision` must change whenever `list()` would answer differently, and must not be derived from
 * `list()`: deciding whether to call `list()` at all is the entire point. */
export interface VersionedToolDescriptorSource<Revision = string | number> {
  revision(required: Record<string, never>): Revision;
  list(required: Record<string, never>): readonly ToolDescriptor[];
}

/** Per-scope snapshots of one versioned source. */
export interface VersionedToolCatalog<Catalog, Revision = string | number> {
  /** The catalog for `scope`, reused while the source revision is unchanged. */
  snapshot(required: { scope: string }): Catalog;
  /** The revision `scope`'s snapshot was built at, or `undefined` before its first use. */
  revisionFor(required: { scope: string }): Revision | undefined;
  /** Drops one scope (or every scope); the next read rebuilds. */
  invalidate(required: { scope?: string }): void;
}

export interface VersionedToolCatalogOptions<Catalog, Revision = string | number> {
  readonly source: VersionedToolDescriptorSource<Revision>;
  /** Builds one snapshot from the descriptors of the revision just read. */
  readonly build: (required: { descriptors: readonly ToolDescriptor[] }) => Catalog;
  /** Retained scopes; least-recently-used is dropped first. Defaults to 64; 0 retains nothing. */
  readonly maxScopes?: number;
}

/**
 * Memoizes `build` per scope against `source`'s revision.
 * @throws RangeError when `maxScopes` is not a non-negative safe integer.
 * @complexity O(1) per read on a hit. A cache miss calls `list` and `build` once.
 * @example
 * const catalogs = createVersionedToolCatalog({
 *   source: toolRegistryCatalogSource({ registry }),
 *   build: ({ descriptors }) => buildCatalog(descriptors),
 * });
 * const catalog = catalogs.snapshot({ scope: principalId });
 */
export function createVersionedToolCatalog<Catalog, Revision = string | number>(
  { source, build, maxScopes = 64 }: VersionedToolCatalogOptions<Catalog, Revision>,
  _optional: Record<string, never> = {},
): VersionedToolCatalog<Catalog, Revision> {
  // The eviction loop requires a finite, integral capacity.
  if (!Number.isSafeInteger(maxScopes) || maxScopes < 0) {
    throw Object.assign(new RangeError('maxScopes must be a non-negative safe integer'), {
      code: 'TOOL_CATALOG_INVALID_MAX_SCOPES' as const,
    });
  }
  const entries = new Map<string, { revision: Revision; catalog: Catalog }>();
  return {
    snapshot({ scope }) {
      const revision = source.revision({});
      const existing = entries.get(scope);
      if (existing !== undefined && Object.is(existing.revision, revision)) {
        // Refresh recency so an active scope is not evicted by a burst of one-off ones.
        entries.delete(scope);
        entries.set(scope, existing);
        return existing.catalog;
      }
      const catalog = build({ descriptors: source.list({}) });
      entries.delete(scope);
      entries.set(scope, { revision, catalog });
      if (entries.size > maxScopes) {
        const oldest = entries.keys().next();
        if (!oldest.done) entries.delete(oldest.value);
      }
      return catalog;
    },
    revisionFor({ scope }) {
      return entries.get(scope)?.revision;
    },
    invalidate({ scope }) {
      if (scope === undefined) entries.clear();
      else entries.delete(scope);
    },
  };
}

/**
 * A revisioned source over a core `ToolRegistry`: `toolRegistryRevision` moves on every
 * registration or revocation-scope replacement, so a snapshot is invalidated exactly when the
 * callable set changed. A registry the kernel keeps no revision for reads as revision 0 and never
 * rebuilds, matching `createRefreshingToolCatalogQuery`'s static-registry rule.
 * @complexity O(1) per revision read; `list` is the registry's own.
 */
export function toolRegistryCatalogSource(
  { registry }: { registry: Pick<ToolRegistry, 'list'> & object },
  _optional: Record<string, never> = {},
): VersionedToolDescriptorSource<number> {
  return {
    revision: () => toolRegistryRevision({ registry }) ?? 0,
    list: () => registry.list({}),
  };
}
