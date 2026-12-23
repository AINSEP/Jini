import { describe, expect, it } from 'vitest';
import {
  isReverseDnsNamespace,
  isVerifiedPublisher,
  normalizeEntry,
  RegistryResponseSchema,
  RegistryServerRowSchema,
} from '../normalize.js';
import type { RegistryServerEntry } from '../normalize.js';

function entry(overrides: Partial<RegistryServerEntry> = {}): RegistryServerEntry {
  return { name: 'acme/docs', version: '1.2.3', ...overrides };
}

describe('normalizeEntry', () => {
  it('splits the namespace into publisher and title', () => {
    const listing = normalizeEntry({ entry: entry() });
    expect(listing.id).toBe('acme/docs');
    expect(listing.name).toBe('acme/docs');
    expect(listing.publisher).toBe('acme');
    expect(listing.title).toBe('docs');
    expect(listing.description).toBe('');
    expect(listing.source).toBe('registry');
  });

  it('keeps display metadata separate from the publisher namespace', () => {
    const src = 'https://images.example/logo.png';
    const row = RegistryServerRowSchema.parse({ server: entry({ publisherName: 'Example Company', icons: [{ src }] }) });
    expect(normalizeEntry({ entry: row.server })).toMatchObject({ publisher: 'acme', publisherName: 'Example Company', iconUrl: src });
  });

  it('treats a name without a slash as both publisher and title', () => {
    const listing = normalizeEntry({ entry: entry({ name: 'solo' }) });
    expect(listing.publisher).toBe('solo');
    expect(listing.title).toBe('solo');
  });

  it('uses the first remote for transport, URL and auth', () => {
    const listing = normalizeEntry({
      entry: entry({
        remotes: [
          { type: 'streamable-http', url: 'https://mcp.example/sse', headers: ['Authorization', { name: 'X-Api-Key' }, 'Authorization'] },
          { type: 'sse', url: 'https://mcp.example/backup' },
        ],
      }),
    });
    expect(listing.transport).toBe('remote');
    expect(listing.remoteUrl).toBe('https://mcp.example/sse');
    expect(listing.auth).toBe('headers');
    expect(listing.requiredHeaders).toEqual(['Authorization', 'X-Api-Key']);
  });

  it('reads oauth from the remote type before headers', () => {
    const listing = normalizeEntry({
      entry: entry({ remotes: [{ type: 'oauth', url: 'https://mcp.example/sse', headers: ['Authorization'] }] }),
    });
    expect(listing.auth).toBe('oauth');
  });

  it('leaves auth unknown for a remote that states none', () => {
    const listing = normalizeEntry({ entry: entry({ remotes: [{ type: 'sse', url: 'https://mcp.example/sse' }] }) });
    expect(listing.auth).toBe('unknown');
    expect(listing.requiredHeaders).toEqual([]);
  });

  it('is a local listing when the entry has no remote, even with packages', () => {
    const listing = normalizeEntry({ entry: entry({ packages: [{ registry: 'npm' }] }) });
    expect(listing.transport).toBe('local');
    expect(listing.remoteUrl).toBeUndefined();
    expect(listing.auth).toBe('none');
  });

  it('carries the description and version', () => {
    const listing = normalizeEntry({ entry: entry({ description: 'Docs search', version: '9.0.0' }) });
    expect(listing.description).toBe('Docs search');
    expect(listing.version).toBe('9.0.0');
  });
});

describe('publisher trust', () => {
  it('requires explicit trust even for reverse-DNS namespaces', () => {
    expect(isReverseDnsNamespace({ namespace: 'com.acme' })).toBe(true);
    expect(isVerifiedPublisher({ publisher: 'com.acme' })).toBe(false);
    expect(isVerifiedPublisher({ publisher: 'com.acme', verifiedNamespaces: ['com.acme'] })).toBe(true);
    expect(isVerifiedPublisher({ publisher: 'com.acme.fake', verifiedNamespaces: ['com.acme'] })).toBe(false);
  });

  it('does not automatically verify io.github namespaces', () => {
    expect(isVerifiedPublisher({ publisher: 'io.github.owner' })).toBe(false);
    expect(isVerifiedPublisher({ publisher: 'io.github' })).toBe(false);
  });

  it('defaults to unverified and respects host exclusions', () => {
    expect(isVerifiedPublisher({ publisher: 'acme' })).toBe(false);
    expect(isVerifiedPublisher({ publisher: 'com.acme', untrustedNamespaces: ['com.acme'] })).toBe(false);
  });

  it('rejects a namespace with an empty label', () => {
    expect(isReverseDnsNamespace({ namespace: 'com..acme' })).toBe(false);
  });
});

describe('registry schemas', () => {
  it('accepts a row and refuses one without a version', () => {
    expect(RegistryServerRowSchema.safeParse({ server: entry() }).success).toBe(true);
    expect(RegistryServerRowSchema.safeParse({ server: { name: 'acme/docs' } }).success).toBe(false);
  });

  it('requires servers to be an array but leaves each row to be counted', () => {
    expect(RegistryResponseSchema.safeParse({ servers: ['anything'] }).success).toBe(true);
    expect(RegistryResponseSchema.safeParse({ servers: 'nope' }).success).toBe(false);
  });
});
