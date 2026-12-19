/**
 * @file Which listings a host shows by default.
 *
 * The default is deliberately narrow: a remote endpoint from a verified
 * publisher, one row per name at its newest version. A host opts into community
 * publishers or local (stdio) entries explicitly; the listing's own
 * `verifiedPublisher` field stays the mark the UI renders, so an included
 * community entry is never silently relabeled verified.
 */

import { comparePrerelease } from '@jini-ai/core/primitives';
import type { ConnectorListing } from '../ports/index.js';

export interface ListingPolicy {
  /** Keep publishers that are not verified (they stay marked `verifiedPublisher: false`). */
  readonly includeCommunity?: boolean;
  /** Keep local (package/stdio) entries as well as remote ones. */
  readonly allowLocal?: boolean;
}

interface VersionParts {
  readonly core: readonly string[];
  readonly pre: string | undefined;
}

/** `1.2.3-beta+build` → core `1.2.3`, prerelease `beta` (build metadata is ignored). */
function versionParts(version: string): VersionParts {
  const withoutBuild = version.split('+')[0] ?? '';
  const dash = withoutBuild.indexOf('-');
  return dash === -1
    ? { core: withoutBuild.split('.'), pre: undefined }
    : { core: withoutBuild.slice(0, dash).split('.'), pre: withoutBuild.slice(dash + 1) };
}

function compareCore({ a, b }: { a: readonly string[]; b: readonly string[] }): number {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const x = a[index] ?? '0';
    const y = b[index] ?? '0';
    const nx = Number(x);
    const ny = Number(y);
    const order = Number.isFinite(nx) && Number.isFinite(ny) ? nx - ny : x.localeCompare(y);
    if (order !== 0) return order < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Compares two version strings. Numeric segments compare numerically, missing
 * segments count as `0` (`1.2` equals `1.2.0`), and a prerelease sorts before
 * its release (`1.0.0-beta` before `1.0.0`). Build metadata is ignored.
 *
 * @complexity O(segments) in the longer version.
 */
export function compareVersions({ left, right }: { left: string; right: string }): number {
  const a = versionParts(left);
  const b = versionParts(right);
  const core = compareCore({ a: a.core, b: b.core });
  if (core !== 0) return core;
  // Nonstandard suffixes retain the catalog's legacy text ordering.
  const semverSuffix = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i;
  if ([a.pre, b.pre].every((part) => part === undefined || semverSuffix.test(part))) {
    return comparePrerelease(a.pre ?? null, b.pre ?? null);
  }
  if (a.pre === undefined || b.pre === undefined) return comparePrerelease(a.pre ?? null, b.pre ?? null);
  return Math.sign(a.pre.localeCompare(b.pre));
}

/** Newest listing per name; a tie keeps the first seen. */
function newestByName({ listings }: { listings: readonly ConnectorListing[] }): Map<string, ConnectorListing> {
  const newest = new Map<string, ConnectorListing>();
  for (const listing of listings) {
    const current = newest.get(listing.name);
    if (current === undefined || compareVersions({ left: listing.version, right: current.version }) > 0) {
      newest.set(listing.name, listing);
    }
  }
  return newest;
}

/**
 * Applies the listing policy and deduplicates.
 *
 * @param listings - Raw listings, in registry order.
 * @param policy - Defaults keep remote-only, verified publishers.
 * @returns Remote (unless `allowLocal`), policy-admitted listings, one per
 *   name at its newest version, with duplicate ids collapsed.
 * @complexity O(n log n) worst case in the listing count.
 */
export function filterListings(
  { listings }: { listings: readonly ConnectorListing[] },
  policy: ListingPolicy = {},
): ConnectorListing[] {
  const admitted = listings.filter(
    (listing) =>
      (policy.allowLocal === true || listing.transport === 'remote') &&
      (policy.includeCommunity === true || listing.verifiedPublisher),
  );
  const newest = newestByName({ listings: admitted });
  const seen = new Set<string>();
  const kept: ConnectorListing[] = [];
  for (const listing of admitted) {
    if (newest.get(listing.name) !== listing || seen.has(listing.id)) continue;
    seen.add(listing.id);
    kept.push(listing);
  }
  return kept;
}
