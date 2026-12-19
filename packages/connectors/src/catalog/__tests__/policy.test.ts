import { describe, expect, it } from 'vitest';
import type { ConnectorListing } from '../../ports/index.js';
import { compareVersions, filterListings } from '../policy.js';

function listing(overrides: Partial<ConnectorListing> = {}): ConnectorListing {
  return {
    id: 'com.acme/docs',
    name: 'com.acme/docs',
    publisher: 'com.acme',
    title: 'docs',
    description: '',
    version: '1.0.0',
    transport: 'remote',
    remoteUrl: 'https://mcp.example/sse',
    auth: 'none',
    requiredHeaders: [],
    verifiedPublisher: true,
    source: 'registry',
    ...overrides,
  };
}

/** A local entry: the remote endpoint is absent, not present-and-undefined. */
function localListing(overrides: Partial<ConnectorListing> = {}): ConnectorListing {
  const { remoteUrl: _remoteUrl, ...rest } = listing(overrides);
  return { ...rest, transport: 'local' };
}

describe('compareVersions', () => {
  it('compares numeric segments, not text', () => {
    expect(compareVersions({ left: '1.10.0', right: '1.9.0' })).toBe(1);
    expect(compareVersions({ left: '1.9.0', right: '1.10.0' })).toBe(-1);
  });

  it('treats a missing segment as zero', () => {
    expect(compareVersions({ left: '1.2', right: '1.2.0' })).toBe(0);
  });

  it('sorts a prerelease before its release and ignores build metadata', () => {
    expect(compareVersions({ left: '1.0.0-beta', right: '1.0.0' })).toBe(-1);
    expect(compareVersions({ left: '1.0.0', right: '1.0.0-beta' })).toBe(1);
    expect(compareVersions({ left: '1.0.0+build.1', right: '1.0.0+build.2' })).toBe(0);
  });

  it('compares two prereleases as text', () => {
    expect(compareVersions({ left: '1.0.0-alpha', right: '1.0.0-beta' })).toBe(-1);
    expect(compareVersions({ left: '1.0.0-beta', right: '1.0.0-alpha' })).toBe(1);
  });
});

describe('filterListings', () => {
  it('defaults to remote-only, verified publishers', () => {
    const kept = filterListings({
      listings: [
        listing(),
        localListing({ id: 'acme/local', name: 'acme/local', publisher: 'acme' }),
        listing({ id: 'acme/community', name: 'acme/community', publisher: 'acme', verifiedPublisher: false }),
      ],
    });
    expect(kept.map((item) => item.id)).toEqual(['com.acme/docs']);
  });

  it('keeps community publishers when asked, still marked unverified', () => {
    const kept = filterListings(
      { listings: [listing({ id: 'acme/community', name: 'acme/community', verifiedPublisher: false })] },
      { includeCommunity: true },
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]?.verifiedPublisher).toBe(false);
  });

  it('keeps local entries only when the host allows local listings', () => {
    const local = localListing({ id: 'acme/local', name: 'acme/local' });
    expect(filterListings({ listings: [local] })).toEqual([]);
    expect(filterListings({ listings: [local] }, { allowLocal: true })).toHaveLength(1);
  });

  it('keeps the newest version per name', () => {
    const kept = filterListings({
      listings: [
        listing({ version: '1.0.0' }),
        listing({ version: '1.2.0' }),
        listing({ version: '1.1.0' }),
      ],
    });
    expect(kept.map((item) => item.version)).toEqual(['1.2.0']);
  });

  it('keeps the first of a tie and collapses duplicate ids', () => {
    const kept = filterListings({
      listings: [
        listing({ id: 'dupe', name: 'dupe', version: '1.0.0' }),
        listing({ id: 'dupe', name: 'dupe', version: '1.0.0' }),
      ],
    });
    expect(kept).toHaveLength(1);
  });
});

it('selects the newest numeric prerelease in either order and preserves shorthand parity', () => {
  const older = listing({ version: '1.0.0-beta.2' });
  const newer = listing({ version: '1.0-beta.10' });
  expect(filterListings({ listings: [older, newer] })).toEqual([newer]);
  expect(filterListings({ listings: [newer, older] })).toEqual([newer]);
  expect(compareVersions({ left: newer.version, right: '1.0.0-beta.10+build' })).toBe(0);
  expect(compareVersions({ left: 'nightly.1', right: 'nightly.2.0' })).toBe(-1);
});

it('orders long numeric prerelease identifiers without rounding them to a tie', () => {
  const older = listing({ version: '1.0.0-beta.9007199254740992' });
  const newer = listing({ version: '1.0.0-beta.9007199254740993' });
  expect(filterListings({ listings: [older, newer] })).toEqual([newer]);
  expect(filterListings({ listings: [newer, older] })).toEqual([newer]);
});
